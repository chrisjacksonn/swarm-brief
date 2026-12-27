// Turns the tracker's records into the words the pane shows. Pure: no `$`, no clock.

import type { Agent, Brief, Limits, Line, Memo, Problem, ProblemKind } from '../types'

import { agentNames, finishedAt, openAsks, outcome } from './agents'
import { ago, allLines, clean, clip, firstLine, kilo, plural } from './text'
import { fingerprint } from './written'

export type BriefInput = {
  /** Every agent the tracker holds, of any swarm. */
  agents: readonly Agent[]
  /** The current swarm's number: the counts cover it alone. */
  swarm: number
  /** From the problem checks, already in the order to show. */
  problems: readonly Problem[]
  memo: Memo
  limits: Limits
  now: number
  /**
   * False when something meaningful changed after the written part was made,
   * so the read says how old it is. Left out, it counts as current.
   */
  isWrittenCurrent?: boolean
}

// The most lines each section holds. The pane scrolls, so this only keeps a
// huge swarm's brief from growing without end; past it the header counts on.
const MOST_LINES = 40

// A backstop: an ask or a piece of evidence should arrive far shorter than this.
const MAX_DETAIL = 200
// The most an opened line says: all that is kept of an answer.
const MAX_FULL = 4000
// The room the names at the start of a line may take, so that what follows them still shows.
const NAMES_ROOM = 50
// What the model writes for an agent whose data did not say what it found.
const UNCLEAR = /^unclear[.!]?$/i
// The two ways its read opens.
const SAYS_ON = /^on track\b/i
const SAYS_OFF = /^off track\b/i

// What each kind of problem is called on screen.
export const KIND_WORDS: Record<ProblemKind, string> = {
  failed: 'failed',
  stopped: 'stopped early',
  stalled: 'stalled',
  looping: 'looping',
  clashing: 'clashing',
}

/** What each agent is called: `name` where room is short, and all of it where it had to be cut. */
type Names = ReadonlyMap<string, { name: string; full: string[] }>

/** The whole brief in words, from what the tracker and the memo hold at `now`. */
export function buildBrief(input: BriefInput): Brief {
  const { agents, memo, limits, now } = input
  // Named over every agent, not one swarm, so a name never changes.
  const names = agentNames(agents)
  const current = agents.filter(agent => agent.swarm === input.swarm)
  const needs = cap(needLines(agents, names, limits, now), MOST_LINES)
  const wrong = cap(problemLines(input.problems, agents, names, memo.since), MOST_LINES)
  const since = sinceLines(agents, names, memo, MOST_LINES)
  const working = cap(workingLines(current, input.problems, names, limits, now), MOST_LINES)
  const counts = countsLine(current, limits, now)
  // The read speaks of the swarm as it was counted then: new agents alone make it old.
  const isCurrent = input.isWrittenCurrent !== false && memo.written?.counts === counts

  return {
    hasAgents: agents.length > 0,
    counts,
    needs: needs.shown,
    moreNeeds: needs.more,
    problems: wrong.shown,
    moreProblems: wrong.more,
    // Only while there is something under it: a title nobody sees should not change with the clock.
    sinceTitle: since.shown.length > 0 ? `Since you last looked (${ago(now - memo.since)} ago)` : '',
    since: since.shown,
    moreSince: since.more,
    working: working.shown,
    moreWorking: working.more,
    read: readLine(memo, isCurrent, troubleWords(needs, wrong), now),
    stale: staleNote(memo, now),
    footer: footerLine(memo),
  }
}

/** The same brief as plain text, for a place with no pane. */
export function briefText(brief: Brief): string {
  if (!brief.hasAgents) {
    return 'No subagents yet.'
  }

  const lines = [
    brief.counts,
    ...sectionText('Needs you', brief.needs, brief.moreNeeds),
    ...sectionText('Looks wrong', brief.problems, brief.moreProblems),
    ...sectionText('Working on', brief.working, brief.moreWorking),
    ...sectionText(brief.sinceTitle, brief.since, brief.moreSince),
  ]

  for (const closing of [brief.read, brief.stale, brief.footer]) {
    if (closing !== null) {
      lines.push(closing)
    }
  }

  return lines.join('\n')
}

/** One section as text: its header, saying how many more there are, then its lines. Nothing when it is empty. */
function sectionText(title: string, lines: readonly Line[], more: number): string[] {
  if (lines.length === 0) {
    return []
  }

  return [`${headed(title, more)}:`, ...lines.map(line => `  ${line.who}: ${line.text}`)]
}

