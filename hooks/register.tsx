import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

import type { Agent, Alert, Brief, Limits, Listed, Memo, Past, PastActive, Problem, Written } from '../types'

import { agentNames, canVisit, finishedAt, isEnded, nameAgents, openAsks, outcome } from './agents'
import { KIND_WORDS, briefText, buildBrief, chatDraft, findingFor, headOf, partNotes, stepDetail, swarmMark } from './brief'
import type { BriefInput } from './brief'
import { findProblems } from './checks'
import {
  MESSAGE_MAX,
  agentCard,
  askText,
  findAgent,
  listNames,
  messageLength,
  parseCommand,
  splitAsk,
} from './commands'
import type { Named } from './commands'
import { DEMO_SECONDS, DEMO_SPEED, demoAt } from './demo'
import { drawAlerts, keepAlerts } from './alerts'
import { drawPane, partKey, stepKey, toggled } from './pane'
import { placeAgents } from './parts'
import { pastKey, pastOf, rejoin, restorePast } from './past'
import { clean, hash, inShort, problemWords } from './text'
import {
  activeCount,
  createTracker,
  noteAlive,
  noteAsk,
  noteAutoCheck,
  noteCallAllowed,
  noteCallEnd,
  noteCallStart,
  noteSpawn,
  noteTurnEnd,
  skipTime,
  syncList,
} from './tracker'
import type { CallAnswer } from './tracker'
import {
  REPLY_SCHEMA,
  addUsage,
  buildRequest,
  callNames,
  decideWrite,
  fingerprint,
  hasNews,
  owedCount,
  parseReply,
  pickChanges,
  swarmSignature,
} from './written'

// ===========================================================================
// CONFIG: the limits you may want to change, in one place.
// Change a number and save. A mod loaded from its folder reloads by itself;
// an installed one picks it up at /reload-plugins. Setting stallMinutes,
// loopSameCalls or loopFailStreak to 0 turns that check off.
// (Sizes that only bound memory sit beside the code that uses them.)
// ===========================================================================
const LIMITS: Limits = {
  // Problem checks
  stallMinutes: 5, // Stalled: no activity for this long, unless a tool call is still running
  loopSameCalls: 4, // Looping: the same tool call with the same input this many times
  loopFailStreak: 3, // Looping: the same call failing this many times in a row
  needsYouAfterSeconds: 10, // A permission ask counts as "needs you" once it has waited this long

  // Telling you about it
  popupSeconds: 15, // How long the popup stays
  alertMinutes: 5, // How long the row above the prompt shows a problem. A question stays until it is answered

  // The pane
  autoOpenAgents: 4, // The pane opens by itself once this many subagents are running
  newSwarmAfterIdleMinutes: 2, // Counts start over when agents start this long after the last ones ended. A new workflow always starts over
  tickSeconds: 5, // How often the mod looks at the swarm

  // The written part: one small-model call for the whole swarm
  model: 'haiku',
  writeEverySeconds: 60, // At most one call per this many seconds
  maxAgentsPerWrite: 12, // Most agents described in one call
  trimTask: 200, // Characters of each agent's task that are sent
  trimMessage: 400, // Characters of each agent's latest message that are sent
  trimResult: 8000, // Characters of each agent's final result that are sent
  maxOutputTokens: 8000, // A cap, not a target: a small model may think before it answers
  modelTimeoutSeconds: 90,
}

const PANE = 'swarm-brief'
const TITLE = 'Swarm brief'
// The size asked for: columns when the pane docks beside the transcript, rows
// when it sits above the prompt. The person's own resizing wins.
const PANE_COLUMNS = 60
const PANE_ROWS = 18

// Tool calls are watched to see what each agent is doing. A hook that may
// match a tool keeps a web fetch or a web search from moving to the
// background, so those two tools are left alone: the mod must not change how
// anything runs.
const WATCHED = /^(?!(?:WebFetch|WebSearch)$)/
// A loop that has an id is a subagent's. The main conversation's has none, so
// its calls never reach these hooks.
const IN_AN_AGENT = /./

// The keys a tool call carries beside the tool's own arguments.
const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])
// An argument longer than this (a whole file being written, say) is kept as
// its start, its length and a hash of its first part, so that noting a call
// costs the same however large its input is.
const LONG_ARGUMENT = 4000
// When more finished agents are waiting to be told of than fit in one call (the
// pane was closed for a while, say), one call takes this many and less of each.
const CATCH_UP = { maxAgentsPerWrite: 40, trimResult: 5000 }
// The most findings held at once. Past it the oldest are dropped, and those
// agents show the start of their own answer again.
const MAX_FINDINGS_HELD = 400
// The person's own typing: at the terminal, over Remote Control, or in an app
// or script of theirs that runs Claude Code. Not another mod, a schedule, a
// channel or another session, which can all run a command too.
const FROM_THE_PERSON = new Set(['composer', 'bridge', 'sdk'])

// With nothing running, the list of agents is read every sixth look only.
const QUIET_LIST_EVERY = 6
// After this many failed looks in a row the mod stops its own timer.
const MAX_FAILURES = 5
// A look or a written part still unfinished after this many ticks of the timer
// (three minutes' worth) is given up on, so one call that never answers
// cannot stop the mod for good.
const GIVE_UP_TICKS = Math.ceil(180 / LIMITS.tickSeconds)
// A command waits this long for a fresh look at the swarm, then answers from
// what is known: /swarm-brief must answer even when the engine does not.
const COMMAND_WAITS_MS = 2000
// More time than this between two looks that the timer's ticks do not account
// for means nothing ran in between: the machine slept, or the process was
// suspended. No agent did anything then, so that time is not held against one.
const SLEPT_MS = Math.max(30_000, 3 * LIMITS.tickSeconds * 1000)

// How long the demo's last picture stays before the pane goes back to the real thing.
const DEMO_HOLDS_SECONDS = 60

const EMPTY_BRIEF: Brief = {
  hasAgents: false,
  isOver: false,
  title: '',
  counts: '',
  strip: { done: 0, needs: 0, wrong: 0, working: 0, stopped: 0 },
  summary: '',
  look: [],
  progress: [],
  healthy: '',
  stopped: [],
  settled: [],
  stale: null,
  footer: null,
}

const EMPTY_MEMO: Memo = {
  since: 0,
  lookedAt: 0,
  notified: [],
  tokens: { calls: 0, input: 0, output: 0 },
  written: null,
  writtenFor: null,
  writeError: null,
  told: {},
  finalFor: null,
}

const EMPTY_PAST: Past = { swarm: 1, swarmEndedAt: null, agents: [], active: [], paneOpenedFor: 0 }

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const briefAtom = atom({ plugin: 'swarm-brief', key: 'brief' } as const, EMPTY_BRIEF, {
  shape: 'brief-4',
})
const memoAtom = atom({ plugin: 'swarm-brief', key: 'memo' } as const, EMPTY_MEMO, {
  shape: 'memo-2',
})
const pastAtom = atom({ plugin: 'swarm-brief', key: 'past' } as const, EMPTY_PAST, {
  shape: 'past-2',
})
const openAtom = atom({ plugin: 'swarm-brief', key: 'open' } as const, [] as string[], {
  shape: 'open-1',
})
const alertsAtom = atom({ plugin: 'swarm-brief', key: 'alerts' } as const, [] as Alert[], {
  shape: 'alerts-1',
})

