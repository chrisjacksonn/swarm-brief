// The problem checks: plain rules over the tracker's records, with no model. Pure.
//
// Every check gives its proof in words that read on after the agent's name, the
// kind and a comma: `api-docs: stalled, quiet for 7m with no tool running`.
// So the evidence itself never names an agent.

import type { Agent, Call, Limits, Problem, ProblemKind } from '../types'

import { isActive, outcome } from './agents'
import { ago, firstLine, hash, plural, shortPath } from './text'

// The order problems are listed in: what is going wrong right now comes
// before what is already over, since only so many lines fit in the pane.
const KIND_ORDER: readonly ProblemKind[] = ['clashing', 'looping', 'stalled', 'failed', 'stopped']

// ---------------------------------------------------------------------------
// Stalled
// ---------------------------------------------------------------------------

/**
 * Stalled: a running agent that has done nothing for `stallMinutes`. Never
 * while a tool call is in flight, however long it takes: a 12 minute test run
 * is not a stall. Never while an ask is open either: then it is waiting on
 * the person, which the pane shows under "Needs you".
 */
export function stalled(agent: Agent, limits: Limits, now: number): Problem | null {
  // A limit of 0 turns the check off.
  if (limits.stallMinutes <= 0) {
    return null
  }

  if (agent.state !== 'running' || agent.running.length > 0 || agent.asks.length > 0) {
    return null
  }

  // Its loop runs where the mod hears nothing (a pane of its own): silence
  // from there says nothing.
  if (agent.isUnseen === true) {
    return null
  }

  // Met in the middle of its run, and nothing seen of it since: it may be deep
  // in a call that started before the mod was watching, so there is no ground
  // for calling it stalled. An agent heard from its spawn has no `metAt`.
  if (agent.metAt !== undefined && agent.lastActivityAt <= agent.metAt) {
    return null
  }

  const quiet = now - agent.lastActivityAt

  if (quiet >= limits.stallMinutes * 60_000) {
    // An unlisted agent is known from its events alone, so it may have ended unseen.
    const note = agent.isWorkflow ? ' (a workflow agent: its end may go unreported)' : ''

    return {
      // When the silence began is part of the key: a stall that ends and
      // another one later are two problems, each announced once.
      key: `stalled:${agent.id}:${agent.lastActivityAt}`,
      kind: 'stalled',
      agentIds: [agent.id],
      evidence: `quiet for ${ago(quiet)} with no tool running${note}`,
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Looping
// ---------------------------------------------------------------------------

/**
 * Looping: the same call failing `loopFailStreak` times in a row, or the same
 * call made `loopSameCalls` times with no successful edit in between. When
 * both are true the failures are reported: they say more about what is wrong.
 */
export function looping(agent: Agent, limits: Limits): Problem | null {
  if (!isActive(agent)) {
    return null
  }

  // Finished calls, then the ones in flight, by when they started. `sort` is
  // stable, so calls that started at the same moment stay in that order.
  const calls = [...agent.recent, ...agent.running].sort((a, b) => a.startedAt - b.startedAt)

  // A limit of 0 turns its rule off.
  const failing =
    limits.loopFailStreak > 0 ? mostRepeated(calls, failStreaks(calls), limits.loopFailStreak) : null

  if (failing !== null) {
    const times = plural(failing.times, 'time', 'times')

    return loop(agent, failing.call, `${quoted(failing.call)} failed ${times} in a row`)
  }

  const same = limits.loopSameCalls > 0 ? mostRepeated(calls, sameCalls(calls), limits.loopSameCalls) : null

  if (same !== null) {
    const times = plural(same.times, 'time', 'times')

    return loop(agent, same.call, `made the same call ${times}: ${quoted(same.call)}`)
  }

  return null
}

/** For each sig: how many of its finished calls failed in a row, up to its latest one. */
function failStreaks(calls: readonly Call[]): Map<string, number> {
  const streaks = new Map<string, number>()

  for (const call of calls) {
    // A call still running has not failed, and it does not end a streak either.
    if (call.endedAt === undefined) {
      continue
    }

    // Other calls in between change nothing: only this same call working ends its streak.
    streaks.set(call.sig, call.failed === true ? (streaks.get(call.sig) ?? 0) + 1 : 0)
  }

  return streaks
}

/** For each sig: how many times it was called since the last successful edit that was another call. */
function sameCalls(calls: readonly Call[]): Map<string, number> {
  const counts = new Map<string, number>()

  for (const call of calls) {
    const count = (counts.get(call.sig) ?? 0) + 1

    // A successful edit means work happened in between: test, edit, test is
    // normal work and not a loop. So every other call starts again from zero.
    if (isSuccessfulEdit(call)) {
      counts.clear()
    }

    counts.set(call.sig, count)
  }

  return counts
}

function isSuccessfulEdit(call: Call): boolean {
  return call.edits !== undefined && call.endedAt !== undefined && call.failed !== true
}

/** A call an agent keeps making, and how many times. */
type Repeat = { call: Call; times: number }

/**
 * The call that repeats the most, once it reaches `floor`: the latest call of
 * the sig with the highest number in `perSig`. A tie goes to the sig that was
 * called last.
 */
function mostRepeated(calls: readonly Call[], perSig: ReadonlyMap<string, number>, floor: number): Repeat | null {
  let most: Repeat | null = null

  for (const call of calls) {
    const times = perSig.get(call.sig) ?? 0

    // `>=` and not `>`: a later call takes over from an earlier one with the same number.
    if (times >= floor && (most === null || times >= most.times)) {
      most = { call, times }
    }
  }

  return most
}

/** A call as evidence shows it: its summary inside backticks. */
function quoted(call: Call): string {
  return `\`${call.summary}\``
}

// The key holds the call and not the count, so a loop that goes on is still the
// one problem. Woken for new work, an agent that falls into it again has a new one.
function loop(agent: Agent, call: Call, evidence: string): Problem {
  return {
    key: `looping:${agent.id}:${agent.turn ?? 0}:${hash(call.sig)}`,
    kind: 'looping',
    agentIds: [agent.id],
    evidence,
  }
}

// ---------------------------------------------------------------------------
// Clashing
// ---------------------------------------------------------------------------

/**
 * Clashing: two or more agents at work edited the same file, or are editing it
 * now. One that rests has handed it over. Paths are absolute, so the same file
 * in two worktrees is two different paths and never matches: that takes no
 * rule of its own. One problem per file, ordered by path.
 */
export function clashing(agents: readonly Agent[]): Problem[] {
  // Each held path, with the agents that hold it.
  const heldBy = new Map<string, Agent[]>()

  for (const agent of agents) {
    if (!isActive(agent)) {
      continue
    }

    for (const path of heldPaths(agent)) {
      heldBy.set(path, [...(heldBy.get(path) ?? []), agent])
    }
  }

  const problems: Problem[] = []

  // A plain `sort` orders by character code, which is the same on every machine.
  for (const path of [...heldBy.keys()].sort()) {
    const holders = heldBy.get(path) ?? []

    if (holders.length >= 2) {
      problems.push(clash(path, holders))
    }
  }

  return problems
}

/** The absolute paths an agent has edited, or has an edit in flight on. Each one once. */
function heldPaths(agent: Agent): Set<string> {
  const paths = new Set(Object.keys(agent.edited))

  for (const call of agent.running) {
    if (call.edits !== undefined) {
      paths.add(call.edits)
    }
  }

  return paths
}

function clash(path: string, holders: readonly Agent[]): Problem {
  const ids = holders.map(agent => agent.id).sort()
  // Shown from the folder of the first agent by id, so the words do not change between looks.
  const first = holders.find(agent => agent.id === ids[0])
  const shown = shortPath(path, first?.cwd)

  return {
    // The file alone: agents joining or leaving the same clash do not make it a new problem.
    key: `clashing:${hash(path)}`,
    kind: 'clashing',
    agentIds: ids,
    evidence: ids.length === 2 ? `both edited ${shown}` : `${ids.length} agents edited ${shown}`,
  }
}

// ---------------------------------------------------------------------------
// Failed or stopped early
// ---------------------------------------------------------------------------

/**
 * Failed or stopped early: an agent whose run is over without the work being
 * done. The key holds when it ended, so an agent that is woken and fails a
 * second time is a second problem.
 */
export function ended(agent: Agent): Problem | null {
  const how = outcome(agent)
  // One that rests has not ended: its last turn has.
  const when = agent.endedAt ?? agent.turnEndedAt ?? 0

  if (how === 'failed') {
    return {
      key: `failed:${agent.id}:${when}`,
      kind: 'failed',
      agentIds: [agent.id],
      evidence: whyFailed(agent),
    }
  }

  if (how === 'stopped') {
    // One that fell silent and was given up on is the same problem it was as a
    // stall, and `when` is the moment it fell silent: it keeps that key.
    const isGivenUp = agent.endSeenAt !== undefined

    return {
      key: `${isGivenUp ? 'stalled' : 'stopped'}:${agent.id}:${when}`,
      kind: 'stopped',
      agentIds: [agent.id],
      evidence: whenStopped(agent),
    }
  }

  return null
}

/** What a failed agent said last, else what ended it. */
function whyFailed(agent: Agent): string {
  const said = firstLine(agent.answer, 100)

  if (said !== '') {
    return said
  }

  if (agent.endReason === 'error') {
    return 'on an API error'
  }

  if (agent.endReason === 'refusal') {
    return 'the model refused'
  }

  return 'with no message'
}

function whenStopped(agent: Agent): string {
  if (agent.endedAt === undefined) {
    return 'before it finished'
  }

  const worked = `after ${ago(agent.endedAt - agent.startedAt)} of work`

  // Nobody saw it stop: it fell silent, and after a while that was taken as the end.
  return agent.endSeenAt === undefined
    ? worked
    : `${worked} (not heard from for ${ago(agent.endSeenAt - agent.endedAt)}, so taken as stopped)`
}

// ---------------------------------------------------------------------------
// All of them
// ---------------------------------------------------------------------------

/** Every problem in the swarm, each one once, in the order the pane lists them. */
export function findProblems(agents: readonly Agent[], limits: Limits, now: number): Problem[] {
  const found: Problem[] = []

  for (const agent of agents) {
    for (const problem of [ended(agent), stalled(agent, limits, now), looping(agent, limits)]) {
      if (problem !== null) {
        found.push(problem)
      }
    }
  }

  found.push(...clashing(agents))

  // One kind after another. Within a kind `filter` keeps the order they were
  // found in: the agents as given, and the clashes by path.
  return KIND_ORDER.flatMap(kind => found.filter(problem => problem.kind === kind))
}