/** A section's header: `Looks wrong`, or `Looks wrong +2 more` when not all of it is shown. */
export function headed(title: string, more: number): string {
  return more > 0 ? `${title} +${more} more` : title
}

/** The lines of a section that are shown, and how many more there are. */
type Capped = { shown: Line[]; more: number }

/** The first `max` lines, and how many more there are. */
function cap(lines: readonly Line[], max: number): Capped {
  return { shown: lines.slice(0, max), more: Math.max(0, lines.length - max) }
}

/** What an agent is called on screen: never its id. */
function nameOf(names: Names, id: string): string {
  return names.get(id)?.name ?? 'unnamed agent'
}

/** The names at the start of a line, and all of them in full where that says more. */
function called(names: Names, ids: readonly string[], atLeast: number): Pick<Line, 'who' | 'fullWho'> {
  const who = joinNames(ids.map(id => nameOf(names, id)), atLeast)
  const fullWho = ids.map(id => names.get(id)?.full[0] ?? nameOf(names, id)).join(' + ')

  return ids.length === 0 || fullWho === who ? { who } : { who, fullWho }
}

/** True when the agent finished at `since` or later: its run, or for one that rests, its latest turn. */
function finishedSince(agent: Agent, since: number): boolean {
  const at = finishedAt(agent)

  return at !== undefined && at >= since
}

/**
 * Several names at the start of a line: `a + b`, and past the room they may
 * take, `a + b + 3 more`, so that a long list never pushes the text off the
 * row. The first `atLeast` of them are always spelled out.
 */
function joinNames(names: readonly string[], atLeast: number): string {
  let joined = names[0] ?? 'unnamed agent'
  let taken = 1

  for (const name of names.slice(1)) {
    if (taken >= atLeast && joined.length + name.length + 3 > NAMES_ROOM) {
      break
    }

    joined = `${joined} + ${name}`
    taken += 1
  }

  return taken >= names.length ? joined : `${joined} + ${names.length - taken} more`
}

/** `24 agents: 15 done, 7 working, 2 need you`, for the agents of one swarm. */
function countsLine(agents: readonly Agent[], limits: Limits, now: number): string {
  if (agents.length === 0) {
    // Every agent of this swarm is gone from the list (a cleared conversation, say).
    return 'No agents running'
  }

  // One that waits on the person needs them, whatever else can be said of it.
  const isAsking = (agent: Agent) => openAsks(agent, limits, now).length > 0
  const needYou = agents.filter(isAsking).length
  const cameOut = (how: ReturnType<typeof outcome>) =>
    agents.filter(agent => outcome(agent) === how && !isAsking(agent)).length
  const done = cameOut('done')
  const failed = cameOut('failed')
  const stopped = cameOut('stopped')
  const working = cameOut(undefined)
  const parts = [
    `${done} done`,
    `${working} working`,
    `${needYou} ${needYou === 1 ? 'needs' : 'need'} you`,
  ]

  if (failed > 0) {
    parts.push(`${failed} failed`)
  }

  if (stopped > 0) {
    parts.push(`${stopped} stopped`)
  }

  return `${plural(agents.length, 'agent', 'agents')}: ${parts.join(', ')}`
}

/** A line, with what it says when opened if that is more. */
function line(who: Pick<Line, 'who' | 'fullWho'>, text: string, full: string): Line {
  return full.length > text.length ? { ...who, text, full } : { ...who, text }
}

/** One line per open ask of any active agent, the longest wait first. */
function needLines(agents: readonly Agent[], names: Names, limits: Limits, now: number): Line[] {
  const waiting = agents.flatMap(agent =>
    openAsks(agent, limits, now).map(ask => ({ who: called(names, [agent.id], 1), ask })),
  )

  return waiting
    .sort((a, b) => a.ask.since - b.ask.since)
    .map(({ who, ask }) => {
      const age = ago(now - ask.since)

      return line(
        who,
        `${clean(ask.what, MAX_DETAIL)} (${age})`,
        `${clean(ask.full ?? ask.what, MAX_FULL)} (${age})`,
      )
    })
}

