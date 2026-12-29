// Small questions about an agent that several files ask. Pure.

import type { Agent, Ask, Limits } from '../types'

import { clean, clip } from './text'

/** True once an agent's run is over: completed, failed or stopped. */
export function isEnded(agent: Agent): boolean {
  return agent.state === 'completed' || agent.state === 'failed' || agent.state === 'killed'
}

/**
 * True while an agent is at work: its run is not over, and it is not resting
 * between two turns until a message wakes it (`idle`, a teammate's state).
 */
export function isActive(agent: Agent): boolean {
  return !isEnded(agent) && agent.state !== 'idle'
}

/**
 * How an agent came out of the work it was given, or undefined while it is
 * still at it. One that rests (`idle`: a teammate, or any agent that was given
 * a name) has done that work too, unless its turn broke off on an error.
 */
export function outcome(agent: Agent): 'done' | 'failed' | 'stopped' | undefined {
  switch (agent.state) {
    case 'completed':
      return 'done'
    case 'failed':
      return 'failed'
    case 'killed':
      return 'stopped'
    case 'idle':
      return agent.endReason === 'error' || agent.endReason === 'refusal' ? 'failed' : 'done'
    default:
      return undefined
  }
}

/**
 * True while the person can be put in front of it and talk to it. Claude Code
 * takes an agent that ended off its list, and never shows a workflow's.
 */
export function canVisit(agent: Agent): boolean {
  return agent.isListed && !agent.isWorkflow && !isEnded(agent)
}

/**
 * True when somebody stopped the agent: the person, or Claude for them. False
 * for one that only fell silent and was given up on.
 */
export function isStoppedOnPurpose(agent: Agent): boolean {
  return agent.state === 'killed' && agent.endSeenAt === undefined
}

/**
 * When an agent last finished something, as news: the end of its run, or for
 * one that rests between turns the end of its latest turn. Undefined while it
 * is at work.
 */
export function finishedAt(agent: Agent): number | undefined {
  if (isEnded(agent)) {
    return agent.endSeenAt ?? agent.endedAt ?? agent.lastActivityAt
  }

  return agent.state === 'idle' ? agent.turnEndedAt : undefined
}

/**
 * The asks that count as "needs you": not in auto mode's own check, and open
 * long enough that no other automatic check is still deciding them. An ended
 * agent waits on nobody.
 */
export function openAsks(agent: Agent, limits: Limits, now: number): Ask[] {
  if (isEnded(agent)) {
    return []
  }

  const floor = limits.needsYouAfterSeconds * 1000

  return agent.asks.filter(ask => ask.isBeingChecked !== true && now - ask.since >= floor)
}

// A name that is really an id says nothing to a person: show the task instead.
const ID_LIKE = /^(?:agent[-_ ]?)?[0-9a-f]{8,}$/i
// The words the brief's own read opens with. An agent called that would have
// its line read as the mod's verdict, so it is shown as what it is.
const VERDICT = /^(?:on|off) track$/i
// Room for a name on screen, and for the same name written out in full.
const SHOWN = 28
const FULL = 200

/**
 * What each agent is called on screen: its name, else its task, never its id.
 * Two agents that would share a name are told apart as `name #2`, in the
 * order they started.
 */
export function nameAgents(agents: readonly Agent[]): Map<string, string> {
  const names = new Map<string, string>()
  const taken = new Map<string, number>()
  const inOrder = [...agents].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))

  const used = new Set<string>()

  for (const agent of inOrder) {
    const base = baseName(agent, SHOWN)
    let count = (taken.get(base) ?? 0) + 1
    let name = count === 1 ? base : `${base} #${count}`

    // An agent may really be called "scout #2": the made-up name must not land on it.
    while (used.has(name)) {
      count += 1
      name = `${base} #${count}`
    }

    taken.set(base, count)
    used.add(name)
    names.set(agent.id, name)
  }

  return names
}

/** One agent's name: `name` as the screen shows it, `full` as it may be typed when the screen cuts it short. */
export type Names = { name: string; full: string[] }

/**
 * What each agent is called, on screen and in full. A name longer than the
 * screen has room for is cut there, and a person may still type all of it:
 * `full` is the uncut name, with the same `#2` as the name on screen. A `#2`
 * that only tells apart two names that look alike once cut is no part of
 * either, so such a name counts without it as well. `full` is empty for a
 * name that is shown whole.
 */
export function agentNames(agents: readonly Agent[]): Map<string, Names> {
  const shown = nameAgents(agents)
  const rows = agents.map(agent => {
    const name = shown.get(agent.id) ?? ''
    const base = baseName(agent, SHOWN)

    return { id: agent.id, name, base, number: name.slice(base.length), long: baseName(agent, FULL) }
  })
  // The uncut name of each agent that is shown without a number.
  const unnumbered = new Map<string, string>()

  for (const row of rows) {
    if (row.number === '') {
      unnumbered.set(row.base, row.long)
    }
  }

  const names = new Map<string, Names>()

  for (const row of rows) {
    const full = [`${row.long}${row.number}`]

    if (row.number !== '' && unnumbered.get(row.base) !== row.long) {
      full.push(row.long)
    }

    names.set(row.id, { name: row.name, full: full.filter(spelling => spelling !== row.name) })
  }

  return names
}

function baseName(agent: Agent, max: number): string {
  // Judged in full: an id that is cut short no longer looks like one.
  const name = clean(agent.name, FULL)

  if (VERDICT.test(name)) {
    return `${name} (agent)`
  }

  if (name !== '' && name !== agent.id && !ID_LIKE.test(name)) {
    return clip(name, max)
  }

  const task = clean(agent.description, max)

  if (task !== '') {
    return task
  }

  const type = clean(agent.type, 20)

  return type === '' ? 'unnamed agent' : `${type} agent`
}
