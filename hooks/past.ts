// What the mod keeps of the swarm where a reload of the mod can find it again:
// the agents that have ended, and of the others what only an event could
// tell. A reload starts the tracker empty and hears no event from before. Pure.

import type { Agent, Ask, Past, PastActive, PastAgent, Tracker } from '../types'

import { isActive, isEnded } from './agents'
import { clip } from './text'

// The most ended agents kept, newest first.
const MAX_KEPT = 150
// The most agents still at work that are kept.
const MAX_ACTIVE = 100
// Characters kept of each final answer: enough for its line in the brief, and
// more than the written part's fingerprint reads (written.ts).
const ANSWER_KEPT = 600
// Characters kept of a task text: what is ever sent or shown of it.
const PROMPT_KEPT = 300

/** What a tracker holds that a reload must not lose. */
export function pastOf(t: Tracker): Omit<Past, 'paneOpenedFor'> {
  const all = [...t.agents.values()]
  const ended = all
    .filter(isEnded)
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || a.id.localeCompare(b.id))
    .slice(0, MAX_KEPT)
  const active = all
    .filter(agent => !isEnded(agent))
    .sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
    .slice(0, MAX_ACTIVE)

  return {
    swarm: t.swarm,
    swarmEndedAt: t.swarmEndedAt,
    agents: ended.map(keep),
    active: active.map(keepActive),
  }
}

/**
 * Changes exactly when `pastOf` would give something else worth storing.
 * Cheap, since it is asked at every look: it reads no text and builds no list
 * of records.
 */
export function pastKey(t: Tracker): string {
  let ended = 0
  let latest = 0
  let answers = 0
  const active: string[] = []

  for (const agent of t.agents.values()) {
    // An answer can arrive after the end was stored: its length tells.
    answers += agent.answer?.length ?? 0

    if (isEnded(agent)) {
      ended += 1
      latest = Math.max(latest, agent.endedAt ?? 0)
    } else {
      active.push(`${agent.id}:${agent.turnEndedAt ?? ''}:${agent.asks.map(ask => ask.id).join(',')}`)
    }
  }

  return `${t.swarm}|${t.swarmEndedAt}|${ended}|${latest}|${answers}|${active.sort().join(';')}`
}

function keep(agent: Agent): PastAgent {
  const kept: PastAgent = {
    id: agent.id,
    description: agent.description,
    type: agent.type,
    state: agent.state === 'failed' || agent.state === 'killed' ? agent.state : 'completed',
    startedAt: agent.startedAt,
    endedAt: agent.endedAt ?? agent.lastActivityAt,
    swarm: agent.swarm,
    isWorkflow: agent.isWorkflow,
  }

  // A stored value holds no `undefined`: a field with nothing to say is left out.
  if (agent.name !== undefined) {
    kept.name = agent.name
  }

  if (agent.run !== undefined) {
    kept.run = agent.run
  }

  if (agent.answer !== undefined) {
    kept.answer = clip(agent.answer, ANSWER_KEPT)
  }

  if (agent.endReason !== undefined) {
    kept.endReason = agent.endReason
  }

  if (agent.endSeenAt !== undefined) {
    kept.endSeenAt = agent.endSeenAt
  }

  return kept
}

function keepActive(agent: Agent): PastActive {
  const kept: PastActive = {
    id: agent.id,
    description: agent.description,
    type: agent.type,
    isListed: agent.isListed,
    isWorkflow: agent.isWorkflow,
    startedAt: agent.startedAt,
    swarm: agent.swarm,
    // One that auto mode is checking is left out: after a reload the end of that check would go unheard.
    asks: agent.asks.filter(ask => ask.isBeingChecked !== true).map(ask => ({ ...ask })),
  }

  if (agent.name !== undefined) {
    kept.name = agent.name
  }

  if (agent.run !== undefined) {
    kept.run = agent.run
  }

  if (agent.parentId !== undefined) {
    kept.parentId = agent.parentId
  }

  if (agent.cwd !== undefined) {
    kept.cwd = agent.cwd
  }

  if (agent.prompt !== undefined) {
    kept.prompt = clip(agent.prompt, PROMPT_KEPT)
  }

  if (agent.turnEndedAt !== undefined) {
    kept.turnEndedAt = agent.turnEndedAt
  }

  if (agent.answer !== undefined) {
    kept.answer = clip(agent.answer, ANSWER_KEPT)
  }

  if (agent.endReason !== undefined) {
    kept.endReason = agent.endReason
  }

  return kept
}