/** One line per problem worth showing, in the order the checks gave them. */
function problemLines(
  problems: readonly Problem[],
  agents: readonly Agent[],
  names: Names,
  since: number,
): Line[] {
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const lines: Line[] = []
  // The same agents clashing on several files is one line, which says how many more.
  const clashes = new Map<string, { line: Line; text: string; files: number }>()

  for (const problem of problems) {
    if (!isShown(problem, byId, since)) {
      continue
    }

    // By name, so the same pair always reads the same way round. Two names are
    // always there: a clash that names one agent does not say who it is with.
    const byName = [...problem.agentIds].sort((a, b) => (nameOf(names, a) < nameOf(names, b) ? -1 : 1))
    const who = called(names, byName, 2)
    const text = `${KIND_WORDS[problem.kind]}, ${clean(problem.evidence, MAX_DETAIL)}`
    // Told apart by who is in it and not by the words shown, which may be cut short.
    const party = [...problem.agentIds].sort().join('+')
    const seen = problem.kind === 'clashing' ? clashes.get(party) : undefined

    if (seen !== undefined) {
      seen.files += 1
      seen.line.text = `${seen.text} and ${plural(seen.files - 1, 'more file', 'more files')}`
      continue
    }

    const line = { ...who, text }

    if (problem.kind === 'clashing') {
      clashes.set(party, { line, text, files: 1 })
    }

    lines.push(line)
  }

  return lines
}

/** A problem shows when every agent it names is known and, for an ending, while it is news. */
function isShown(problem: Problem, byId: ReadonlyMap<string, Agent>, since: number): boolean {
  const involved = problem.agentIds.map(id => byId.get(id))

  if (involved.length === 0 || involved.includes(undefined)) {
    return false
  }

  if (problem.kind !== 'failed' && problem.kind !== 'stopped') {
    return true
  }

  // An agent that failed or was stopped is news only until the person has looked.
  return involved.some(agent => agent !== undefined && finishedSince(agent, since))
}

/** One line of the "since" section before its words are made: who it is about, and when they finished. */
type Entry = { ids: string[]; at: number; finding?: string }

/**
 * What finished since the person last looked, the newest first. A finding of
 * the model speaks for every agent it names; an agent no finding covers gets a
 * line of its own, from the start of its answer.
 */
function sinceLines(
  agents: readonly Agent[],
  names: Names,
  memo: Memo,
  max: number,
): Capped {
  const finished = new Map<string, Agent>()

  for (const agent of agents) {
    // A failed or stopped agent is listed under "Looks wrong" instead.
    if (outcome(agent) === 'done' && finishedSince(agent, memo.since)) {
      finished.set(agent.id, agent)
    }
  }

  const uncovered = new Set(finished.keys())
  const entries: Entry[] = []

  for (const finding of memo.written?.findings ?? []) {
    const text = clean(finding.text, 140)

    // A finding that says nothing covers nobody: its agents keep their own lines.
    if (text === '') {
      continue
    }

    const ids: string[] = []

    for (const id of finding.agentIds) {
      const agent = finished.get(id)

      // An agent gets one line: the first finding about it wins.
      if (agent !== undefined && uncovered.has(id) && speaksFor(text, agent, memo)) {
        uncovered.delete(id)
        ids.push(id)
      }
    }

    if (ids.length > 0) {
      entries.push({ ids, at: Math.max(...ids.map(id => whenFinished(finished.get(id)))), finding: text })
    }
  }

  for (const id of uncovered) {
    entries.push({ ids: [id], at: whenFinished(finished.get(id)) })
  }

  // `sort` is stable: among lines of the same moment the findings stay first.
  entries.sort((a, b) => b.at - a.at)

  // Only a line that will be drawn is made: an answer is long, and there may be hundreds.
  const shown = entries.slice(0, max).map(entry => {
    const answer = finished.get(entry.ids[0] ?? '')?.answer
    const said = entry.finding ?? firstLine(answer, 100)
    const answers = entry.ids.map(id => finished.get(id)?.answer)
    // Opened, a finding stands on top and what the agents said comes under it.
    const under =
      entry.ids.length === 1
        ? allLines(answer, MAX_FULL)
        : entry.ids.map((id, i) => `- ${nameOf(names, id)}: ${firstLine(answers[i], 300) || 'finished'}`).join('\n')
    const full =
      entry.finding === undefined || under.length <= entry.finding.length
        ? under
        : clip(`${entry.finding}\n${under}`, MAX_FULL)

    return line(called(names, entry.ids, 1), said === '' ? 'finished' : said, full)
  })

  return { shown, more: entries.length - shown.length }
}

