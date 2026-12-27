// The pure half of the /swarm-brief command: reading what was typed, finding the
// agent a typed name means, and the words shown or sent in answer. No `$`, no clock.

import type { Agent, Limits, Problem, ProblemKind } from '../types'

import { isEnded, isStoppedOnPurpose, openAsks, outcome } from './agents'
import { ago, clean, clip, firstLine, problemWords } from './text'

// ---------------------------------------------------------------------------
// What was typed after /swarm-brief
// ---------------------------------------------------------------------------

export type BriefCommand =
  | { kind: 'open' }
  | { kind: 'demo' }
  | { kind: 'agent'; query: string }
  | { kind: 'ask'; rest: string }

/** Reads everything typed after `/swarm-brief`: nothing, `demo`, an agent's name, or `ask` and the rest. */
export function parseCommand(args: string): BriefCommand {
  const text = args.trim()

  if (text === '') {
    return { kind: 'open' }
  }

  // Only by itself: `demo-video` is an agent, and so is `"demo"` in quotes.
  if (text.toLowerCase() === 'demo') {
    return { kind: 'demo' }
  }

  // `ask` is the verb only as a whole word: `asker` and `ask-me` are agents.
  const [first = ''] = text.split(/\s+/)

  if (first.toLowerCase() === 'ask') {
    return { kind: 'ask', rest: text.slice(first.length).trim() }
  }

  return { kind: 'agent', query: text }
}

// ---------------------------------------------------------------------------
// Which agent a typed name means
// ---------------------------------------------------------------------------

/**
 * An agent as it is named on screen. `full` holds its name written out in
 * full, when the screen cuts it short: a typed name may be either.
 */
export type Named = { id: string; name: string; full?: readonly string[] }

export type Found =
  // rest: what follows the name (the message), '' when nothing does or when
  // it is unclear where the name ends
  | { kind: 'one'; id: string; name: string; rest: string }
  // several agents fit: their names, in the order given
  | { kind: 'many'; names: string[] }
  | { kind: 'none' }

/** One way a name on screen can fit what was typed. Both arrive normalized. */
type Fit = (name: string, typed: string) => boolean

const isSame: Fit = (name, typed) => name === typed
const startsWith: Fit = (name, typed) => name.startsWith(typed)
// Up to the end of one of its words: `api docs` for "api docs writer", not `api do`.
const startsWithWords: Fit = (name, typed) => name.startsWith(typed) && !/^[\p{L}\p{N}]/u.test(name.slice(typed.length))
const contains: Fit = (name, typed) => name.includes(typed)

/**
 * The agent a whole query names: by its full name, else by the start of its
 * name, else by a part of it. The first of the three that fits anyone decides.
 */
export function findAgent(query: string, agents: readonly Named[]): Found {
  const name = unquote(query.trim())
  const typed = normalize(name)

  if (typed === '') {
    return { kind: 'none' }
  }

  // `Scout` and `scout` may both be agents: the one typed letter for letter is meant.
  const sameCase = agentsFitting(spaced(name), agents, isSame, spaced)

  if (sameCase.length === 1) {
    return pick(sameCase, '')
  }

  for (const fit of [isSame, startsWith, contains]) {
    const fitting = agentsFitting(typed, agents, fit)

    if (fitting.length > 0) {
      return pick(fitting, '')
    }
  }

  return { kind: 'none' }
}

// A name cut short has to be at least this long to stand for an agent in `ask`.
const MIN_START = 3
// What a person may put right after a name they address: `scout, stop`. The
// lookbehind keeps a message of nothing but dots from being read over and over.
const AFTER_NAME = /(?<![,.:;!?\u2026])[,.:;!?\u2026]+$/

/**
 * Splits `<agent name> <message>` for a message that will really be sent, so
 * it never guesses. The leading words have to be an agent's full name, a name
 * in quotes, or the start of exactly one agent's name (three characters at
 * least). Whatever could mean two agents comes back as 'many', and nothing is
 * sent. The message comes back in the person's own spelling and spacing.
 */