// ---------------------------------------------------------------------------
// What the module holds between events. A reload starts these over; the memo
// and the drawn brief come back from `$.state`, the agents from the list.
// ---------------------------------------------------------------------------

const tracker = createTracker()
let memo: Memo = EMPTY_MEMO
let alerts: Alert[] = []

// The clock, kept so the tool hooks need no call of their own to read it.
let clockAt = 0
let perfAt = 0

let timer: { cancel: () => void } | undefined
let ticks = 0
let looking: Promise<void> | undefined
let lookingSince = 0
// Counts the looks started, so one that was given up on can tell it is stale.
let lookNumber = 0
// When the last look read the clock, and the tick count then.
let lookedAt = 0
let lookedAtTick = 0
let quietLooks = 0
let failures = 0
let isListDue = true
let published = ''
// The look whose brief is on show: Caught up clears what that one knew of.
let shownAt = 0
let remembered = ''
let logged = new Set<string>()
// After a reload: what is kept of the agents the list shows, until the list is read.
let rejoining: PastActive[] = []
// The swarm a reload came in the middle of. What its agents edited before is not known.
let rejoinedSwarm = 0

// The demo: when it began, or 0 while none plays.
let demoBegan = 0
let demoTimer: { cancel: () => void } | undefined

// The pane
let openedForSwarm = 0
let mayBeUndrawn = false
let isPaneDrawn = false
// Whether the person's own /swarm-brief drew it: with nothing running, no look asks again.
let wasPlaced = false

// The written part
let isWriting = false
let writingSince = 0
// Counts the calls started, so one that was given up on cannot land over a newer one.
let writeNumber = 0
let lastWriteAt = 0
// The swarm as it stood when a call last failed: the same request is not made twice.
let failedFor = ''
// A swarm in which nothing has happened yet. The written part starts out as
// "made for" this, so the first call waits for a real change.
const NOTHING_YET = swarmSignature({ agents: [], problems: [], limits: LIMITS, now: 0 })
// What the model was last told of each agent. Kept in the memo too, as `told`.
let sent: Record<string, string> = {}
let tokensAtLastRead: Record<string, number> = {}
let latestSeen: Record<string, string> = {}

/** What the swarm looked like when the written part was made. */
function writtenFor(): string {
  // `?? ` also covers a memo stored before this field existed.
  return memo.writtenFor ?? NOTHING_YET
}

function nowMs(): number {
  // Before the first reading of the engine's clock, the machine's own stands in.
  return clockAt === 0 ? Date.now() : clockAt + (performance.now() - perfAt)
}

async function syncClock($: EngineInterface): Promise<number> {
  clockAt = await $.clock.now()
  perfAt = performance.now()

  return clockAt
}

/** Says an internal failure once per place, in a dim transcript line the model never reads. */
function report($: EngineInterface, where: string, error: unknown): void {
  if (logged.has(where)) {
    return
  }

  logged.add(where)

  try {
    const why = error instanceof Error ? error.message : String(error)

    $.ui.log(`swarm-brief: ${where} failed (${clean(why, 120)}). The session is not affected.`)
  } catch {
    // Nothing more to try: the mod must never get in the session's way.
  }
}

function toListed(info: AgentInfo): Listed {
  return {
    id: info.id,
    name: info.name,
    description: info.description,
    type: info.type,
    status: info.status,
    parentId: info.parentId,
    cwd: info.cwd,
    label: info.label,
    startTime: info.startTime,
    tokenCount: info.tokenCount,
    lastRequestAt: info.lastRequest?.at,
    // A teammate in a terminal pane of its own: the engine runs no loop for it
    // here, so it has no model to name and no event of it is heard. Asked of
    // teammates alone, so that a subagent is always judged.
    isUnseen: info.kind === 'in_process_teammate' && info.model === undefined,
  }
}

/** A tool call's own arguments, without the keys the engine adds beside them. */
function inputOf(e: object): Record<string, unknown> {
  const input: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(e)) {
    if (!RESERVED.has(key)) {
      input[key] = typeof value === 'string' && value.length > LONG_ARGUMENT ? shortened(value) : value
    }
  }

  return input
}

function shortened(value: string): string {
  return `${value.slice(0, 500)} [${value.length} characters, ${hash(value.slice(0, 65_536))}]`
}

function allAgents(): Agent[] {
  return [...tracker.agents.values()]
}

/** A failed or stopped agent is news until the person has looked past it. */
function isNews(problem: Problem): boolean {
  if (problem.kind !== 'failed' && problem.kind !== 'stopped') {
    return true
  }

  const agent = tracker.agents.get(problem.agentIds[0] ?? '')
  const at = agent === undefined ? undefined : finishedAt(agent)

  return at !== undefined && at >= memo.since
}

/** The agents the model is told of: the ones the pane is about. */
function tellable(agents: Agent[]): Agent[] {
  return agents.filter(agent => agent.swarm === tracker.swarm || finishedAt(agent) === undefined)
}

/** How many finished agents the model has still to be told of. What the person has dealt with is not owed. */
function owedNow(agents: Agent[]): number {
  return owedCount({ agents: tellable(agents), sent, since: memo.caughtUpAt ?? 0, limits: LIMITS })
}

/** Whether the swarm is over and its one final brief has not been made yet. */
function isFinalOwed(): boolean {
  return tracker.swarmEndedAt !== null && memo.finalFor !== tracker.swarmEndedAt
}

// ---------------------------------------------------------------------------
// State that outlives a reload
// ---------------------------------------------------------------------------

async function loadMemo($: EngineInterface): Promise<void> {
  const stored = await read($, memoAtom)
  const now = await syncClock($)

  // The first load of a session: "since you last looked" starts now.
  memo = stored.since === 0 ? { ...stored, since: now, lookedAt: now } : stored

  if (stored.since === 0) {
    await saveMemo($)
  }

  // After a reload: the agents that had ended come back, and what the pane
  // shows now is known, so it is only redrawn when the brief really differs.
  const past = await read($, pastAtom)

  rejoining = restorePast(tracker, past, now)
  rejoinedSwarm = past.agents.length + past.active.length > 0 ? tracker.swarm : 0
  openedForSwarm = past.paneOpenedFor
  remembered = pastMark()
  published = JSON.stringify(await read($, briefAtom))
  alerts = await read($, alertsAtom)

  // What the model was told, and when it was last called: a reload buys no early call.
  sent = { ...memo.told }
  lastWriteAt = Math.max(memo.written?.at ?? 0, memo.writeError?.at ?? 0)
}