/** The model's finding about one agent, when it has one that still speaks for it. */
export function findingFor(agent: Agent, memo: Memo): string | null {
  for (const finding of memo.written?.findings ?? []) {
    const text = clean(finding.text, 140)

    if (text !== '' && finding.agentIds.includes(agent.id)) {
      // The first finding about an agent is the one the brief shows.
      return speaksFor(text, agent, memo) ? text : null
    }
  }

  return null
}

function whenFinished(agent: Agent | undefined): number {
  return (agent === undefined ? undefined : finishedAt(agent)) ?? 0
}

/**
 * Whether a finding of the model still speaks for an agent. Not when the
 * agent has answered again since the model was told of it (a follow-up, say):
 * then the finding is about an earlier answer. And not when the model wrote
 * "unclear" for an agent that did answer: its own words say more.
 */
function speaksFor(text: string, agent: Agent, memo: Memo): boolean {
  if (memo.told[agent.id] !== fingerprint(agent, '')) {
    return false
  }

  return !(UNCLEAR.test(text) && firstLine(agent.answer, 100) !== '')
}

/**
 * What each agent at work is doing, in the order they started. One that needs
 * the person or looks wrong has its line further up already.
 */
function workingLines(
  agents: readonly Agent[],
  problems: readonly Problem[],
  names: Names,
  limits: Limits,
  now: number,
): Line[] {
  const flagged = new Set(problems.flatMap(problem => problem.agentIds))

  return agents
    .filter(agent => outcome(agent) === undefined && !flagged.has(agent.id) && openAsks(agent, limits, now).length === 0)
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map(agent => line(called(names, [agent.id], 1), doingWords(agent, now, 110), doingWords(agent, now, MAX_FULL)))
}

/** `searching "aurora failover time"`, with its age once that is worth saying. */
function doingWords(agent: Agent, now: number, room: number): string {
  if (agent.state === 'waiting') {
    return 'waiting on its own background work'
  }

  const call = agent.running[agent.running.length - 1]
  const what = clean(call?.about ?? call?.summary ?? agent.doing?.what, room)
  const at = call?.startedAt ?? agent.doing?.at

  if (what === '' || at === undefined) {
    // Nothing seen of it yet, or not since a reload: then its task says the most.
    return clean(agent.label, room) || firstLine(agent.prompt, room) || clean(agent.description, room) || 'just started'
  }

  if (now - at < 60_000) {
    return what
  }

  return call === undefined ? `${what} (${ago(now - at)} ago)` : `${what} (for ${ago(now - at)})`
}

/** What is wrong right now, in a few words, or '' when nothing is. */
function troubleWords(needs: Capped, wrong: Capped): string {
  const asks = needs.shown.length + needs.more
  const problems = wrong.shown.length + wrong.more
  const parts: string[] = []

  if (asks > 0) {
    parts.push(plural(asks, 'thing needs you', 'things need you'))
  }

  if (problems > 0) {
    parts.push(plural(problems, 'thing looks wrong', 'things look wrong'))
  }

  return parts.join(' and ')
}

/**
 * The one-line read, or null when the model wrote none. The model words it,
 * but it is called once a minute at most, and the checks look every few
 * seconds. So where its read says the opposite of what they see now, a plain
 * line of their own stands in until the next one is written.
 */
function readLine(memo: Memo, isCurrent: boolean, trouble: string, now: number): string | null {
  const read = clean(memo.written?.read, 160)

  if (read === '' || memo.written === null) {
    return null
  }

  if (trouble !== '' && SAYS_ON.test(read)) {
    return `Off track: ${trouble}.`
  }

  if (trouble === '' && !isCurrent && SAYS_OFF.test(read)) {
    return 'On track: nothing needs you or looks wrong.'
  }

  // The swarm has moved on since: the read is shown with its age until the next one.
  return isCurrent ? read : `${read} (written ${ago(now - memo.written.at)} ago)`
}

/** Set when the last model call failed: how old the written part is, and why. */
function staleNote(memo: Memo, now: number): string | null {
  if (memo.writeError === null) {
    return null
  }

  const why = clean(memo.writeError.why, 60)
  const failure = why === '' ? 'last call failed' : `last call failed: ${why}`

  if (memo.written === null) {
    return `No written part yet (${failure})`
  }

  return `Written part is ${ago(now - memo.written.at)} old (${failure})`
}

/** The brief's own running token use, or null before its first model call. */
function footerLine(memo: Memo): string | null {
  const { calls, input, output } = memo.tokens

  if (calls === 0) {
    return null
  }

  return `brief: ${plural(calls, 'call', 'calls')}, ${kilo(input)} in / ${kilo(output)} out tokens`
}