export function splitAsk(rest: string, agents: readonly Named[]): Found {
  const text = rest.trim()

  if (text === '') {
    return { kind: 'none' }
  }

  const quoted = quotedName(text, agents)

  if (quoted !== null && quoted.agents.length > 0) {
    // In quotes: that full name and no other.
    return choose(quoted.agents, quoted.rest, agents)
  }

  const words = text.split(/\s+/)
  // The first typed words, as names are compared.
  const start = (count: number): string => normalize(words.slice(0, count).join(' '))
  // A name of three words cannot fit more than three typed ones, so a long
  // message is never read through word by word.
  const most = Math.min(words.length, mostWords(agents) + 1)
  const full: { agents: Named[]; count: number }[] = []
  // "scout, stop" is said to `scout`, also beside an agent called "Scout, then report".
  const addressed: Named[] = []

  for (let count = most; count >= 1; count -= 1) {
    const typed = start(count)
    const fitting = namedExactly(typed, agents)

    if (fitting.length > 0) {
      full.push({ agents: fitting, count })
    }

    if (AFTER_NAME.test(typed)) {
      addressed.push(...namedExactly(typed.replace(AFTER_NAME, ''), agents))
    }
  }

  const longest = full[0]
  const shortest = full[full.length - 1]

  if (longest !== undefined && shortest !== undefined) {
    const fitting = [...new Set(full.flatMap(one => one.agents))]
    // Full names of different agents that fit at different lengths ("api" and
    // "api docs") are two readings of one line. "scout #2" is one of the
    // agents that "scout" means, and there the longer reading is what was typed.
    const meant = fitting.every(agent => shortest.agents.includes(agent)) ? longest.agents : fitting
    // One word more may be the start of another agent's name ("api docs" for
    // "api docs writer", beside an agent called "api"): a second reading too.
    const next = longest.count < words.length ? agentsFitting(start(longest.count + 1), agents, startsWith) : []
    const others = [...next, ...addressed].filter(agent => !fitting.includes(agent))

    // Two readings name every agent they could mean, and nothing is sent.
    return choose([...others, ...meant], dropWords(text, longest.count), agents)
  }

  if (quoted !== null) {
    // In quotes it is a whole name or nothing, never the start of one.
    return { kind: 'none' }
  }

  // The start of a name, most words first. All of it may be one, with no
  // message yet: its last word is never sent as the message, and the caller
  // can say what is missing.
  for (let count = most; count >= 1; count -= 1) {
    const typed = start(count)
    const starting = typed.length >= MIN_START ? agentsFitting(typed, agents, startsWith) : []

    if (starting.length > 0) {
      // "upgrade no rush" to "Upgrade node version": where "upgrade" would do,
      // "no" may be short for "node" or open the message. A message without
      // its first word can say the opposite, so there it counts as missing.
      const isClear = start(count - 1).length < MIN_START || agentsFitting(typed, starting, startsWithWords).length > 0

      return choose([...addressed, ...starting], isClear ? dropWords(text, count) : '', agents)
    }
  }

  return { kind: 'none' }
}

/** How a name is spelled for comparing: `normalize`, or `spaced` to keep its letter case. */
type Key = (text: string) => string

/**
 * The agents a typed full name means. Agents that share a name are shown as
 * `scout`, `scout #2`, ...: there the bare name means all of them, so that an
 * old finished `scout` is never picked over the live `scout #2` by accident,
 * and `scout #1` means the first.
 */
function namedExactly(typed: string, agents: readonly Named[], key: Key = normalize): Named[] {
  const same = agentsFitting(typed, agents, isSame, key)
  const numbered = agentsFitting(typed, agents, isNumberedCopy, key)

  if (same.length > 0) {
    return [...new Set([...same, ...numbered])]
  }

  // `scout #1`: the one shown without a number, when numbered copies of it exist.
  const first = /^(.*) #1$/.exec(typed)?.[1]

  if (first !== undefined) {
    // An agent really called "scout #2" may be shown as `scout #2 #2`: it is no first of anything.
    const original = agentsFitting(first, agents, isSame, key).filter(agent => !isNumberedCopy(key(agent.name), first))
    const hasCopies = agentsFitting(first, agents, isNumberedCopy, key).length > 0

    return hasCopies ? original : []
  }

  return []
}