/** Changes exactly when what is stored of the past would. Cheap: it is asked at every look. */
function pastMark(): string {
  return `${pastKey(tracker)}|${openedForSwarm}`
}

/** Keeps what a reload of the mod must find again. Never throws: the pane must not go blank over it. */
async function savePast($: EngineInterface): Promise<void> {
  const mark = pastMark()

  if (mark === remembered) {
    return
  }

  try {
    const past: Past = { ...pastOf(tracker), paneOpenedFor: openedForSwarm }

    await update($, pastAtom, () => past)
    // Only once it is stored: a write that failed is tried again at the next look.
    remembered = mark
  } catch (error) {
    report($, 'storing what a reload needs', error)
  }
}

async function saveMemo($: EngineInterface): Promise<void> {
  // The memo as it stands when the write lands, so an older save can never land last.
  await update($, memoAtom, () => memo)
}

/** What every question about the brief is answered from. */
function briefInput(agents: Agent[], problems: Problem[], now: number): BriefInput {
  return {
    agents,
    swarm: tracker.swarm,
    problems,
    memo,
    limits: LIMITS,
    now,
    isWrittenCurrent: swarmSignature({ agents, problems, limits: LIMITS, now }) === writtenFor(),
    isRejoined: rejoinedSwarm === tracker.swarm,
  }
}

/** The invented swarm of the demo as it stands at `now`, or null while none plays. */
function demoInput(now: number): BriefInput | null {
  if (demoBegan === 0) {
    return null
  }

  const seconds = Math.min(DEMO_SECONDS, Math.max(0, (now - demoBegan) / 1000))

  return {
    ...demoAt(seconds, demoBegan, LIMITS),
    swarm: 1,
    limits: LIMITS,
    now: demoBegan + seconds * 1000 * DEMO_SPEED,
  }
}

/** The brief in words, from what is known at `now`. */
function briefOf(agents: Agent[], problems: Problem[], now: number): Brief {
  const demo = demoInput(now)

  if (demo !== null) {
    const brief = buildBrief(demo)

    return { ...brief, title: `Demo: ${brief.title}`, footer: 'made up, no tokens spent' }
  }

  // One fixed value while there is nobody, so nothing is rewritten as time passes.
  return agents.length === 0 ? EMPTY_BRIEF : buildBrief(briefInput(agents, problems, now))
}

/** All there is to say of one agent, for a row the person opened. */
function detailOf(agentId: string): string {
  const demo = demoInput(nowMs())
  const invented = demo?.agents.find(one => one.id === agentId)

  if (demo !== null && invented !== undefined) {
    return stepDetail(invented, demo)
  }

  const agent = tracker.agents.get(agentId)

  if (agent === undefined) {
    return ''
  }

  const agents = allAgents()
  const now = nowMs()

  return stepDetail(agent, briefInput(agents, findProblems(agents, LIMITS, now), now))
}

/** Redraws the pane when the brief changed. */
async function publish($: EngineInterface, agents: Agent[], problems: Problem[], now: number): Promise<Brief> {
  const brief = briefOf(agents, problems, now)
  const spelled = JSON.stringify(brief)

  if (spelled !== published) {
    published = spelled

    try {
      await update($, briefAtom, () => brief)
    } catch (error) {
      published = ''
      throw error
    }
  }

  shownAt = now

  return brief
}

// ---------------------------------------------------------------------------
// The look: every few seconds, read the swarm and act on what changed
// ---------------------------------------------------------------------------

function look($: EngineInterface, mayWrite: boolean): Promise<void> {
  // One look at a time: a second caller waits on the one under way.
  if (looking !== undefined && ticks - lookingSince < GIVE_UP_TICKS) {
    return looking
  }

  const started: Promise<void> = lookOnce($, mayWrite).finally(() => {
    if (looking === started) {
      looking = undefined
    }
  })

  looking = started
  lookingSince = ticks

  return started
}

/** Reads the engine's list. What happens while it is on its way makes the next read due again. */
async function readList($: EngineInterface): Promise<Listed[]> {
  isListDue = false

  try {
    return (await $.agent.list()).filter(info => info != null).map(toListed)
  } catch (error) {
    isListDue = true
    throw error
  }
}

async function lookOnce($: EngineInterface, mayWrite: boolean): Promise<void> {
  lookNumber += 1

  const mine = lookNumber

  try {
    const now = await syncClock($)
    // Time since the last look that the timer's ticks do not account for.
    const unticked = lookedAt === 0 ? 0 : now - lookedAt - (ticks - lookedAtTick) * LIMITS.tickSeconds * 1000

    lookedAt = now
    lookedAtTick = ticks

    if (unticked > SLEPT_MS) {
      skipTime(tracker, unticked, LIMITS, now)
      isListDue = true
    }

    const isBusy = activeCount(tracker) > 0

    if (memo.since === 0) {
      // What it remembered could not be read: start counting from now.
      memo = { ...memo, since: now, lookedAt: now }
    }

    quietLooks = isBusy || isListDue ? 0 : quietLooks + 1

    if (quietLooks % QUIET_LIST_EVERY === 0) {
      const listed = await readList($)

      // This look was given up on and a newer one has run: its list is old news.
      if (mine !== lookNumber) {
        return
      }

      syncList(tracker, listed, LIMITS, now)

      if (rejoining.length > 0) {
        rejoin(tracker, rejoining)
        rejoining = []
      }
    }

    const agents = allAgents()

    if (agents.length === 0) {
      // Nothing to watch. The pane is only touched if it still shows an old brief.
      await savePast($)
      await saveAlerts($, [])
      await publish($, agents, [], now)
      failures = 0

      return
    }

    const problems = findProblems(agents, LIMITS, now)
    const isPaneOpen = await tendPane($)

    await notify($, agents, problems, now)
    await savePast($)
    await publish($, agents, problems, now)

    if (mayWrite) {
      // Not awaited: a model call takes seconds and the pane keeps up meanwhile.
      void write($, agents, problems, isPaneOpen, now)
    }

    failures = 0
  } catch (error) {
    failures += 1
    report($, 'reading the swarm', error)

    if (failures >= MAX_FAILURES && timer !== undefined) {
      const stopped = timer

      timer = undefined
      report($, 'the mod (it paused itself; /swarm-brief starts it again)', error)

      try {
        stopped.cancel()
      } catch {
        // Already gone.
      }
    }
  }
}

/** A look for a command: waited for a moment only, since a command must answer whatever the engine does. */
async function lookBriefly($: EngineInterface): Promise<void> {
  if (timer === undefined) {
    // The mod had paused itself. Any /swarm-brief starts it again.
    arm($)
  }

  isListDue = true

  const patience = $.clock.sleep(COMMAND_WAITS_MS).catch(() => undefined)

  await Promise.race([look($, false), patience])
}

