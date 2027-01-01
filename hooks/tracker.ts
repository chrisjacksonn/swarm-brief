// The swarm in memory: one record per subagent, kept up to date from the
// session's events and from the engine's agent list. No `$`, no clock: the
// time always arrives as `now`. The functions change the tracker in place and
// run on the session's hot path, where a throw is a skipped hook. So none of
// them throws on odd input: an unknown id, a missing or wrongly typed field.

import type {
  Agent,
  AgentState,
  Call,
  CallNote,
  Limits,
  Listed,
  SpawnNote,
  Tracker,
  TurnEndNote,
} from '../types'

import { finishedAt, isActive, isEnded } from './agents'
import { bothEnds, clean, clip, hash, inWords, resolvePath, shortPath, stable } from './text'

// Finished calls kept for each agent.
const MAX_RECENT = 60
// Edited paths kept for each agent.
const MAX_EDITED = 200
// Characters kept of a final answer.
const MAX_ANSWER = 8000
// The most of a command that is kept for a line the person opens, and of what
// an agent asks: that one is read before it is approved, so it is kept whole.
const MAX_FULL = 600
const MAX_ASK = 4000
// Past this many records the ended agents of earlier swarms are forgotten,
// oldest first, until this many are left.
const MAX_AGENTS = 400
// How long the end of one workflow run and the start of the next may overlap.
const HANDOVER_MS = 10_000
const KEPT_AGENTS = 300
// A call's `sig` past this length is cut to its start plus a hash of the whole.
const MAX_SIG = 300
const SIG_START = 200

// The tools that work on one file, and what each does to it in a word.
const FILE_VERBS: ReadonlyMap<string, string> = new Map([
  ['Edit', 'edit'],
  ['NotebookEdit', 'edit'],
  ['Write', 'write'],
  ['Read', 'read'],
])
// The ones among them that change the file.
const EDITORS: ReadonlySet<string> = new Set(['Edit', 'Write', 'NotebookEdit'])
// The tools whose call is itself a question to the person.
const ASKERS: ReadonlySet<string> = new Set(['AskUserQuestion', 'ExitPlanMode'])
// The tool an agent hands its result in with when it was asked for data and
// not for a text. Its turn then ends with an empty answer.
const HAND_IN = 'StructuredOutput'
// A value that is nothing but an id says nothing to a person, and an agent's
// id must never be drawn. The same shape agents.ts takes for one.
const ID_LIKE = /^(?:agent[-_ ]?)?[0-9a-f]{8,}$/i