/**
 * Puts remembered agents back into a tracker that does not know them. An
 * agent the tracker already holds is left as it is: what was heard since is
 * newer than what was stored.
 *
 * Ended agents come back as they were. Of the others, one the engine's list
 * never shows (a workflow's) comes back too: nothing else would ever name it
 * again. One the list does show is left to the list, which knows how it
 * stands now, and is returned here: `rejoin` gives it back what only the
 * events told, once the list has been read.
 */
export function restorePast(t: Tracker, past: Omit<Past, 'paneOpenedFor'>, now: number): PastActive[] {
  for (const kept of past.agents) {
    if (!t.agents.has(kept.id)) {
      t.agents.set(kept.id, {
        ...kept,
        // The engine no longer lists it, and nothing more will be heard of it.
        isListed: false,
        lastActivityAt: kept.endedAt,
        tokenCount: 0,
        running: [],
        recent: [],
        edited: {},
        asks: [],
      })
    }
  }

  const listed: PastActive[] = []

  for (const kept of past.active) {
    if (kept.isListed) {
      listed.push(kept)
    } else if (!t.agents.has(kept.id)) {
      t.agents.set(kept.id, {
        ...kept,
        asks: kept.asks.map(restored),
        state: 'running',
        // Met again now: what it did before, and whether a call of it was in
        // flight, is not known. So it is not judged until it is heard from.
        metAt: now,
        lastActivityAt: now,
        tokenCount: 0,
        running: [],
        recent: [],
        edited: {},
      })
    }
  }

  if (past.swarm >= t.swarm) {
    t.swarm = past.swarm
    t.swarmEndedAt = past.swarmEndedAt
  }

  // An agent that arrived while this was being read belongs to the swarm that is now current.
  for (const agent of t.agents.values()) {
    if (!isEnded(agent) && agent.swarm < t.swarm) {
      agent.swarm = t.swarm
    }
  }

  return listed
}

/** An ask as it comes back after a reload: its end may have come while nobody listened. */
function restored(ask: Ask): Ask {
  return { ...ask, isRestored: true }
}

/**
 * After the first read of the engine's list since a reload: gives each agent
 * the list still shows what only its events had told. An ask that was open
 * stays open (the list's own word of a later request closes it), and so does
 * the answer of a turn that had ended. An agent the list no longer shows, or
 * shows as ended, takes nothing.
 */
export function rejoin(t: Tracker, listed: readonly PastActive[]): void {
  for (const kept of listed) {
    const agent = t.agents.get(kept.id)

    if (agent === undefined || !agent.isListed || isEnded(agent)) {
      continue
    }

    // At work it counts in the swarm that is current; at rest, in the one it worked in.
    agent.swarm = isActive(agent) ? Math.max(agent.swarm, kept.swarm) : kept.swarm

    for (const ask of kept.asks) {
      if (!agent.asks.some(open => open.id === ask.id)) {
        agent.asks.push(restored(ask))
      }
    }

    agent.asks.sort((a, b) => a.since - b.since)

    if (agent.prompt === undefined && kept.prompt !== undefined) {
      agent.prompt = kept.prompt
    }

    // Only while it still rests after that turn: once it is at work again, nothing of the turn stands.
    if (kept.turnEndedAt !== undefined && agent.state !== 'running' && agent.answer === undefined) {
      agent.turnEndedAt = kept.turnEndedAt

      if (kept.answer !== undefined) {
        agent.answer = kept.answer
      }

      if (kept.endReason !== undefined) {
        agent.endReason = kept.endReason
      }
    }
  }
}