function arm($: EngineInterface): void {
  try {
    timer?.cancel()
  } catch {
    // Already gone.
  }

  failures = 0
  // A fresh start: what goes wrong from here on is said again, once per place.
  logged = new Set()
  timer = $.clock.every(LIMITS.tickSeconds * 1000, () => {
    ticks += 1
    void look($, true)
  })
}

// ---------------------------------------------------------------------------
// The pane: open it by itself for a real swarm, and say whether it shows
// ---------------------------------------------------------------------------

/** Opens the pane for a swarm that grew large, and answers whether the pane is drawn now. */
async function tendPane($: EngineInterface): Promise<boolean> {
  const active = activeCount(tracker)

  if (active >= LIMITS.autoOpenAgents && openedForSwarm !== tracker.swarm) {
    // Once per swarm: a pane the person closed stays closed. Opened from a
    // timer it is unasked, so the engine itself holds it back on a terminal
    // that is too narrow and shows it once there is room.
    const before = openedForSwarm

    openedForSwarm = tracker.swarm

    try {
      const opened = await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })

      mayBeUndrawn = !opened.isPlaced
    } catch (error) {
      // Not opened after all: the next look tries again, and this one goes on.
      openedForSwarm = before
      report($, 'opening the pane', error)
    }
  }

  // With nothing running the answer only matters while a final brief is owed
  // or a pane waits undrawn, and then a look in six is often enough.
  const isAsked = active > 0 || ((isFinalOwed() || mayBeUndrawn) && quietLooks % QUIET_LIST_EVERY === 0)

  if (!isAsked) {
    return isPaneDrawn
  }

  const mine = (await $.ui.panes()).find(pane => pane.id === PANE)

  // Drawn, and not a tab behind another pane: only then can anybody read it.
  isPaneDrawn = mine?.isPlaced === true && mine.isShown

  if (mayBeUndrawn && active === 0) {
    mayBeUndrawn = false

    // It never fitted: do not let it appear after the swarm is over.
    if (mine !== undefined && !mine.isPlaced) {
      await $.ui.close({ id: PANE })
    }
  }

  return isPaneDrawn
}

// ---------------------------------------------------------------------------
// One notification when an agent starts needing the person or first looks wrong
// ---------------------------------------------------------------------------

// What is kept of notifications no longer on show, so the list cannot grow for ever.
const OLD_KEYS_KEPT = 200
// The most agents of one clash remembered pair by pair. Past a dozen on one
// file, one more is no longer news.
const MOST_IN_CLASH = 12

/** Something to tell the person of, once: `keys` are what it is remembered by. */
type Notice = { keys: string[]; agentId: string; who: string; text: string; isAsk: boolean }

/**
 * What a clash is remembered by: each pair of agents in it. The same two
 * agents on six files are one problem. Two other agents on the same file an
 * hour later are a new one, and so is an agent that joins.
 */
function pairsOf(agentIds: readonly string[]): string[] {
  const ids = [...agentIds].sort().slice(0, MOST_IN_CLASH)
  const pairs: string[] = []

  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      pairs.push(`clash:${ids[i]}+${ids[j]}`)
    }
  }

  return pairs
}

async function notify($: EngineInterface, agents: Agent[], problems: Problem[], now: number): Promise<void> {
  const names = nameAgents(agents)
  const found: Notice[] = []

  for (const agent of agents) {
    for (const ask of openAsks(agent, LIMITS, now)) {
      found.push({
        keys: [`ask:${agent.id}:${ask.id}`],
        agentId: agent.id,
        who: names.get(agent.id) ?? 'An agent',
        text: `needs you: ${ask.what}`,
        isAsk: true,
      })
    }
  }

  for (const problem of problems) {
    if (isNews(problem)) {
      const who = problem.agentIds
        .map(id => names.get(id) ?? 'an agent')
        .sort()
        .join(' + ')

      found.push({
        // Every other problem's key says which occurrence it is (see checks.ts).
        keys: problem.kind === 'clashing' ? pairsOf(problem.agentIds) : [problem.key],
        agentId: problem.agentIds[0] ?? '',
        who: `${who}:`,
        text: problemWords(KIND_WORDS[problem.kind], problem.evidence),
        isAsk: false,
      })
    }
  }

  // News is whatever brings a key not told of before. Taken one by one, so
  // that of two things with the same key in one look only the first is news.
  const known = new Set(memo.notified)
  const added: string[] = []
  const fresh: Notice[] = []

  for (const notice of found) {
    const unknown = notice.keys.filter(key => !known.has(key))

    if (unknown.length > 0) {
      fresh.push(notice)

      for (const key of unknown) {
        known.add(key)
        added.push(key)
      }
    }
  }

  // A key that is still on show.
  const live = new Set(found.flatMap(notice => notice.keys))

  if (fresh.length === 0) {
    await saveAlerts($, keepAlerts(alerts, [], live, now))

    return
  }

  // Remembered before anything is shown, so nothing below can repeat one. A
  // key that is still on show is never dropped: dropped, it would be news
  // again at the next look.
  memo = {
    ...memo,
    notified: [
      ...memo.notified.filter(key => !live.has(key)).slice(-OLD_KEYS_KEPT),
      ...memo.notified.filter(key => live.has(key)),
      ...added,
    ],
  }

  try {
    await saveMemo($)
  } catch (error) {
    // Kept in memory all the same: the notification still goes out, once.
    report($, 'remembering a notification', error)
  }

  const workflows = new Set(agents.filter(agent => agent.isWorkflow).map(agent => agent.id))
  const told = fresh.map(notice => ({
    key: notice.keys[0] ?? '',
    agentId: notice.agentId,
    who: notice.who,
    text: notice.text,
    isAsk: notice.isAsk,
    isWorkflow: workflows.has(notice.agentId),
    until: notice.isAsk ? null : now + LIMITS.alertMinutes * 60_000,
  }))

  await saveAlerts($, keepAlerts(alerts, told, live, now))

  if (fresh.length > 0) {
    const more = fresh.length > 3 ? ` (+${fresh.length - 3} more)` : ''

    const text = clean(`${fresh.slice(0, 3).map(notice => `${notice.who} ${inShort(notice.text)}`).join(' | ')}${more}`, 400)

    // Not awaited: the person's own notification hooks run first and may be slow.
    void announce($, text, fresh.some(notice => notice.isAsk) ? 'Answer below.' : 'Click its row above your prompt.')
  }
}

/** Keeps what the row above the prompt shows, and redraws it when that changed. Never throws. */
async function saveAlerts($: EngineInterface, next: Alert[]): Promise<void> {
  if (JSON.stringify(next) === JSON.stringify(alerts)) {
    return
  }

  alerts = next

  try {
    await update($, alertsAtom, () => next)
  } catch (error) {
    report($, 'the row above the prompt', error)
  }
}