/**
 * The agents a name in quotes means. `Scout` and `scout` may both be agents:
 * in quotes, the one typed letter for letter is meant. Typed in another
 * letter case, the name means whoever has it in any.
 */
function quotedAgents(name: string, agents: readonly Named[]): Named[] {
  const sameCase = namedExactly(spaced(name), agents, spaced)

  return sameCase.length > 0 ? sameCase : namedExactly(normalize(name), agents)
}

// The number that tells agents of one name apart. It starts at 2: an agent
// shown as `scout #1` is really called that.
const NUMBER = / #(?!1$)\d+$/

/** True for `scout #2` given `scout`. */
function isNumberedCopy(name: string, base: string): boolean {
  return NUMBER.test(name) && name.replace(NUMBER, '') === base
}

/**
 * One agent is the answer. Several are named back, each by a name that means
 * it alone when typed in quotes: `scout` beside `scout #2` as `scout #1`,
 * unless an agent is really called that.
 */
function choose(fitting: readonly Named[], rest: string, agents: readonly Named[]): Found {
  // One agent may fit in two ways.
  const meant = [...new Set(fitting)]
  const [only] = meant

  if (only === undefined) {
    return { kind: 'none' }
  }

  if (meant.length === 1) {
    return { kind: 'one', id: only.id, name: only.name, rest }
  }

  const known = new Set(agents.flatMap(spellings))
  // The names that have numbered copies: `scout` where there is a `scout #2`.
  const shared = new Set([...known].filter(name => NUMBER.test(name)).map(name => name.replace(NUMBER, '')))

  return {
    kind: 'many',
    names: meant.map(({ name }) => (shared.has(name) && !known.has(`${name} #1`) ? `${name} #1` : name)),
  }
}

/** How names are compared: letter case and extra spaces do not count. */
function normalize(text: string): string {
  return spaced(text).toLowerCase()
}

/**
 * A name with its letter case kept, for telling `Scout` from `scout`. Extra
 * spaces still do not count, and three dots typed for the ellipsis that ends
 * a cut name on screen are that ellipsis.
 */
function spaced(text: string): string {
  return text.replace(/\.{3}/g, '\u2026').replace(/\s+/g, ' ').trim()
}

/** Every way an agent's name is spelled: as shown on screen, and in full. */
function spellings(agent: Named): readonly string[] {
  return agent.full === undefined ? [agent.name] : [agent.name, ...agent.full]
}

/** The agents with a spelling of their name that fits the typed words, which arrive as `key` leaves them. */
function agentsFitting(typed: string, agents: readonly Named[], fit: Fit, key: Key = normalize): Named[] {
  return agents.filter(agent => spellings(agent).some(name => fit(key(name), typed)))
}

/** One fitting agent is the answer. Several are named back, for the person to choose. */
function pick(fitting: readonly Named[], rest: string): Found {
  const [only] = fitting

  if (only !== undefined && fitting.length === 1) {
    return { kind: 'one', id: only.id, name: only.name, rest }
  }

  return { kind: 'many', names: fitting.map(agent => agent.name) }
}

/** The text without the one pair of quotes around it, when it has one. */
function unquote(text: string): string {
  const quote = text[0]
  const isQuoted = text.length >= 2 && (quote === '"' || quote === "'") && text.endsWith(quote)

  return isQuoted ? text.slice(1, -1) : text
}

// What follows a quote that closes a name. One with a letter after it belongs
// to the name or to the message: `"Fix "auth" bug"`, `it's`.
const CLOSED = /^(?:[\s,.:;!?\u2026]|$)/

/**
 * Who a name written in quotes at the start of the text means, and what
 * follows it. A name may hold quotes of its own, so the closing quote is the
 * last one that leaves exactly an agent's name inside. Nobody when none does.
 * Null when there is no name in quotes.
 */
