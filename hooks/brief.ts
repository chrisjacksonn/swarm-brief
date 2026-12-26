// Turns the tracker's records into the words the pane shows. Pure: no `$`, no clock.

import type { Agent, AgentState, Brief, Limits, Line, Memo, Problem, ProblemKind } from '../types'

import { nameAgents, openAsks } from './agents'
import { ago, clean, firstLine, kilo, plural } from './text'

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

// The most lines each section shows. With the counts, three headers, the read
// and the last row, a brief with every section full comes to 15 rows.
const MAX_NEEDS = 3
const MAX_PROBLEMS = 3
const MAX_SINCE = 3

// A backstop: an ask or a piece of evidence should arrive far shorter than this.
const MAX_DETAIL = 200

// What each kind of problem is called on screen.
export const KIND_WORDS: Record<ProblemKind, string> = {
  failed: 'failed',
  stopped: 'stopped early',
  stalled: 'stalled',
  looping: 'looping',
  clashing: 'clashing',
}

type Names = ReadonlyMap<string, string>

/** The whole brief in words, from what the tracker and the memo hold at `now`. */
export function buildBrief(input: BriefInput): Brief {
  const { agents, memo, limits, now } = input
  // Named over every agent, not one swarm, so a name never changes.
  const names = nameAgents(agents)
  const current = agents.filter(agent => agent.swarm === input.swarm)
  const needs = cap(needLines(agents, names, limits, now), MAX_NEEDS)
  const wrong = cap(problemLines(input.problems, agents, names, memo.since), MAX_PROBLEMS)
  const since = sinceLines(agents, names, memo)

  return {
    hasAgents: agents.length > 0,
    counts: countsLine(current, limits, now),
    needs: needs.shown,
    moreNeeds: needs.more,
    problems: wrong.shown,
    moreProblems: wrong.more,
    // Only while there is something under it: a title nobody sees should not change with the clock.
    sinceTitle: since.shown.length > 0 ? `Since you last looked (${ago(now - memo.since)} ago)` : '',
    since: since.shown,
    moreSince: since.more,
    read: readLine(memo, input.isWrittenCurrent !== false, now),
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

/** The first `max` lines, and how many more there are. */
function cap(lines: readonly Line[], max: number): { shown: Line[]; more: number } {
  return { shown: lines.slice(0, max), more: Math.max(0, lines.length - max) }
}

/** What an agent is called on screen: never its id. */
function nameOf(names: Names, id: string): string {
  return names.get(id) ?? 'unnamed agent'
}

/** True when the agent ended at `since` or later. */
function endedSince(agent: Agent, since: number): boolean {
  return agent.endedAt !== undefined && agent.endedAt >= since
}

/** `24 agents: 15 done, 7 working, 2 need you`, for the agents of one swarm. */
function countsLine(agents: readonly Agent[], limits: Limits, now: number): string {
  const inState = (state: AgentState) => agents.filter(agent => agent.state === state).length
  const done = inState('completed')
  const failed = inState('failed')
  const stopped = inState('killed')
  // An ended agent has no open asks, so this counts active agents alone.
  const needYou = agents.filter(agent => openAsks(agent, limits, now).length > 0).length
  const working = agents.length - done - failed - stopped - needYou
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

/** One line per open ask of any active agent, the longest wait first. */
function needLines(agents: readonly Agent[], names: Names, limits: Limits, now: number): Line[] {
  const waiting = agents.flatMap(agent =>
    openAsks(agent, limits, now).map(ask => ({ who: nameOf(names, agent.id), ask })),
  )

  return waiting
    .sort((a, b) => a.ask.since - b.ask.since)
    .map(({ who, ask }) => ({
      who,
      text: `${clean(ask.what, MAX_DETAIL)} (${ago(now - ask.since)})`,
    }))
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

    // By name, so the same pair always reads the same way round.
    const who = problem.agentIds.map(id => nameOf(names, id)).sort().join(' + ')
    const text = `${KIND_WORDS[problem.kind]}, ${clean(problem.evidence, MAX_DETAIL)}`
    const seen = problem.kind === 'clashing' ? clashes.get(who) : undefined

    if (seen !== undefined) {
      seen.files += 1
      seen.line.text = `${seen.text} and ${plural(seen.files - 1, 'more file', 'more files')}`
      continue
    }

    const line = { who, text }

    if (problem.kind === 'clashing') {
      clashes.set(who, { line, text, files: 1 })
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
  return involved.some(agent => agent !== undefined && endedSince(agent, since))
}

/**
 * What finished since the person last looked: first the model's findings,
 * which may speak for several agents at once, then each agent no finding covers.
 */
function sinceLines(
  agents: readonly Agent[],
  names: Names,
  memo: Memo,
): { shown: Line[]; more: number } {
  const finished = agents
    .filter(agent => agent.state === 'completed' && endedSince(agent, memo.since))
    .sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
  const uncovered = new Set(finished.map(agent => agent.id))
  const shown: Line[] = []
  let total = 0

  for (const finding of memo.written?.findings ?? []) {
    const text = clean(finding.text, 140)

    // A finding that says nothing covers nobody: its agents keep their own lines.
    if (text === '') {
      continue
    }

    const who: string[] = []

    for (const id of finding.agentIds) {
      // An agent gets one line: the first finding about it wins.
      if (uncovered.has(id)) {
        uncovered.delete(id)
        who.push(nameOf(names, id))
      }
    }

    if (who.length > 0) {
      total += 1

      if (shown.length < MAX_SINCE) {
        shown.push({ who: who.join(' + '), text })
      }
    }
  }

  for (const agent of finished) {
    if (!uncovered.has(agent.id)) {
      continue
    }

    total += 1

    // Only a line that will be drawn is made: an answer is long, and there may be hundreds.
    if (shown.length < MAX_SINCE) {
      const said = firstLine(agent.answer, 100)

      shown.push({ who: nameOf(names, agent.id), text: said === '' ? 'finished' : said })
    }
  }

  return { shown, more: total - shown.length }
}

/** The model's one-line read, or null when it wrote none. */
function readLine(memo: Memo, isCurrent: boolean, now: number): string | null {
  const read = clean(memo.written?.read, 160)

  if (read === '' || memo.written === null) {
    return null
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