/** A click on an alert: puts its agent on screen, or where that cannot be, its details in the pane. */
async function goTo($: EngineInterface, alert: Alert): Promise<void> {
  try {
    // First of all: it only works while the click is being answered.
    const isOnScreen = !alert.isWorkflow && (await $.ui.view({ agentId: alert.agentId })).deny === undefined

    if (!isOnScreen) {
      const place = placeAgents(allAgents()).get(alert.agentId)
      // Its part, and in there the agent itself.
      const keys = [...(place === undefined ? [] : [partKey(place.key)]), stepKey(alert.agentId)]

      await update($, openAtom, open =>
        keys.reduce((all, key) => (all.includes(key) ? all : toggled(all, key)), open),
      )
      await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })
    }

    // Seen now. A question stays until it is answered.
    if (!alert.isAsk) {
      await dismiss($, alert)
    }
  } catch (error) {
    report($, 'opening an agent', error)
  }
}

/**
 * A click under an opened row: puts the agent on screen, where the person can
 * talk to it. One that cannot be shown (a workflow's, or one that ended) is
 * taken up in the main chat: what is wrong is put in the prompt, after what
 * stands there, for the person to change and send. Nothing is sent for them.
 */
async function goOrAsk($: EngineInterface, agentId: string): Promise<void> {
  try {
    const agent = tracker.agents.get(agentId)

    if (demoInput(nowMs()) !== null || agent === undefined) {
      $.ui.toast(agent === undefined ? 'This agent is made up, or long gone' : 'The demo is still playing')

      return
    }

    // First of all: it only works while the click is being answered.
    if (canVisit(agent) && (await $.ui.view({ agentId })).deny === undefined) {
      return
    }

    const agents = allAgents()
    const now = nowMs()
    const text = chatDraft(agent, briefInput(agents, findProblems(agents, LIMITS, now), now))

    // Where another agent is on screen, the prompt would go to that one.
    await $.ui.view({})

    const { text: before } = await $.prompt.read()
    const { isFilled } = await $.prompt.fill({ text: before.trim() === '' ? text : `\n${text}`, mode: before.trim() === '' ? 'replace' : 'append' })

    $.ui.toast(isFilled ? 'Added to your prompt. Change it if you like, then press Enter' : 'The prompt is busy, try again in a moment')
  } catch (error) {
    report($, 'going to an agent', error)
  }
}

async function dismiss($: EngineInterface, alert: Alert): Promise<void> {
  await saveAlerts($, alerts.filter(one => one.key !== alert.key))
}

async function backToMain($: EngineInterface): Promise<void> {
  try {
    await $.ui.view({})
  } catch (error) {
    report($, 'going back', error)
  }
}

/**
 * A native notification where the person has a channel for one, else a popup
 * inside Claude Code. A click there only closes it, and Claude Code opens no
 * agent for a popup of a mod's own either, so it ends in `where` to go: the
 * question itself, or while none is open the row above the prompt.
 */
async function announce($: EngineInterface, text: string, where: string): Promise<void> {
  let isShown = false

  try {
    const result = await $.ui.notify(text, { title: TITLE })

    // A bell alone carries no words.
    isShown = result.isSent && result.channel !== 'terminal_bell'
  } catch {
    isShown = false
  }

  try {
    if (!isShown) {
      $.ui.toast(`${text}${/[.!?\u2026"]$/.test(text) ? '' : '.'} ${where}`, { timeoutMs: LIMITS.popupSeconds * 1000 })
    }
  } catch {
    // Nothing more to try.
  }
}

// ---------------------------------------------------------------------------
// The written part: one small-model call for the whole swarm
// ---------------------------------------------------------------------------

/** The latest thing an agent said, read only for agents that moved since the last read. */
async function readLatest($: EngineInterface, agents: Agent[]): Promise<Record<string, string>> {
  const moved = agents
    .filter(agent => agent.isListed && !isEnded(agent) && tokensAtLastRead[agent.id] !== agent.tokenCount)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, LIMITS.maxAgentsPerWrite)

  await Promise.all(
    moved.map(async agent => {
      try {
        const rows = await $.session.messages({ agentId: agent.id, last: 4 })

        tokensAtLastRead[agent.id] = agent.tokenCount

        if (!Array.isArray(rows)) {
          return
        }

        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const row = rows[i]

          if (row !== undefined && row.role === 'assistant' && row.text.trim() !== '') {
            // Kept short: it is only ever sent or shown cut to a few hundred characters.
            latestSeen[agent.id] = row.text.slice(0, 2000)

            return
          }
        }
      } catch {
        // No transcript to read (a workflow's agent, say): its label stands in.
      }
    }),
  )

  return latestSeen
}