// Characters read of a call's answer, half from its start and half from its
// end: noting a long one costs no more than noting one of this length.
const MAX_SEEN = 32_000
// A moment (`2026-12-27T15:20:33.123Z`, `15:20:33`) or a duration (`1.24s`,
// `350 ms`, `2 minutes`) in what a command prints: it differs at every run.
const TIMES =
  /\d{4}-\d\d-\d\d[T _]\d\d[:_]\d\d(?:[:_]\d\d(?:[.,_]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?|\b\d{1,2}:\d\d:\d\d(?:[.,]\d+)?\b|\bduration_ms:? [\d.]+|\b\d+(?:[.,]\d+)?\s?(?:ns|us|\u00b5s|ms|s|secs?|seconds?|m|mins?|minutes?|h|hours?)\b/g
// The kinds of answer whose text is not all there is to it.
const BEYOND_TEXT: ReadonlySet<unknown> = new Set(['image', 'audio', 'pdf', 'parts', 'resource'])
// The tools that drive a screen. A click or a key press answers the same each
// time, and what it did is only seen on that screen.
const SCREENS = /^mcp__.*(?:browser|chrome|computer|playwright|puppeteer|simulator|terminal)/i

// The tools that wait, or look at something that runs elsewhere.
const WAITERS: ReadonlySet<string> = new Set([
  'ArtifactCheck',
  'BashOutput',
  'CronList',
  'FetchInboxMessage',
  'GetTask',
  'GitStatusCheck',
  'ListAgents',
  'McpEvents',
  'McpTaskCheck',
  'McpTaskResumePolling',
  'Monitor',
  'OtherAgentsCheck',
  'Poll',
  'ReadNotifications',
  'ScheduleWakeup',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'ThreadsReadMessages',
  'WaitForMcpServers',
  'Yield',
])
const MCP_WAITERS = /^mcp__.*_(?:wait|poll|watch|status|progress|logs?)(?:_|$)/i
// A `sleep` as a step of a command, also inside a loop. Not one that is only
// mentioned, as in `grep "sleep 5"`.
const SLEEP = /(?:^|[;&|({\n]|\b(?:do|then|else)\s)[ \t]*sleep\s+[\d.$"'{]/
// Something was put in the background: a sleep after that gives it time to start.
const IN_BACKGROUND = /[^&>|]&(?=\s)/
// A command that shows how something is doing that runs elsewhere.
const LOOKOUT =
  /^\s*(?:wait|watch|pgrep|ps|jobs|lsof|gh\s+(?:run\s+(?:list|view|watch)|pr\s+(?:checks|status|view))|kubectl\s+(?:describe|get|logs|rollout|top|wait)|docker\s+(?:inspect|logs|ps|stats|top|wait|compose\s+(?:logs|ps|top))|tail\s+(?:-\S+\s+)*-\w*[fF])\b/
// Reading a file, and the kind of file that something else is still writing.
const READS_FILE = /^\s*(?:cat|grep|head|ls|rg|stat|tail|wc)\b/
const GROWING = /(?<!console)\.(?:log|out|output)\b/

// The words the engine has for where an agent stands and for why a turn ended.
const STATES: readonly AgentState[] = [
  'pending',
  'running',
  'waiting',
  'idle',
  'completed',
  'failed',
  'killed',
]
const REASONS: readonly TurnEndNote['reason'][] = ['answer', 'aborted', 'refusal', 'error']
// The states in which a run is over, and the ones in which a loop rests.
const ENDED: ReadonlySet<AgentState> = new Set(['completed', 'failed', 'killed'])
const RESTING: ReadonlySet<AgentState> = new Set(['pending', 'waiting', 'idle'])

// The fields a spawn and a list entry both describe an agent with.
const DETAILS = ['name', 'description', 'type', 'parentId', 'cwd', 'prompt'] as const

type Details = Partial<Pick<Agent, (typeof DETAILS)[number]>>

/** An empty registry: no agent yet, and the first swarm still to fill. */
export function createTracker(): Tracker {
  return { agents: new Map(), swarm: 1, swarmEndedAt: null }
}

// ---------------------------------------------------------------------------
// Reading what arrives. The types say what a note holds; these make sure of
// it, so that nothing below can throw or keep a broken value.
// ---------------------------------------------------------------------------

/** True for a plain object: not null, and not a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A string that says something, or undefined for anything else. */
function filled(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** A number that can be counted with, or undefined for anything else. */
function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** `Array.isArray` as a plain yes or no: as a type guard it turns a typed list into `any[]`. */
function isList(value: unknown): boolean {
  return Array.isArray(value)
}

/** A call can only be followed when its note says which call it is. */
function namesCall(note: CallNote): boolean {
  return isRecord(note) && filled(note.id) !== undefined
}

// ---------------------------------------------------------------------------
// Describing a tool call and an ask
// ---------------------------------------------------------------------------

/** What the tracker keeps of a tool call as it starts. */
export function describeCall(note: CallNote, cwd: string | undefined, now: number): Call {
  const from: Partial<CallNote> = isRecord(note) ? note : {}
  const id = filled(from.id) ?? ''
  const tool = filled(from.tool) ?? ''
  const input = isRecord(from.input) ? from.input : {}
  const folder = filled(cwd)
  const call: Call = {
    id,
    tool,
    sig: signature(tool, from.input, id),
    summary: summarize(tool, input, folder),
    startedAt: now,
  }
  const about = tool === 'Bash' ? aboutCommand(input) : ''
  const path = EDITORS.has(tool) ? filePath(tool, input) : undefined

  if (about !== '' && about !== call.summary) {
    call.about = about
  }

  if (path !== undefined) {
    call.edits = resolvePath(path, folder)
  }

  if (isWait(tool, input)) {
    call.effect = 'waits'
  }

  return call
}

/**
 * True for a call that only passes the time, or looks at something that runs
 * elsewhere (a build, a deploy, a log that grows). Making it again is no loop.
 */
function isWait(tool: string, input: Record<string, unknown>): boolean {
  if (tool === 'Bash') {
    const command = withoutSetup(input.command)

    return typeof command === 'string' && isWaitCommand(command)
  }

  if (tool === 'Read' || tool === 'Grep') {
    return GROWING.test(filled(tool === 'Read' ? input.file_path : input.path) ?? '')
  }

  return WAITERS.has(tool) || MCP_WAITERS.test(tool)
}

function isWaitCommand(command: string): boolean {
  if (LOOKOUT.test(command) || (READS_FILE.test(command) && GROWING.test(command))) {
    return true
  }

  const sleep = SLEEP.exec(command)

  return sleep !== null && !IN_BACKGROUND.test(command.slice(0, sleep.index + sleep[0].length))
}

/** What an agent is waiting on the person for, in plain words. */
export function describeAsk(
  tool: string,
  input: Record<string, unknown>,
  cwd: string | undefined,
  room = 90,
): string {
  const said = sayAsk(tool, isRecord(input) ? input : {}, filled(cwd), room)

  // An input that cannot be read still leaves the tool to name.
  return said === '' ? `wants to use ${toolName(tool)}` : said
}

// A shell command up to this long says best itself what it does.
const PLAIN_COMMAND = 40
// A description that opens with what is to be done: `Copy the test files`, not `Running tests`.
const TO_DO = /^[A-Za-z][a-z]+(?<!ing)(?= )/

/**
 * The same at a glance, for the popup and a closed row: a long shell command
 * by the description the agent wrote beside it, else by its first step that
 * does something. The command itself is what an opened row shows.
 */
export function askAtAGlance(tool: string, input: Record<string, unknown>, cwd: string | undefined): string {
  const command = tool === 'Bash' && isRecord(input) ? clean(input.command, MAX_FULL) : ''

  if (Array.from(command).length <= PLAIN_COMMAND) {
    return describeAsk(tool, input, cwd)
  }

  const said = clean(input.description, 90).replace(/\.$/, '')

  return TO_DO.test(said)
    ? `wants to ${said.charAt(0).toLowerCase()}${said.slice(1)}`
    : `wants to run ${clean(aboutCommand({ command: input.command }), 90)}`
}

/**
 * The tool and what it was asked to do in one spelling, so that equal means
 * "the same call". A long one is cut to its start plus a hash of the whole:
 * still equal for equal inputs, and bounded in memory.
 */
function signature(tool: string, input: unknown, id: string): string {
  let spelled: string

  try {
    // A shell command is its command. The description and the timeout beside
    // it are a model's commentary, reworded at every retry: with them in, the
    // same failing command would never count as the same call.
    spelled = tool === 'Bash' && isRecord(input) && filled(input.command) !== undefined ? stable(input.command) : stable(input)
  } catch {
    // Nothing plain data holds fails here. An input that does is taken as one
    // of a kind, so it never counts as a repeat of another call.
    spelled = `unreadable ${id}`
  }

  const full = `${tool} ${spelled}`

  return full.length <= MAX_SIG ? full : `${full.slice(0, SIG_START)}#${hash(full)}`
}

/** One line saying what a call does, for the evidence the problem checks quote. */
function summarize(tool: string, input: Record<string, unknown>, cwd: string | undefined): string {
  const said = sayCall(tool, input, cwd)

  // A call that names nothing readable is still a call of its tool.
  return clean(said === '' ? toolName(tool) : said, 100)
}

// A path of three folders or more, from the root or the home folder.
const LONG_PATH = /(?:~|(?<![\w.~/]))(?:\/[\w@.+-]+){3,}/g

/**
 * What a shell command is for: the description the agent wrote beside it,
 * else the command with its long paths cut to their last part.
 */
function aboutCommand(input: Record<string, unknown>): string {
  const said = clean(input.description, MAX_FULL)

  if (said !== '') {
    return said
  }

  const command = clean(withoutSetup(input.command), 2 * MAX_FULL)

  return clean(command.replace(LONG_PATH, path => path.slice(path.lastIndexOf('/') + 1)), MAX_FULL)
}

// What a command often opens with and that says nothing of what it does: a
// change of folder, an `export A=b`, an `A=b` or a `set -e`, up to its end.
const SETUP =
  /^\s*(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|set\s+-\w+(?:\s+pipefail)?|(?:export\s+)?\w+=(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s;&|"'`()])*(?:[ \t]+\w+=(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s;&|"'`()])*)*)[ \t]*(?:&&|;|\n)\s*(?=\S)/

/** A command from its first step that does something. */
function withoutSetup(command: unknown): unknown {
  if (typeof command !== 'string') {
    return command
  }

  let rest = command.slice(0, 4 * MAX_FULL)

  // A few steps at most: more than that is no longer how a command opens.
  for (let step = 0; step < 8 && SETUP.test(rest); step++) {
    rest = rest.replace(SETUP, '')
  }

  return rest
}

/** What a call does in a few words, or '' when its input does not say. */
function sayCall(tool: string, input: Record<string, unknown>, cwd: string | undefined): string {
  switch (tool) {
    case 'Bash':
      return clean(withoutCd(input.command), 80)
    case 'Edit':
    case 'NotebookEdit':
    case 'Write':
    case 'Read':
      return fileAction(tool, input, cwd)
    case 'Grep':
    case 'Glob':
      return phrase(tool, clean(input.pattern, 60))
    case 'Agent':
      return phrase('agent:', clean(input.description, 60))
    case HAND_IN:
      return 'handed in its result'
    case 'WebFetch':
      return phrase('reading', pageName(clean(input.url, 300)))
    case 'WebSearch':
      return quoted('searching', clean(input.query, 80))
    case 'SubagentHandback':
      // The call an agent ends on. Its argument is the report itself, which is shown elsewhere.
      return 'handed back its report'
    default:
      return phrase(tool, firstWords(input))
  }
}

/** What a call asks the person for, or '' when its input does not say. */
function sayAsk(tool: string, input: Record<string, unknown>, cwd: string | undefined, room: number): string {
  switch (tool) {
    case 'AskUserQuestion':
      return sayQuestion(input, room)
    case 'ExitPlanMode':
      return 'wants its plan approved'
    case 'Bash':
      return phrase('wants to run', clean(input.command, room))
    case 'Edit':
    case 'NotebookEdit':
    case 'Write':
    case 'Read':
      return phrase('wants to', fileAction(tool, input, cwd))
    case 'WebFetch':
      return phrase('wants to fetch', clean(input.url, room))
    case 'WebSearch':
      return quoted('wants to search the web for', clean(input.query, 70))
    default:
      return ''
  }
}

/** The first of the questions an agent puts to the person, in its own words. */
function sayQuestion(input: Record<string, unknown>, room: number): string {
  const questions: unknown[] = Array.isArray(input.questions) ? input.questions : []
  const first = questions[0]
  const words = clean(isRecord(first) ? first.question : undefined, room)

  if (words === '') {
    return 'asks a question'
  }

  const more = questions.length - 1

  return more > 0 ? `${quoted('asks', words)} (+${more} more)` : quoted('asks', words)
}

/** A command without the change of folder it opens with, which is long and says nothing of what it does. */
function withoutCd(command: unknown): unknown {
  return typeof command === 'string'
    ? command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*(?=\S)/, '')
    : command
}

/** A web address short enough for one row: `docs.aws.amazon.com/.../failover.html`, its site and its page. */
function pageName(url: string): string {
  const bare = url.replace(/^https?:\/\/(?:www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, '')

  if (bare.length <= 40) {
    return bare
  }

  const parts = bare.split('/')

  return clean(parts.length < 3 ? bare : `${parts[0]}/.../${clip(parts[parts.length - 1] ?? '', 24)}`, 60)
}

/** `lead rest`, or '' when there is no rest to lead to: half a phrase says nothing. */
function phrase(lead: string, rest: string): string {
  return rest === '' ? '' : `${lead} ${rest}`
}

/** `lead "words"`, or '' when there are no words to quote. */
function quoted(lead: string, words: string): string {
  return words === '' ? '' : `${lead} "${words}"`
}

/** A tool's name, safe to draw. A call that names no tool is still shown as one. */
function toolName(tool: string): string {
  const name = clean(tool, 60)

  return name === '' ? 'a tool' : name
}

/** The file a file tool works on, as its input names it. */
function filePath(tool: string, input: Record<string, unknown>): string | undefined {
  if (!FILE_VERBS.has(tool)) {
    return undefined
  }

  return filled(tool === 'NotebookEdit' ? input.notebook_path : input.file_path)
}

/** `edit src/a.ts` for a file tool whose input names its file, else ''. */
function fileAction(tool: string, input: Record<string, unknown>, cwd: string | undefined): string {
  const verb = FILE_VERBS.get(tool)
  const path = filePath(tool, input)

  if (verb === undefined || path === undefined) {
    return ''
  }

  return phrase(verb, clean(shortPath(resolvePath(path, cwd), cwd), 90))
}

/**
 * The first argument of a tool that reads as words, which is nearly always
 * the one that says what the call is about. A bare id is passed over.
 */
function firstWords(input: Record<string, unknown>): string {
  for (const value of Object.values(input)) {
    const words = clean(value, 60)

    if (words !== '' && !ID_LIKE.test(words)) {
      return words
    }
  }

  return ''
}

// ---------------------------------------------------------------------------
// The session's events
// ---------------------------------------------------------------------------

/** An agent was spawned, or one that had ended was woken up again. */
export function noteSpawn(t: Tracker, spawn: SpawnNote, limits: Limits, now: number): void {
  const id = isRecord(spawn) ? filled(spawn.agentId) : undefined

  if (id === undefined) {
    return
  }

  const known = t.agents.get(id)
  const run = filled(spawn.run)
  const agent = known ?? addAgent(t, { id, state: 'running', startedAt: now, ...(run !== undefined && { run }) }, limits, now)

  takeDetails(agent, spawn)

  if (spawn.isWorkflow === true) {
    agent.isWorkflow = true
  }

  if (run !== undefined) {
    agent.run = run
  }

  if (spawn.isResume !== true) {
    // Heard from its first moment, so its silence can be judged from the start.
    delete agent.metAt
  }

  if (known !== undefined && (isEnded(agent) || agent.turnEndedAt !== undefined)) {
    // Woken up again: its last ending and answer no longer stand.
    startTurn(t, agent, now)
  }

  settleSwarm(t, now)
}

/** A tool call of a known agent has started. */
export function noteCallStart(t: Tracker, agentId: string, note: CallNote, now: number): void {
  const agent = t.agents.get(agentId)

  if (agent === undefined || !namesCall(note)) {
    return
  }

  if (isFarewell(note)) {
    // A teammate that is asked to go is woken for that alone. It is no new
    // work, and the end that follows is no early one.
    agent.isDismissed = true
    agent.lastActivityAt = now

    return
  }

  // Any other call means it stayed after all.
  delete agent.isDismissed
  // The end of an ask kept across a reload may have been missed. While a call
  // waits on the person no later one starts, so this one says it is over.
  agent.asks = agent.asks.filter(ask => ask.isRestored !== true)

  if (isEnded(agent) || agent.turnEndedAt !== undefined) {
    // A call after a turn has ended proves it is at work on the next one.
    startTurn(t, agent, now)
  }

  if (!agent.running.some(call => call.id === note.id)) {
    const call = describeCall(note, agent.cwd, now)

    agent.running.push(call)
    agent.doing = { what: call.about ?? call.summary, at: now }
    agent.lastActivityAt = now

    if (note.tool === HAND_IN) {
      agent.handedIn = inWords(note.input, MAX_ANSWER)
    }

    if (ASKERS.has(note.tool)) {
      openAsk(agent, note, now)
    }
  }

  settleSwarm(t, now)
}

/** A known agent's call waits on the person's permission. Waiting is not activity. */
export function noteAsk(t: Tracker, agentId: string, note: CallNote, now: number): void {
  const agent = t.agents.get(agentId)

  if (agent !== undefined && namesCall(note)) {
    openAsk(agent, note, now)
  }
}

/**
 * Auto mode started or ended its own check of a call. While it checks, nobody
 * is asked. Once it is done the wait starts over, whatever it decided: a call
 * it settled runs or ends at once, which closes the ask, and one that is still
 * open after that is with the person.
 */
export function noteAutoCheck(t: Tracker, agentId: string, callId: string, isChecking: boolean, now: number): void {
  const agent = t.agents.get(agentId)
  const ask = agent?.asks.find(one => one.id === callId)

  if (agent === undefined || ask === undefined) {
    return
  }

  if (isChecking) {
    ask.isBeingChecked = true

    return
  }

  delete ask.isBeingChecked
  ask.since = now
  agent.asks.sort((a, b) => a.since - b.since)
}

/**
 * A known agent was heard doing something that is tracked no further. `note`
 * is the call, for a tool whose start is not heard in any other way.
 */
export function noteAlive(t: Tracker, agentId: string, now: number, note?: CallNote): void {
  const agent = t.agents.get(agentId)

  if (agent === undefined) {
    return
  }

  agent.lastActivityAt = now

  if (note !== undefined) {
    agent.doing = { what: describeCall(note, agent.cwd, now).summary, at: now }
  }
}

/** A call was allowed and is about to run, so nobody is asked about it any more. */
export function noteCallAllowed(t: Tracker, agentId: string, callId: string, now: number): void {
  const agent = t.agents.get(agentId)

  if (agent === undefined) {
    return
  }

  // A question or a plan put to the person is the call itself, so it stays
  // open until the call ends, whichever order the engine reports things in.
  const isQuestion = agent.running.some(call => call.id === callId && ASKERS.has(call.tool))

  if (!isQuestion) {
    closeAsk(agent, callId)
  }

  agent.lastActivityAt = now
}

/** The parts of a `tool.call` result that say what came back of a call. */
export type CallAnswer = {
  /** The answer as the model reads it. */
  text?: string
  /** Why the call was refused. */
  deny?: string
  /** The tool's own record. Only looked at to see whether there is more to it than text. */
  result?: unknown
  /** True where the engine held that the call changes nothing. */
  isReadOnly?: boolean
}

/**
 * A call has ended: it worked, or it errored or was refused. `answer` is what
 * came back of it, where that is known. Its text is never kept.
 */
export function noteCallEnd(
  t: Tracker,
  agentId: string,
  callId: string,
  failed: boolean,
  now: number,
  answer?: CallAnswer,
): void {
  const agent = t.agents.get(agentId)

  if (agent === undefined) {
    return
  }

  closeAsk(agent, callId)

  const call = agent.running.find(running => running.id === callId)

  if (call !== undefined) {
    agent.running.splice(agent.running.indexOf(call), 1)
    call.endedAt = now
    call.failed = failed === true
    noteAnswer(agent, call, isRecord(answer) ? answer : undefined)
    keepRecent(agent, call)

    if (!call.failed && call.edits !== undefined) {
      keepEdit(agent, call.edits, now)
      tellNeighbours(t, agent)
    }
  }

  agent.lastActivityAt = now
}

/** Keeps the little of a call's answer that the looping check needs. */
function noteAnswer(agent: Agent, call: Call, answer: CallAnswer | undefined): void {
  const result = fingerprint(call, answer)

  if (result !== undefined) {
    call.result = result
  }

  // A command can change files too, with `sed` or an install, say. One that was
  // made before counts for nothing: that is what a loop is made of.
  const mayAct = call.tool === 'Bash' && call.failed !== true && answer?.text !== undefined && answer.isReadOnly !== true

  if (mayAct && call.effect === undefined && !agent.recent.some(earlier => earlier.sig === call.sig)) {
    call.effect = 'acts'
  }
}

/**
 * What came back of a call in a few characters, so that equal means the same
 * result: its length and a hash of its start and end. Undefined where that is
 * not known, since then nothing can be said of it.
 */
function fingerprint(call: Call, answer: CallAnswer | undefined): string | undefined {
  if (call.failed !== true && SCREENS.test(call.tool)) {
    // One of a kind, so it always counts as something new.
    return `seen ${call.id}`
  }

  const text = answer?.deny ?? answer?.text

  if (typeof text !== 'string' || hasMoreThanText(answer?.result)) {
    return undefined
  }

  // Only a command is known to say nothing when all is well.
  if (text === '' && call.tool !== 'Bash') {
    return undefined
  }

  const half = MAX_SEEN / 2
  const seen = text.length <= MAX_SEEN ? text : text.slice(0, half) + text.slice(-half)
  // What a command prints often holds the time it took. In a file or a page, a
  // time that differs is a change like any other.
  const plain = call.tool === 'Bash' ? seen.replace(TIMES, '~') : seen

  return `${plain.length + text.length - seen.length}:${hash(plain)}`
}

/** True for an answer that holds a picture, a sound or a document: its text may be the same when they are not. */
function hasMoreThanText(result: unknown): boolean {
  if (isRecord(result) && (BEYOND_TEXT.has(result.type) || result.isImage === true)) {
    return true
  }

  const blocks: unknown = isRecord(result) ? result.content : result

  return Array.isArray(blocks) && blocks.slice(0, 100).some(block => isRecord(block) && BEYOND_TEXT.has(block.type))
}

/**
 * An agent edited a file. For the others at work in the same folder that is a
 * reason to look again, so it is noted on the last call each of them began.
 */
function tellNeighbours(t: Tracker, editor: Agent): void {
  for (const agent of t.agents.values()) {
    if (agent === editor || agent.cwd !== editor.cwd || !isActive(agent)) {
      continue
    }

    const running = agent.running[agent.running.length - 1]
    const finished = agent.recent[agent.recent.length - 1]
    const last = (running?.startedAt ?? -1) >= (finished?.startedAt ?? -1) ? running : finished

    // What the agent did itself, or waits for, says more.
    if (last !== undefined && last.effect === undefined) {
      last.effect = 'outdated'
    }
  }
}

/** A turn of a known agent has ended, with its final text and the reason. */
export function noteTurnEnd(t: Tracker, agentId: string, end: TurnEndNote, now: number): void {
  const agent = t.agents.get(agentId)

  // The turn in which a teammate agreed to go says nothing: the one before it stands.
  if (agent === undefined || agent.isDismissed === true) {
    return
  }

  const from: Partial<TurnEndNote> = isRecord(end) ? end : {}
  const answer = typeof from.answer === 'string' ? bothEnds(from.answer, MAX_ANSWER) : ''
  const reason = REASONS.find(known => known === from.reason)

  if (answer.trim() !== '') {
    agent.answer = answer
  } else if (agent.handedIn !== undefined && agent.handedIn !== '') {
    agent.answer = agent.handedIn
  }

  if (reason === undefined) {
    delete agent.endReason
  } else {
    agent.endReason = reason
  }

  agent.turnEndedAt = now
  agent.lastActivityAt = now
  // A turn only ends once every call of it has, asked for or not.
  agent.asks = []

  if (t.swarmEndedAt !== null && agent.swarm === t.swarm) {
    // Woken and done again between two looks, it never counted as at work:
    // the swarm has ended anew all the same.
    t.swarmEndedAt = now
  }

  // A listed agent is left to the next sync, which is the authority on its
  // state: a run that only waits on its own agents reports later. For any
  // other agent this is the only word of its end.
  if (!agent.isListed) {
    agent.state = endState(reason)
    closeRun(agent, now)
  }

  settleSwarm(t, now)
}

// ---------------------------------------------------------------------------
// The engine's agent list
// ---------------------------------------------------------------------------

/**
 * Brings the records in line with one read of the engine's agent list, asked
 * for at `now`. Agents known only from events (`isListed` false) are never in
 * it and stay as they are. Neither is an agent touched by the list's word that
 * it is over, or gone, when an event of it was heard after `now`: woken while
 * the list was on its way, it is at work, and the next look will say so.
 */
export function syncList(t: Tracker, listed: readonly Listed[], limits: Limits, now: number): void {
  if (!isList(listed)) {
    // No list was read. That says nothing about any agent, least of all that it is gone.
    return
  }

  const seen = new Set<string>()

  for (const entry of listed) {
    const id = isRecord(entry) ? filled(entry.id) : undefined

    if (id === undefined) {
      continue
    }

    const known = t.agents.get(id)

    if (known === undefined) {
      addListed(t, id, entry, limits, now)
    } else {
      updateListed(t, known, entry, now)
    }

    seen.add(id)
  }

  for (const agent of [...t.agents.values()]) {
    if (agent.isListed && !seen.has(agent.id) && !isEnded(agent)) {
      if (agent.lastActivityAt > now) {
        continue
      }

      if (agent.isDismissed === true) {
        leave(agent, now)
      } else if (agent.endReason === undefined) {
        // Gone from the list with no word of how it ended (a cleared
        // conversation, say). Nothing true can be said of it, so it is
        // forgotten and not counted as done.
        t.agents.delete(agent.id)
      } else {
        // Its last turn was heard to end: the engine has only dropped it since.
        const endedAt = endOf(agent, now)

        agent.state = endState(agent.endReason)
        closeRun(agent, endedAt)
      }
    } else if (!agent.isListed && !isEnded(agent)) {
      giveUpOnSilent(t, agent, limits, now)
    }
  }

  prune(t, seen)
  settleSwarm(t, now)
}

/**
 * An agent the list never shows (a workflow's) is only known to have ended if
 * its last turn is heard to end. One that has been silent for three times the
 * stall limit, a quarter of an hour at least, is taken as stopped when it was
 * last heard, so it does not count as working for ever. That it stopped is
 * news from now, not from back then. One kept across a reload and never heard
 * from since may as well be deep in a long call: nothing true can be said of
 * it, so it is forgotten.
 */
function giveUpOnSilent(t: Tracker, agent: Agent, limits: Limits, now: number): void {
  const patience = Math.max(15, 3 * limits.stallMinutes) * 60_000
  const isBusy = agent.running.length > 0 || agent.asks.length > 0

  if (isBusy || now - agent.lastActivityAt < patience) {
    return
  }

  if (agent.metAt !== undefined && agent.lastActivityAt <= agent.metAt) {
    t.agents.delete(agent.id)
  } else {
    agent.state = 'killed'
    closeRun(agent, agent.lastActivityAt)
    agent.endSeenAt = now
  }
}

/** The record of an agent the list shows before any event of it was heard. */
function addListed(t: Tracker, id: string, entry: Listed, limits: Limits, now: number): void {
  const startedAt = finite(entry.startTime) ?? now
  const state = readState(entry.status) ?? 'running'
  const agent = addAgent(t, { id, state, startedAt }, limits, now)

  agent.isListed = true
  agent.tokenCount = finite(entry.tokenCount) ?? 0
  agent.lastActivityAt = Math.max(startedAt, finite(entry.lastRequestAt) ?? 0)
  takeDetails(agent, entry)
  takeLabel(agent, entry)
  takeSight(agent, entry)

  if (isEnded(agent)) {
    // Its real end was not seen: the last thing it was seen doing stands in.
    agent.endedAt = agent.lastActivityAt
  } else if (agent.state === 'idle') {
    // Met between two turns: when the last one ended is not known.
    agent.turnEndedAt = agent.lastActivityAt
  }
}

/** Brings a known record in line with its entry in the list. */
function updateListed(t: Tracker, agent: Agent, entry: Listed, now: number): void {
  const before = agent.state
  const wasListed = agent.isListed
  const isOutdated = agent.lastActivityAt > now
  const tokenCount = finite(entry.tokenCount) ?? agent.tokenCount
  const requestAt = finite(entry.lastRequestAt)

  agent.isListed = true
  takeDetails(agent, entry)
  takeLabel(agent, entry)
  takeSight(agent, entry)

  if (tokenCount !== agent.tokenCount) {
    agent.tokenCount = tokenCount
    agent.lastActivityAt = now
  }

  if (requestAt !== undefined) {
    agent.lastActivityAt = Math.max(agent.lastActivityAt, requestAt)
    settleBefore(agent, requestAt)
  }

  const endedAt = endOf(agent, now)
  const listed = readState(entry.status) ?? before

  if (isOutdated && ENDED.has(listed) && !ENDED.has(before)) {
    return
  }

  agent.state = listed

  if (agent.state === 'killed' && (agent.isDismissed === true || before === 'idle')) {
    // Sent home after its work was done, which the engine calls killed too,
    // and goes on calling so at every look from here on.
    if (ENDED.has(before)) {
      agent.state = before
    } else {
      leave(agent, now)
    }

    return
  }

  if (isEnded(agent)) {
    if (!ENDED.has(before)) {
      closeRun(agent, endedAt)
    }

    return
  }

  if (ENDED.has(before)) {
    // The list is the authority, and it says this run is not over.
    delete agent.endedAt
    delete agent.endSeenAt
    agent.lastActivityAt = now
  }

  // It rested, or the list itself had shown it as ended, and now it runs. An
  // agent the list had never shown is different: its turn was just heard to
  // end and the list may lag behind, so its answer stands.
  const wasWoken = before !== agent.state && (RESTING.has(before) || wasListed)
  // A request sent after the turn ended can only belong to the next turn.
  const hasAskedSince = requestAt !== undefined && agent.turnEndedAt !== undefined && requestAt > agent.turnEndedAt

  if (agent.state === 'running' && (wasWoken || hasAskedSince)) {
    // Back at work: the turn before, its answer and the quiet of the rest are
    // over. Without this, an agent that waited ten minutes on its helpers
    // would read as stalled at the moment it carries on.
    startTurn(t, agent, now, before)
  } else if (agent.state === 'idle' && agent.turnEndedAt === undefined && agent.running.length === 0) {
    // Its turn was not heard to end (a teammate in a pane of its own): this
    // look is the first to see it rest.
    agent.turnEndedAt = now
  }
}

/**
 * When the run of an agent that is over now came to its end. For one that was
 * resting that is the end of its last turn, which the brief has already told:
 * being dismissed later is no second piece of news.
 */
function endOf(agent: Agent, now: number): number {
  return agent.state === 'idle' ? (agent.turnEndedAt ?? now) : now
}

/**
 * A teammate is gone after its work was done: it was dismissed. It finished
 * when its last turn of work did, with the answer it gave then, so its going
 * is no news of its own.
 */
function leave(agent: Agent, now: number): void {
  const { lastTurn } = agent

  if (agent.turnEndedAt === undefined && lastTurn !== undefined) {
    // Seen at work once more, on nothing but the goodbye: back to the turn before.
    agent.turnEndedAt = lastTurn.endedAt

    if (lastTurn.answer !== undefined) {
      agent.answer = lastTurn.answer
    }

    if (lastTurn.endReason !== undefined) {
      agent.endReason = lastTurn.endReason
    }
  }

  agent.isDismissed = true
  agent.state = endState(agent.endReason)
  closeRun(agent, agent.turnEndedAt ?? now)
}

/** Whether the mod can hear an agent's loop, as the list says it. */
function takeSight(agent: Agent, entry: Listed): void {
  if (entry.isUnseen === true) {
    agent.isUnseen = true
  } else {
    delete agent.isUnseen
  }
}

/**
 * A model request is only sent once every tool call of the step before it has
 * returned. So whatever was open before the latest request is over, whether
 * its end was heard or not: `failed` stays unset for a call that ends here.
 */
function settleBefore(agent: Agent, requestAt: number): void {
  const over = agent.running.filter(call => call.startedAt < requestAt)

  agent.asks = agent.asks.filter(ask => ask.since >= requestAt)
  agent.running = agent.running.filter(call => call.startedAt >= requestAt)

  for (const call of over) {
    call.endedAt = requestAt
    keepRecent(agent, call)
  }
}

/** The engine's progress summary. Before it has one, it repeats the task there. */
function takeLabel(agent: Agent, entry: Listed): void {
  const label = filled(entry.label)

  if (label === undefined || label === entry.description) {
    delete agent.label
  } else {
    agent.label = label
  }
}

/** A status the engine has a word for, or undefined for anything else. */
function readState(value: unknown): AgentState | undefined {
  return STATES.find(state => state === value)
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/**
 * Adds a new record to the map, with nothing known yet but who it is, where
 * it stands and when it started. An active agent that arrives once the swarm
 * has been over for the idle limit opens the next swarm, so counts start over,
 * unless it is one more of a workflow run that is in the swarm already.
 */
function addAgent(
  t: Tracker,
  known: Pick<Agent, 'id' | 'state' | 'startedAt' | 'run'>,
  limits: Limits,
  now: number,
): Agent {
  const agent: Agent = {
    ...known,
    description: '',
    type: '',
    isListed: false,
    isWorkflow: false,
    // Dropped again by a spawn that was heard: see `noteSpawn`.
    metAt: now,
    lastActivityAt: known.startedAt,
    tokenCount: 0,
    running: [],
    recent: [],
    edited: {},
    asks: [],
    swarm: t.swarm,
  }

  const isSameRun = agent.run !== undefined && swarmAgents(t).some(one => one.run === agent.run)

  if (isActive(agent) && !isSameRun && isSwarmOver(t, limits, now)) {
    t.swarm += 1
    // Cleared here and not when the sync is done, so that a second new agent
    // of the same sync joins this swarm instead of opening one more.
    t.swarmEndedAt = null
    agent.swarm = t.swarm
  }

  t.agents.set(agent.id, agent)

  return agent
}

/** Takes what a spawn or a list entry says about an agent. Where it says nothing, what is known stays. */
function takeDetails(agent: Agent, from: Details): void {
  for (const key of DETAILS) {
    const value = filled(from[key])

    if (value !== undefined) {
      agent[key] = value
    }
  }
}

/** The state a run is left in by the way its last turn ended. */
function endState(reason: Agent['endReason']): AgentState {
  if (reason === 'aborted') {
    return 'killed'
  }

  return reason === 'error' || reason === 'refusal' ? 'failed' : 'completed'
}

/**
 * An ended agent has nothing in flight and waits on nobody. Its call history
 * is no longer judged, so only its last call is kept, for its summary.
 */
function closeRun(agent: Agent, endedAt: number): void {
  agent.endedAt = endedAt
  delete agent.endSeenAt
  agent.running = []
  agent.asks = []
  agent.recent = agent.recent.slice(-1)
  agent.edited = {}
}

/**
 * An agent is at work on a new turn: after it had ended, or after a turn of
 * it ended and it rested. Nothing of the turn before stands any more: not its
 * ending, not its answer. It counts in the swarm that is current now. Unless
 * it only waited on its own helpers it was woken for new work, and what it
 * called and edited before that is no ground for a verdict on this.
 */
function startTurn(t: Tracker, agent: Agent, now: number, from: AgentState = agent.state): void {
  if (agent.turnEndedAt !== undefined && !isEnded(agent)) {
    const { answer, endReason } = agent

    agent.lastTurn = {
      endedAt: agent.turnEndedAt,
      ...(answer === undefined ? {} : { answer }),
      ...(endReason === undefined ? {} : { endReason }),
    }
  }

  if (from !== 'waiting' && from !== 'running') {
    agent.turn = (agent.turn ?? 0) + 1
    agent.recent = []
    agent.edited = {}
  }

  agent.state = 'running'
  agent.lastActivityAt = now
  delete agent.endedAt
  delete agent.endSeenAt
  delete agent.endReason
  delete agent.turnEndedAt
  delete agent.answer
  delete agent.handedIn
  delete agent.doing

  if (agent.swarm < t.swarm) {
    agent.swarm = t.swarm
  }
}

/** True for the call with which a teammate agrees to be shut down. */
function isFarewell(note: CallNote): boolean {
  const message = note.tool === 'SendMessage' && isRecord(note.input) ? note.input.message : undefined

  return isRecord(message) && message.type === 'shutdown_response' && message.approve === true
}

/** Opens the ask of a call, once: asked again, it is still the same ask. */
function openAsk(agent: Agent, note: CallNote, now: number): void {
  if (!agent.asks.some(ask => ask.id === note.id)) {
    const what = askAtAGlance(note.tool, note.input, agent.cwd)
    const full = describeAsk(note.tool, note.input, agent.cwd, MAX_ASK)

    agent.asks.push({ id: note.id, what, ...(full !== what && { full }), since: now })
  }
}

/** Closes the ask of a call, if one is open. */
function closeAsk(agent: Agent, callId: string): void {
  const index = agent.asks.findIndex(ask => ask.id === callId)

  if (index !== -1) {
    agent.asks.splice(index, 1)
  }
}

/** Files a finished call under `recent`, which keeps the newest alone. */
function keepRecent(agent: Agent, call: Call): void {
  agent.recent.push(call)

  if (agent.recent.length > MAX_RECENT) {
    agent.recent.splice(0, agent.recent.length - MAX_RECENT)
  }
}

/** Remembers a successful edit. Past the cap, the path edited longest ago is forgotten. */
function keepEdit(agent: Agent, path: string, now: number): void {
  agent.edited[path] = now

  const edits = Object.entries(agent.edited)

  if (edits.length > MAX_EDITED) {
    const oldest = edits.reduce((a, b) => (b[1] < a[1] ? b : a))

    delete agent.edited[oldest[0]]
  }
}

// ---------------------------------------------------------------------------
// Swarms
// ---------------------------------------------------------------------------

/**
 * How many agents of the current swarm are at work: not over, and not a
 * teammate resting between two turns, which may never be woken again.
 */
export function activeCount(t: Tracker): number {
  let count = 0

  for (const agent of t.agents.values()) {
    if (agent.swarm === t.swarm && isActive(agent)) {
      count += 1
    }
  }

  return count
}

/**
 * Time passed that nothing was running in: the machine slept, or the process
 * was suspended. The clock that counts an agent's silence is moved on by it,
 * so that waking up does not make every agent look stalled at once. One that
 * was stalled already stays as it was: it is still the same stall.
 */
export function skipTime(t: Tracker, gap: number, limits: Limits, now: number): void {
  if (!(gap > 0)) {
    return
  }

  const stall = limits.stallMinutes > 0 ? limits.stallMinutes * 60_000 : Infinity

  for (const agent of t.agents.values()) {
    if (!isEnded(agent) && now - gap - agent.lastActivityAt < stall) {
      agent.lastActivityAt = Math.min(now, agent.lastActivityAt + gap)

      if (agent.metAt !== undefined) {
        // Moved along, or it would seem to have been seen at work since it was met.
        agent.metAt = Math.min(now, agent.metAt + gap)
      }
    }
  }
}

/** The agents of the current swarm, in the order they started. */
export function swarmAgents(t: Tracker): Agent[] {
  return [...t.agents.values()]
    .filter(agent => agent.swarm === t.swarm)
    .sort((a, b) => a.startedAt - b.startedAt)
}

/** True once the current swarm has been over for the idle limit. */
function isSwarmOver(t: Tracker, limits: Limits, now: number): boolean {
  return t.swarmEndedAt !== null && now - t.swarmEndedAt >= limits.newSwarmAfterIdleMinutes * 60_000
}

/**
 * A workflow run is a task of its own. Once all that came before the newest
 * run is over, and was so by the time that run began, the run opens a swarm of
 * its own, and the counts cover it alone. Runs follow each other within
 * seconds, and one that is called off may end just after the next one began.
 * Runs that were started together, or that overlap for longer, share a swarm.
 */
function leaveEarlierRuns(t: Tracker): void {
  const agents = swarmAgents(t)
  const begun = new Map<string, number>()

  // In the order they started, so the first one seen of a run is its start.
  for (const { run, startedAt } of agents) {
    if (run !== undefined && !begun.has(run)) {
      begun.set(run, startedAt)
    }
  }

  const [newest, at] = [...begun].pop() ?? []

  if (newest === undefined || at === undefined) {
    return
  }

  const before = agents.filter(agent => agent.run !== newest && agent.startedAt < at)
  const isOver = (agent: Agent) => !isActive(agent) && (finishedAt(agent) ?? Infinity) <= at + HANDOVER_MS

  // The first of them is the earliest: that close to this run, they were started together.
  if (before[0] === undefined || before[0].startedAt > at - HANDOVER_MS || !before.every(isOver)) {
    return
  }

  const earlier = new Set(before)

  t.swarm += 1

  for (const agent of agents) {
    if (!earlier.has(agent)) {
      agent.swarm = t.swarm
    }
  }
}

/**
 * Keeps `swarmEndedAt` true to its meaning: null while an agent of the
 * current swarm is at work, else the moment the last of them was seen to end
 * or to rest. Called at the end of everything that can change a state.
 */
function settleSwarm(t: Tracker, now: number): void {
  leaveEarlierRuns(t)

  let size = 0

  for (const agent of t.agents.values()) {
    if (agent.swarm !== t.swarm) {
      continue
    }

    if (isActive(agent)) {
      t.swarmEndedAt = null

      return
    }

    size += 1
  }

  if (size > 0 && t.swarmEndedAt === null) {
    t.swarmEndedAt = now
  }
}

/**
 * Forgets the ended agents of earlier swarms once the map has grown large,
 * oldest ending first. The current swarm and anything still active stay, and
 * so does anything the engine still lists: the next sync would only create it
 * again, and in the wrong swarm.
 */
function prune(t: Tracker, listed: ReadonlySet<string>): void {
  if (t.agents.size <= MAX_AGENTS) {
    return
  }

  const old = [...t.agents.values()]
    .filter(agent => agent.swarm < t.swarm && isEnded(agent) && !listed.has(agent.id))
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))

  for (const agent of old.slice(0, t.agents.size - KEPT_AGENTS)) {
    t.agents.delete(agent.id)
  }
}
