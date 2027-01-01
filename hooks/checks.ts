// The problem checks: plain rules over the tracker's records, with no model. Pure.
//
// Every check gives its proof in words that read on after the agent's name, the
// kind and a comma: `api-docs: stalled, quiet for 7m with no tool running`.
// So the evidence itself never names an agent.

import type { Agent, Call, Limits, Problem, ProblemKind } from '../types'

import { isActive, isStoppedOnPurpose, outcome } from './agents'
import { ago, firstLine, hash, plural, shortPath } from './text'

// The order problems are listed in: what is going wrong right now comes
// before what is already over, since only so many lines fit in the pane.
const KIND_ORDER: readonly ProblemKind[] = ['clashing', 'looping', 'stalled', 'failed', 'stopped']

// ---------------------------------------------------------------------------
// Stalled
// ---------------------------------------------------------------------------

/**
 * Stalled: a running agent that nothing came from for `stallMinutes`. A model
 * that thinks for long is heard all the while (see `turn.step` in
 * register.tsx), so it is no stall. Never while a tool call is in flight,
 * however long it takes: neither is a 12 minute test run. Never while an ask is open either: then it is waiting on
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

// How much longer an agent is given while there is a sign of progress: this
// many times the limit.
const PATIENCE = 2

/** A call that was made again with nothing gained. */
type Streak = {
  times: number
  /** How many of them since the last sign of progress. */
  since: number
  /** The highest `since` has been, since the agent last did something about it. */
  most: number
  result?: string
}

/**
 * Looping: the same call failing `loopFailStreak` times in a row, or the same
 * call made `loopSameCalls` times with the same result and nothing new in
 * between. When both are true the failures are reported: they say more about
 * what is wrong.
 *
 * A call that waits, or looks at something that runs elsewhere, is never a
 * loop: it is made again because the answer may change.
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

/**
 * For each sig: how many of its finished calls failed in a row, up to its
 * latest one. Other calls in between do not end a streak, only this same call
 * working does.
 */
function failStreaks(calls: readonly Call[]): Map<string, Streak> {
  const streaks = new Map<string, Streak>()

  for (const call of calls) {
    // A call still running has not failed, and it does not end a streak either.
    if (call.endedAt !== undefined && call.effect !== 'waits') {
      if (call.failed === true) {
        streaks.set(call.sig, failedAgain(streaks.get(call.sig), call))
      } else {
        streaks.delete(call.sig)
      }
    }

    // Trying again after an edit, a command that did something, or a wait makes sense.
    if (call.effect === 'outdated') {
      lookAgain(streaks)
    } else if (call.effect !== undefined || isSuccessfulEdit(call)) {
      startAnew(streaks)
    }
  }

  return streaks
}

/**
 * There are two signs of progress: something changed since the last failure,
 * and it fails in another way now. Either one buys the agent time. Both
 * together mean that it is getting somewhere, so the streak starts over. An
 * unknown result is given the benefit of the doubt.
 */
function failedAgain(before: Streak | undefined, call: Call): Streak {
  const { result } = call
  const isOther = before?.result !== result

  if (before === undefined || (before.since === 0 && (isOther || result === undefined))) {
    return { times: 1, since: 1, most: 1, result }
  }

  return { ...oneMore(isOther ? { ...before, since: 0 } : before), result }
}

function oneMore({ times, since, most }: Streak): Streak {
  return { times: times + 1, since: since + 1, most: Math.max(most, since + 1) }
}

/**
 * For each sig: how many times it was made with the same result, up to its
 * latest call. Any call that brings something new ends every streak: a call
 * not made before that worked, or one that gives another result than last time.
 * So two calls taking turns are a loop only when neither says anything new.
 */
function sameCalls(calls: readonly Call[]): Map<string, Streak> {
  const streaks = new Map<string, Streak>()
  // What each sig gave the last time, and the call made just before.
  const last = new Map<string, string>()
  let before = ''
  // The edits among them.
  const edits = new Set<string>()

  for (const call of calls) {
    // One still running is left out: its result may turn out to be new.
    if (call.endedAt !== undefined) {
      const outcome = `${call.failed === true} ${call.result ?? ''}`
      const isWait = call.effect === 'waits'
      // Without a result to compare, only calls made back to back count.
      const isRepeat =
        !isWait && last.get(call.sig) === outcome && (call.result !== undefined || before === call.sig)

      if (isRepeat) {
        // One ended by something new since then has only its last call left.
        streaks.set(call.sig, oneMore(streaks.get(call.sig) ?? { times: 1, since: 0, most: 0 }))
      } else {
        // A call that fails the first time it is made gained nothing.
        if (isWait || call.failed !== true || last.has(call.sig)) {
          streaks.clear()
        }

        if (!isWait) {
          streaks.set(call.sig, { times: 1, since: 1, most: 1 })
        }
      }

      last.set(call.sig, outcome)
      before = call.sig

      // Made before or not, an edit is a reason to run a check again. Edits
      // are no reason to edit again: undoing each other, they are a loop.
      if (isSuccessfulEdit(call)) {
        edits.add(call.sig)
        startAnew(streaks, edits)
      }
    }

    // Its own work was new, and ended every streak above. Another agent's is
    // only a reason to look again.
    if (call.effect === 'outdated') {
      lookAgain(streaks)
    }
  }

  return streaks
}