async function write(
  $: EngineInterface,
  agents: Agent[],
  problems: Problem[],
  isPaneOpen: boolean,
  now: number,
): Promise<void> {
  if (isWriting && ticks - writingSince < GIVE_UP_TICKS) {
    return
  }

  let signature = ''

  // Deciding costs nothing and calls nothing. It is guarded all the same:
  // this runs unawaited, where a throw would have nowhere to go.
  try {
    signature = swarmSignature({ agents, problems, limits: LIMITS, now })

    const decision = decideWrite({
      now,
      lastWriteAt,
      // Something is new since the last brief, or a finished agent is still
      // to be told of. And not the very state a call just failed on.
      isDirty: (hasNews(signature, writtenFor()) || owedNow(agents) > 0) && signature !== failedFor,
      activeCount: activeCount(tracker),
      isFinalOwed: isFinalOwed(),
      isPaneOpen,
      limits: LIMITS,
    })

    if (decision === 'wait') {
      return
    }

    if (decision === 'final' && tracker.swarmEndedAt !== null) {
      // The one final brief for this swarm, whatever becomes of it.
      memo = { ...memo, finalFor: tracker.swarmEndedAt }
    }
  } catch (error) {
    report($, 'deciding on the written part', error)

    return
  }

  writeNumber += 1

  const mine = writeNumber

  isWriting = true
  writingSince = ticks
  lastWriteAt = now

  try {
    const names = nameAgents(agents)
    const latest = await readLatest($, agents)
    const picked = pickChanges({
      agents: tellable(agents),
      names,
      places: placeAgents(agents),
      sent,
      latest,
      limits: owedNow(agents) > LIMITS.maxAgentsPerWrite ? { ...LIMITS, ...CATCH_UP } : LIMITS,
      now,
      since: memo.caughtUpAt ?? 0,
    })
    // The agents as they are now: what the model writes is about this moment,
    // and they move on while it does.
    const then = agents.map(agent => ({ ...agent, asks: [...agent.asks] }))
    // A finding counts for an agent whose result this very request holds, and for no other.
    const ids = callNames(
      then.filter(agent => picked.prints[agent.id] !== undefined && finishedAt(agent) !== undefined),
      names,
    )
    const input = briefInput(then, problems, now)
    const brief = buildBrief(input)
    const isSummaryCurrent = memo.written !== null && memo.written.mark === swarmMark(input)
    const request = buildRequest({
      counts: `${brief.title}: ${brief.counts}`,
      parts: partNotes(input),
      // One that no longer holds would only be repeated.
      previous: isSummaryCurrent ? (memo.written?.read ?? null) : null,
      changes: picked.changes,
      skipped: picked.skipped,
    })
    const answer = await $.model.complete({
      model: LIMITS.model,
      system: request.system,
      prompt: request.prompt,
      schema: REPLY_SCHEMA,
      // The cheapest setting the model has: this is a summary, not a judgment.
      effort: 'low',
      maxTokens: LIMITS.maxOutputTokens,
      timeoutMs: LIMITS.modelTimeoutSeconds * 1000,
    })
    const at = nowMs()
    const parsed = answer.isAnswered ? parseReply(answer.text, ids) : null

    // Counted whatever becomes of it: the tokens were spent.
    memo = { ...memo, tokens: addUsage(memo.tokens, answer.usage) }

    if (mine !== writeNumber) {
      // Given up on, and a newer call has been made since: this one is old news.
    } else if (parsed !== null) {
      sent = { ...sent, ...picked.prints }

      // The findings about every other agent still stand. Not one about an
      // agent that was told of anew: it was about an older answer.
      const covered = new Set([...Object.keys(picked.prints), ...parsed.findings.flatMap(one => one.agentIds)])
      const kept = (memo.written?.findings ?? [])
        .map(one => ({ ...one, agentIds: one.agentIds.filter(id => !covered.has(id) && tracker.agents.has(id)) }))
        .filter(one => one.agentIds.length > 0)
      const written: Written = {
        at,
        read: parsed.summary,
        findings: [...parsed.findings, ...kept].slice(0, MAX_FINDINGS_HELD),
        counts: brief.counts,
      }

      memo = { ...memo, told: { ...sent }, written, writtenFor: signature, writeError: null }
      // Which parts need a look by what it just found: once that changes, its summary may be wrong.
      memo = { ...memo, written: { ...written, mark: swarmMark({ ...input, memo }) } }
      failedFor = ''
    } else {
      memo = { ...memo, writeError: { at, why: whyFailed(answer) } }
      // Not asked again until something else changes: the same request would fail the same way.
      failedFor = signature
    }
  } catch (error) {
    // The engine refused to send it (a blocked model, say), or another mod did.
    if (mine === writeNumber) {
      memo = { ...memo, writeError: { at: nowMs(), why: 'the request was refused' } }
      failedFor = signature
    }

    report($, 'the written part', error)
  } finally {
    if (mine === writeNumber) {
      isWriting = false
    }

    forgetGone()
    // What the model was told goes where a reload finds it.
    memo = { ...memo, told: { ...sent } }
  }

  try {
    await saveMemo($)
    await publish($, allAgents(), findProblems(allAgents(), LIMITS, nowMs()), nowMs())
  } catch (error) {
    report($, 'showing the written part', error)
  }
}

/** Drops what was kept for agents the tracker no longer holds, so nothing grows for ever. */
function forgetGone(): void {
  for (const kept of [sent, tokensAtLastRead, latestSeen]) {
    for (const id of Object.keys(kept)) {
      if (!tracker.agents.has(id)) {
        delete kept[id]
      }
    }
  }
}

function whyFailed(answer: { isAnswered: boolean; reason?: string; error?: string; status?: number | null }): string {
  if (answer.isAnswered) {
    return 'the reply could not be read'
  }

  if (answer.reason === 'api-error') {
    return clean(`${answer.error ?? 'error'}${answer.status == null ? '' : ` ${answer.status}`}`, 40).replace(/_/g, ' ')
  }

  return answer.reason === 'aborted' ? 'timed out' : 'empty reply'
}

// ---------------------------------------------------------------------------
// /swarm-brief, /swarm-brief <agent name>, /swarm-brief ask <agent name> <message>
// (Claude Code ships a /brief of its own and refuses that name to a mod.)
// ---------------------------------------------------------------------------

// What a command answers is plain text, drawn as such by the `CommandOutput`
// hook below: names, paths and results are an agent's own words.

/** A name, or what the person typed, inside a sentence. */
function quote(text: string): string {
  return `"${clean(text, 200)}"`
}

function named(agents: Agent[]): Named[] {
  const names = agentNames(agents)

  // The current swarm first, so that the names listed back are the ones at hand.
  return [...agents]
    .sort((a, b) => b.swarm - a.swarm || a.startedAt - b.startedAt)
    .flatMap(agent => {
      const known = names.get(agent.id)

      return known === undefined ? [] : [{ id: agent.id, ...known }]
    })
}

/** The agents by name, for an answer that could not settle on one. */
function namesOf(agents: Agent[]): string {
  const all = named(agents)

  return all.length === 0 ? 'none yet' : listNames(all, 8)
}

/** Plays the invented swarm in the pane. It starts no agent, calls no model and tells nobody anything. */
async function playDemo($: EngineInterface, isFromPerson: boolean): Promise<string> {
  if (!isFromPerson) {
    return 'The demo only plays when you type /swarm-brief demo yourself.'
  }

  if (activeCount(tracker) > 0) {
    return 'Your own agents are at work, so the pane stays with them. Try the demo once they are done.'
  }

  const opened = await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })

  if (!opened.isPlaced) {
    return 'There is no room for the pane here. Make the window wider and try again.'
  }

  endDemo()
  demoBegan = await syncClock($)
  await publish($, allAgents(), [], demoBegan)
  demoTimer = $.clock.every(1000, () => void tickDemo($))

  return `Playing a made-up swarm for ${DEMO_SECONDS} seconds. It costs no tokens. /swarm-brief ends it.`
}

async function tickDemo($: EngineInterface): Promise<void> {
  try {
    const now = await syncClock($)

    // Real agents always come first, and the last picture does not stay for ever.
    if (activeCount(tracker) > 0 || now - demoBegan > (DEMO_SECONDS + DEMO_HOLDS_SECONDS) * 1000) {
      endDemo()
    }

    const agents = allAgents()

    await publish($, agents, findProblems(agents, LIMITS, now), now)
  } catch (error) {
    endDemo()
    report($, 'the demo', error)
  }
}

function endDemo(): void {
  demoBegan = 0

  try {
    demoTimer?.cancel()
  } catch {
    // Already gone.
  }

  demoTimer = undefined
}