function quotedName(text: string, agents: readonly Named[]): { agents: Named[]; rest: string } | null {
  const quote = text[0]

  if ((quote !== '"' && quote !== "'") || !text.includes(quote, 1)) {
    return null
  }

  // Nothing longer than the longest name (and a ` #1`) can be one, so a
  // message full of quotes is never searched to its end.
  const most = longestName(agents) + ' #1'.length
  let found: { agents: Named[]; rest: string } = { agents: [], rest: '' }

  for (let at = text.indexOf(quote, 1); at !== -1; at = text.indexOf(quote, at + 1)) {
    const name = text.slice(1, at)
    const rest = text.slice(at + 1)

    if (normalize(name).length > most) {
      break
    }

    const meant = CLOSED.test(rest) ? quotedAgents(name, agents) : []

    if (meant.length > 0) {
      found = { agents: meant, rest: rest.trim() }
    }
  }

  return found
}

/** The most words any agent's name has, in any of its spellings. */
function mostWords(agents: readonly Named[]): number {
  let most = 0

  for (const agent of agents) {
    for (const name of spellings(agent)) {
      most = Math.max(most, normalize(name).split(' ').length)
    }
  }

  return most
}

/** How long the longest name is, in any of its spellings. */
function longestName(agents: readonly Named[]): number {
  return agents.flatMap(spellings).reduce((most, name) => Math.max(most, normalize(name).length), 0)
}

/** The text after its first `count` words, in the person's own spacing. */
function dropWords(text: string, count: number): string {
  let rest = text

  for (let i = 0; i < count; i += 1) {
    rest = rest.replace(/^\s*\S+/, '')
  }

  return rest.trim()
}

// ---------------------------------------------------------------------------
// The card: one agent in three to five lines
// ---------------------------------------------------------------------------

// Room for the parts of a card, in characters. The short parts (a name, a
// type, an ask, a tool call) are cut so that the end of their line survives.
const SHORT = 80
const TASK = 160
const LONG = 200
const LINE = 300

const KIND_WORDS: Record<ProblemKind, string> = {
  failed: 'failed',
  stopped: 'stopped early',
  stalled: 'stalled',
  looping: 'looping',
  clashing: 'clashing',
}

/**
 * One agent in three to five lines: who it is and where it stands, its task,
 * its tool call, what it said, and what the checks found. Shows no agent id.
 */
export function agentCard(input: {
  agent: Agent
  name: string
  problems: readonly Problem[]
  finding: string | null
  latest: string | null
  limits: Limits
  now: number
}): string {
  const { agent, now } = input
  const lines = [
    `${whoText(input.name, agent.type)}: ${stateWords(agent, input.limits, now)}`,
    `Task: ${taskText(agent)}`,
    callLine(agent, now),
    outcome(agent) === undefined ? latestLine(agent, input.latest) : resultLine(agent, input.finding),
    checksLine(agent, input.problems),
  ].filter(line => line !== '')

  if (lines.length < 3) {
    lines.push('Nothing else seen from it yet.')
  }

  // The parts are clean already. One last pass makes sure of every whole line.
  return lines.map(line => clean(line, LINE)).join('\n')
}

/** `api-docs (general-purpose)`. */
function whoText(name: string, type: string): string {
  const shown = clean(name, SHORT) || 'unnamed agent'
  const kind = clean(type, SHORT)

  return kind === '' ? shown : `${shown} (${kind})`
}

/** Where the agent stands. An ask left waiting for the person comes before all else. */
function stateWords(agent: Agent, limits: Limits, now: number): string {
  const [ask] = openAsks(agent, limits, now)

  if (ask !== undefined) {
    const what = clean(ask.what, SHORT)

    return `needs you${what === '' ? '' : `, ${what}`} (${ago(now - ask.since)})`
  }

  // The time parts of an end, left out when the end was not timed.
  const end = agent.endedAt === undefined ? '' : ` ${ago(now - agent.endedAt)} ago`
  const work = agent.endedAt === undefined ? '' : `, after ${ago(agent.endedAt - agent.startedAt)}`

  switch (agent.state) {
    case 'running':
      return `working for ${ago(now - agent.startedAt)}`
    case 'waiting':
      return 'waiting on its own background work'
    case 'idle': {
      const since = agent.turnEndedAt === undefined ? '' : ` ${ago(now - agent.turnEndedAt)} ago`

      return `${outcome(agent) === 'failed' ? 'failed' : 'done'}${since}, at rest until it is sent more work`
    }
    case 'pending':
      return 'not started yet'
    case 'completed':
      return `done${end}${work}`
    case 'failed':
      return `failed${end}`
    case 'killed':
      return `stopped ${isStoppedOnPurpose(agent) ? 'on purpose' : 'early'}${end}`
  }
}

