// Small questions about an agent that several files ask. Pure.

import type { Agent, Ask, Limits } from '../types'

import { clean } from './text'

/** True once an agent's run is over: completed, failed or stopped. */
export function isEnded(agent: Agent): boolean {
  return agent.state === 'completed' || agent.state === 'failed' || agent.state === 'killed'
}

/**
 * The asks that count as "needs you": open long enough that no automatic
 * check is still deciding them. An ended agent waits on nobody.
 */
export function openAsks(agent: Agent, limits: Limits, now: number): Ask[] {
  if (isEnded(agent)) {
    return []
  }

  const floor = limits.needsYouAfterSeconds * 1000

  return agent.asks.filter(ask => now - ask.since >= floor)
}

// A name that is really an id says nothing to a person: show the task instead.
const ID_LIKE = /^(?:agent[-_ ]?)?[0-9a-f]{8,}$/i

/**
 * What each agent is called on screen: its name, else its task, never its id.
 * Two agents that would share a name are told apart as `name #2`, in the
 * order they started.
 */
export function nameAgents(agents: readonly Agent[]): Map<string, string> {
  const names = new Map<string, string>()
  const taken = new Map<string, number>()
  const inOrder = [...agents].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))

  for (const agent of inOrder) {
    const base = baseName(agent)
    const seen = taken.get(base) ?? 0

    taken.set(base, seen + 1)
    names.set(agent.id, seen === 0 ? base : `${base} #${seen + 1}`)
  }

  return names
}

function baseName(agent: Agent): string {
  const name = clean(agent.name, 28)

  if (name !== '' && name !== agent.id && !ID_LIKE.test(name)) {
    return name
  }

  const task = clean(agent.description, 28)

  if (task !== '') {
    return task
  }

  const type = clean(agent.type, 20)

  return type === '' ? 'unnamed agent' : `${type} agent`
}