async function openBrief($: EngineInterface, isFromPerson: boolean): Promise<string> {
  if (isFromPerson) {
    endDemo()
  }

  // Always: a timer the engine ended would otherwise never start again.
  arm($)

  // First, while this still answers the person's own command: asked for, the
  // pane is placed at any width. A schedule, another mod or another session
  // that runs the command gets the brief as text alone: it opens nothing, and
  // it moves no mark, since the person has not looked.
  const opened = isFromPerson
    ? await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })
    : { isPlaced: false as const }

  if (isFromPerson && activeCount(tracker) > 0) {
    // Opened for this swarm, so closing it closes it for good. An empty pane
    // opened before any swarm does not use up the next one's own opening.
    openedForSwarm = tracker.swarm
  }

  if (isFromPerson) {
    wasPlaced = opened.isPlaced

    if (!opened.isPlaced && memo.lookedAt > 0) {
      // Too narrow for a pane, so there is none to close: the last answer is what they saw.
      memo = { ...memo, clearedAt: Math.max(memo.clearedAt ?? 0, memo.lookedAt) }
    }
  }

  await lookBriefly($)

  // Marked after the look and not before it, and one tick past it: what that
  // look only now found out about is on show below, so it is old news at the
  // next /swarm-brief.
  const now = await syncClock($)

  if (isFromPerson) {
    // What finished since the previous look shows now, and this look is the
    // mark the next one starts from.
    memo = { ...memo, since: memo.lookedAt === 0 ? now : Math.max(memo.lookedAt, memo.clearedAt ?? 0), lookedAt: now + 1 }
    await saveMemo($)
  }

  const agents = allAgents()
  const problems = findProblems(agents, LIMITS, now)
  const brief = await publish($, agents, problems, now)

  if (!brief.hasAgents) {
    return 'No subagents yet. The brief fills in when agents start.'
  }

  if (opened.isPlaced) {
    // The pane beside it holds the rest.
    return headOf(brief)
  }

  // No pane: the whole brief, in the answer.
  return briefText(briefOf(agents, problems, now))
}

async function showAgent($: EngineInterface, query: string): Promise<string> {
  await lookBriefly($)

  const now = nowMs()
  const agents = allAgents()
  const found = findAgent(query, named(agents))

  if (found.kind === 'none') {
    return `No agent matches ${quote(query)}. Agents: ${namesOf(agents)}.`
  }

  if (found.kind === 'many') {
    return `Several agents match ${quote(query)}: ${found.names.slice(0, 8).join(', ')}. Type more of the name.`
  }

  const agent = tracker.agents.get(found.id)

  if (agent === undefined) {
    return `No agent matches ${quote(query)}.`
  }

  return agentCard({
    agent,
    name: found.name,
    problems: findProblems(agents, LIMITS, now),
    finding: findingFor(agent, memo),
    latest: (await readLatest($, [agent]))[agent.id] ?? null,
    limits: LIMITS,
    now,
  })
}

async function askAgent($: EngineInterface, rest: string, isFromPerson: boolean): Promise<string> {
  // A message goes out in the person's name, so only what they typed themselves
  // is sent: never a command another mod, a schedule or another session ran.
  if (!isFromPerson) {
    return 'Nothing was sent: /swarm-brief ask only sends what you type yourself.'
  }

  await lookBriefly($)

  const agents = allAgents()
  const found = splitAsk(rest, named(agents))

  if (found.kind === 'none') {
    return `No agent has that name, so nothing was sent. Use /swarm-brief ask <agent name> <message>, with the name in quotes if it could be read two ways. Agents: ${namesOf(agents)}.`
  }

  if (found.kind === 'many') {
    return `Several agents match: ${found.names.slice(0, 8).join(', ')}. Type the one you mean, in quotes. Nothing was sent.`
  }

  const length = messageLength(found.rest)

  if (length === 0) {
    // No message, or no telling where the name ends and the message begins.
    return `Nothing was sent. Type the agent's whole name and then the message: /swarm-brief ask ${quote(found.name)} <message>.`
  }

  if (length > MESSAGE_MAX) {
    return `That message is ${length} characters long and the most is ${MESSAGE_MAX}. Nothing was sent.`
  }

  const agent = tracker.agents.get(found.id)
  const wasEnded = agent !== undefined && isEnded(agent)
  const result = await $.session.send({ to: { agentId: found.id }, text: askText(found.rest) })

  if (!result.isDelivered) {
    return `Could not send to ${quote(found.name)}: ${clean(result.reason, 100)}.`
  }

  isListDue = true

  return wasEnded
    ? `Sent to ${quote(found.name)}. It had already finished, so this wakes it up again.`
    : `Sent to ${quote(found.name)}. It reads the message at its next step.`
}

async function caughtUp($: EngineInterface): Promise<void> {
  if (demoBegan !== 0) {
    // Nothing of the person's own was on show, so nothing is marked as seen.
    endDemo()
    await tickDemo($)

    return
  }

  try {
    const now = await syncClock($)
    // Up to the look whose brief was on show, and one tick on, so that nothing
    // on show stays. What finished after that look was not there to be seen.
    const seen = (shownAt === 0 ? now : Math.min(now, shownAt)) + 1

    memo = { ...memo, since: seen, lookedAt: seen, caughtUpAt: seen }
    await saveMemo($)

    const agents = allAgents()

    await publish($, agents, findProblems(agents, LIMITS, now), now)
  } catch (error) {
    report($, 'the Caught up button', error)
  }
}

/**
 * The pane was closed, so the person has seen what was on it: the next time
 * it opens, by whatever way, it starts from there. A pane that was never drawn
 * showed them nothing, and the demo's agents were not theirs.
 */
async function noteClosed($: EngineInterface): Promise<void> {
  const wasSeen = (wasPlaced || isPaneDrawn) && demoBegan === 0 && shownAt > 0

  wasPlaced = false
  isPaneDrawn = false

  if (!wasSeen) {
    return
  }

  // Up to the brief that was on show: what finished after it was not seen.
  memo = { ...memo, clearedAt: Math.max(memo.clearedAt ?? 0, shownAt + 1) }
  await saveMemo($)
}

/** Opens a line of the pane that was cut short, or closes it again. */
async function toggleLine($: EngineInterface, key: string): Promise<void> {
  try {
    await update($, openAtom, open => toggled(open, key))
  } catch (error) {
    report($, 'opening a line', error)
  }
}