/** The task in a few words, then the start of the full task text when the spawn was heard. */
function taskText(agent: Agent): string {
  const title = clean(agent.description, TASK)
  const prompt = clean(agent.prompt, TASK)

  if (title === '' || prompt === '') {
    return title || prompt || 'not known'
  }

  return clip(`${title}: ${prompt}`, TASK)
}

/** The tool call in flight, else the last one that finished. '' when it has made none. */
function callLine(agent: Agent, now: number): string {
  // An agent that has ended runs nothing, whatever was left in its list.
  const running = isEnded(agent) ? undefined : agent.running[0]

  if (running !== undefined) {
    return `Now: running ${callText(running.summary, running.tool)} for ${ago(now - running.startedAt)}`
  }

  const last = agent.recent[agent.recent.length - 1]

  if (last === undefined) {
    return ''
  }

  const when = ago(now - (last.endedAt ?? last.startedAt))

  return `Last: ${callText(last.summary, last.tool)}, ${when} ago${last.failed === true ? ' (failed)' : ''}`
}

/** A call in its short readable form, else by the name of its tool. */
function callText(summary: string, tool: string): string {
  return clean(summary, SHORT) || clean(tool, SHORT) || 'a tool'
}

/** What a working agent last said: its latest message, else its progress summary. */
function latestLine(agent: Agent, latest: string | null): string {
  const text = clean(latest, LONG) || clean(agent.label, LONG)

  return text === '' ? '' : `Latest: ${text}`
}

/** What an ended agent found: the written part's few words, then the first line of its own answer. */
function resultLine(agent: Agent, finding: string | null): string {
  const short = clean(finding, LONG)
  const own = firstLine(agent.answer, LONG)

  if (short === '' || own === '') {
    return short + own === '' ? '' : `Result: ${short}${own}`
  }

  return clip(`Result: ${short}${/[.!?\u2026]$/.test(short) ? '' : '.'} ${own}`, LINE)
}

/** What the checks say about this agent. A problem names its agents by id, and the ids stay out. */
function checksLine(agent: Agent, problems: readonly Problem[]): string {
  const found = problems
    .filter(problem => problem.agentIds.includes(agent.id))
    .map(problem => {
      const evidence = clean(problem.evidence, LONG)

      return problemWords(KIND_WORDS[problem.kind], evidence)
    })

  return found.length === 0 ? '' : `Checks: ${clip(found.join('; '), LONG)}`
}

// ---------------------------------------------------------------------------
// The message sent to an agent, and the names offered back
// ---------------------------------------------------------------------------

const SENT_AS = 'Message from the user (sent with /swarm-brief ask): '
/** The longest message `/swarm-brief ask` should send, in characters as `messageLength` counts them. */
export const MESSAGE_MAX = 2000
// Control characters, which a message has no use for. Tab and newline stay.
const UNPRINTABLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/** The person's words as they are sent: as typed, without unprintable characters. */
function sendable(message: string): string {
  // A lone carriage return is a line break too: dropped, it would glue two words together.
  return message.replace(/\r\n?/g, '\n').replace(UNPRINTABLE, '').trim()
}

/** How long a message is when sent, in characters (code points, as `clip` counts them). */
export function messageLength(message: string): number {
  return Array.from(sendable(message)).length
}

/**
 * What the agent is sent: the person's words as typed, marked as theirs. It
 * is never cut short here: half a message can say the opposite of a whole
 * one, so one longer than MESSAGE_MAX is for the caller to refuse.
 */
export function askText(message: string): string {
  return `${SENT_AS}${sendable(message)}`
}

/** The agents by name, for a reply: `api-docs, api-tests and 3 more`. */
export function listNames(agents: readonly Named[], max: number): string {
  if (agents.length === 0) {
    return 'no agents yet'
  }

  const shown = agents.slice(0, Math.max(1, max)).map(agent => clean(agent.name, SHORT))
  const more = agents.length - shown.length

  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}