function isSuccessfulEdit(call: Call): boolean {
  return call.edits !== undefined && call.endedAt !== undefined && call.failed !== true
}

/** The agent did something, so what it tried before is worth trying again, but for the sigs in `except`. */
function startAnew(streaks: ReadonlyMap<string, Streak>, except?: ReadonlySet<string>): void {
  for (const [sig, streak] of streaks) {
    if (except?.has(sig) !== true) {
      streak.since = 0
      streak.most = 0
    }
  }
}

/** Another agent did something. That gives a reason to look again, and no way out of a loop. */
function lookAgain(streaks: ReadonlyMap<string, Streak>): void {
  for (const streak of streaks.values()) {
    streak.since = 0
  }
}

/** A call an agent keeps making, and how many times. */
type Repeat = { call: Call; times: number }

/**
 * The call that repeats the most, once it was made `limit` times with no sign
 * of progress, or a multiple of that in spite of them: the latest call of the
 * sig with the longest streak. A tie goes to the sig that was called last.
 */
function mostRepeated(
  calls: readonly Call[],
  streaks: ReadonlyMap<string, Streak>,
  limit: number,
): Repeat | null {
  let most: Repeat | null = null

  for (const call of calls) {
    const { times, most: reached } = streaks.get(call.sig) ?? { times: 0, most: 0 }

    // `>=` and not `>`: a later call takes over from an earlier one with the same number.
    if ((reached >= limit || times >= PATIENCE * limit) && (most === null || times >= most.times)) {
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
 * rule of its own. An agent that edited a file and then started a helper of its
 * own on it has handed it over too. One problem per file, ordered by path.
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
  const byId = new Map(agents.map(agent => [agent.id, agent]))

  // A plain `sort` orders by character code, which is the same on every machine.
  for (const path of [...heldBy.keys()].sort()) {
    const all = heldBy.get(path) ?? []
    // Only those in the way of at least one other.
    const holders = all.filter(one =>
      all.some(other => other !== one && !handedOver(path, one, other, byId) && !handedOver(path, other, one, byId)),
    )

    if (holders.length >= 2) {
      problems.push(clash(path, holders))
    }
  }

  return problems
}

/**
 * True when `from` was through with the file before it started `to`, a helper
 * of its own or a helper's helper. Editing it again after that is a clash.
 */
function handedOver(path: string, from: Agent, to: Agent, byId: ReadonlyMap<string, Agent>): boolean {
  const last = from.edited[path]

  return (
    last !== undefined &&
    last <= to.startedAt &&
    !from.running.some(call => call.edits === path) &&
    isUnder(to, from, byId)
  )
}

/** True when `agent` was started by `above`, or by one that was, and so on up. */
function isUnder(agent: Agent, above: Agent, byId: ReadonlyMap<string, Agent>): boolean {
  const seen = new Set<string>()
  let parentId = agent.parentId

  while (parentId !== undefined && !seen.has(parentId)) {
    if (parentId === above.id) {
      return true
    }

    seen.add(parentId)
    parentId = byId.get(parentId)?.parentId
  }

  return false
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
 * done. One that somebody stopped is neither: that was meant. The key holds when it ended, so an agent that is woken and fails a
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

  if (how === 'stopped' && !isStoppedOnPurpose(agent)) {
    return {
      // It fell silent and was given up on: the same problem it was as a stall,
      // and `endedAt` is the moment it fell silent, so it keeps that key.
      key: `stalled:${agent.id}:${when}`,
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

/** Nobody saw it stop: it fell silent, and after a while that was taken as the end. */
function whenStopped({ startedAt, endedAt = startedAt, endSeenAt = endedAt }: Agent): string {
  return `after ${ago(endedAt - startedAt)} (not heard from for ${ago(endSeenAt - endedAt)}, so taken as stopped)`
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