// ===========================================================================
// The hooks. Every one that hears an agent's work only watches: it hands on
// exactly what it was given and returns exactly what came back.
// ===========================================================================

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Each step stands alone: one that fails must not take the others with it.
    try {
      await $.command.register({
        name: 'swarm-brief',
        description: 'One short brief on every subagent: who needs you, what looks wrong, what finished',
        argumentHint: '[agent name] | ask <agent name> <message> | demo',
        // Runs at once while Claude is busy, instead of waiting for the turn to end.
        immediate: true,
      })
    } catch (error) {
      report($, 'registering /swarm-brief', error)
    }

    try {
      await loadMemo($)
    } catch (error) {
      report($, 'reading what it remembered', error)
    }

    try {
      arm($)
      // The first look is not awaited: the session's start must not wait on it.
      void look($, true)
    } catch (error) {
      report($, 'starting its timer', error)
    }

    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)

    try {
      await noteClosed($)
    } catch (error) {
      report($, 'noting that the pane was closed', error)
    }

    return closed
  })

  on('command.run', { command: 'swarm-brief' }, async ($, e) => {
    try {
      const command = parseCommand(e.args)
      const isFromPerson = FROM_THE_PERSON.has(e.origin.kind)
      const text =
        command.kind === 'open'
          ? await openBrief($, isFromPerson)
          : command.kind === 'demo'
            ? await playDemo($, isFromPerson)
            : command.kind === 'ask'
              ? await askAgent($, command.rest, isFromPerson)
              : await showAgent($, command.query)

      // For the person alone: where the engine allows, the model is not sent it.
      return { text, isTextDisplayOnly: true as const }
    } catch (error) {
      report($, '/swarm-brief', error)

      return { text: 'swarm-brief could not do that. Nothing was changed.', isTextDisplayOnly: true as const }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)

    try {
      const agentId = e.resume?.agentId ?? started.agentId

      if (started.deny === undefined && agentId !== undefined) {
        noteSpawn(
          tracker,
          {
            agentId,
            // Waking an agent sends it a message, which is not its task: the task it has stays.
            description: e.resume === undefined ? e.description : '',
            type: e.subagentType,
            // The start of the task is all that is ever shown or sent.
            prompt: e.resume === undefined ? e.prompt.slice(0, 2000) : '',
            name: e.name,
            parentId: e.parentAgentId,
            cwd: e.cwd,
            isWorkflow: e.workflow !== undefined,
            run: e.workflow?.runId,
            isResume: e.resume !== undefined,
          },
          LIMITS,
          nowMs(),
        )
        isListDue = true
      }
    } catch (error) {
      report($, 'noting a new agent', error)
    }

    return started
  })

  on('tool.call', { tool: WATCHED, agentId: IN_AN_AGENT }, async ($, e, next) => {
    const agentId = e.agentId

    // The main conversation and loops nobody announced pass straight through.
    if (agentId === undefined || !tracker.agents.has(agentId)) {
      return next(e)
    }

    const callId = e.tool_use_id

    try {
      noteCallStart(tracker, agentId, { id: callId, tool: String(e.tool), input: inputOf(e) }, nowMs())
    } catch (error) {
      report($, 'noting a tool call', error)
    }

    let hasFailed = true
    let answer: CallAnswer | undefined

    try {
      const ran = await next(e)

      hasFailed = ran.deny !== undefined || ran.isError === true
      answer = ran

      return ran
    } finally {
      try {
        noteCallEnd(tracker, agentId, callId, hasFailed, nowMs(), answer)
      } catch (error) {
        report($, "noting a tool call's end", error)
      }
    }
  })

  on('tool.check', { agentId: IN_AN_AGENT }, ($, e, next) => {
    // The verdict goes up exactly as it came: this only reads it on the way.
    const verdict = next(e)
    const agentId = e.agentId
    const callId = e.tool_use_id

    if (agentId === undefined || callId === undefined || !tracker.agents.has(agentId)) {
      return verdict
    }

    try {
      // Every call passes here, the web ones too: a sign the agent is at work.
      // For those this is also the only word of what it is doing.
      const input = !WATCHED.test(e.tool) && typeof e.input === 'object' && e.input !== null ? inputOf(e.input) : null

      noteAlive(tracker, agentId, nowMs(), input === null ? undefined : { id: callId, tool: e.tool, input })
    } catch (error) {
      report($, 'noting a call', error)
    }

    // An ask is only followed for the tools whose run and end are heard too.
    // One that nothing would ever close is worse than one that is not listed.
    if (WATCHED.test(e.tool)) {
      verdict.then(
        settled => {
          try {
            // An ask with nobody to put it to is a refusal, not a wait.
            if (settled.decision === 'ask' && e.approver !== undefined) {
              const input = typeof e.input === 'object' && e.input !== null ? inputOf(e.input) : {}

              noteAsk(tracker, agentId, { id: callId, tool: e.tool, input }, nowMs())
            }
          } catch (error) {
            report($, 'noting a permission ask', error)
          }
        },
        () => {
          // The check itself failed: the engine deals with that.
        },
      )
    }

    return verdict
  })

  // Auto mode's own check of a call, which can take far longer than the wait
  // that otherwise tells a person's turn. Its verdict goes up exactly as it came.
  on('tool.judge', { agentId: IN_AN_AGENT }, ($, e, next) => {
    const verdict = next(e)
    const note = (isChecking: boolean) => {
      try {
        if (e.agentId !== undefined) {
          noteAutoCheck(tracker, e.agentId, e.tool_use_id, isChecking, nowMs())
        }
      } catch (error) {
        report($, "noting auto mode's check", error)
      }
    }

    note(true)
    verdict.then(
      () => note(false),
      () => note(false),
    )

    return verdict
  })

  on('tool.run', { tool: WATCHED, agentId: IN_AN_AGENT }, ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        // Allowed and about to run: whatever it asked has been answered.
        noteCallAllowed(tracker, e.agentId, e.tool_use_id, nowMs())
      }
    } catch (error) {
      report($, 'noting an allowed call', error)
    }

    return next(e)
  })

  // The model's answer to an agent, piece by piece. Each piece goes on untouched:
  // it is only heard, so that an agent that thinks for long is not called stalled.
  on('turn.step', { agentId: IN_AN_AGENT }, async function* ($, e, next) {
    const stream = next(e)

    for await (const piece of stream) {
      if (e.agentId !== undefined) {
        noteAlive(tracker, e.agentId, nowMs())
      }

      yield piece
    }

    return stream.result
  })

  on('turn.complete', { agentId: IN_AN_AGENT }, ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        noteTurnEnd(tracker, e.agentId, { answer: e.answer, reason: e.reason }, nowMs())
        isListDue = true

        if (tracker.agents.get(e.agentId)?.isListed === false) {
          // Nothing but this event tells the end of a workflow's agent, so it
          // is stored at once: a reload before the next look would lose it.
          void savePast($)
        }
      }
    } catch (error) {
      report($, "noting an agent's end", error)
    }

    return next(e)
  })

  on('ui.render', { component: 'CommandOutput', props: { command: 'swarm-brief' } }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e)

    // The engine's own row reads the text as Markdown, which takes the
    // underscores out of `__init__.py` and the stars out of `src/*.ts`.
    return (
      <Box flexDirection="column" paddingLeft={2}>
        {e.props.text.split('\n').map(line => (
          <Text>{line}</Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) =>
    drawPane($.ui.resolve(e), await read($, briefAtom), () => caughtUp($), {
      surface: e.surface,
      columns: e.props.bodyColumns,
      open: await read($, openAtom),
      onToggle: key => toggleLine($, key),
      detail: detailOf,
      onGo: agentId => goOrAsk($, agentId),
    }),
  ).catch(($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text dimColor>The swarm brief could not be drawn. Run /swarm-brief to try again.</Text>
  })

  // Asked once for every mod with a row here: only this mod's own is drawn.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'swarm-brief' || e.props.hasSurvey) {
      return next(e)
    }

    const band = drawAlerts($.ui.resolve(e), await read($, alertsAtom), e.props.view.agentId, e.props.bodyColumns, {
      onGo: alert => goTo($, alert),
      onDismiss: alert => dismiss($, alert),
      onBack: () => backToMain($),
    })

    return band ?? next(e)
  }).catch(($, e, next) => next(e))
}
