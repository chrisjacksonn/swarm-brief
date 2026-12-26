// What the mod keeps of agents that have ended, so that a reload of the mod in
// the middle of a session does not forget them. Pure.

import type { Agent, Past, PastAgent, Tracker } from '../types'

import { isEnded } from './agents'
import { clip } from './text'

// The most ended agents kept, newest first.
const MAX_KEPT = 150
// Characters kept of each final answer: enough for its line in the brief.
const ANSWER_KEPT = 600

/** The ended agents of a tracker, and where its swarm count stands. */
export function pastOf(t: Tracker): Past {
  const ended = [...t.agents.values()]
    .filter(isEnded)
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || a.id.localeCompare(b.id))
    .slice(0, MAX_KEPT)

  return { swarm: t.swarm, swarmEndedAt: t.swarmEndedAt, agents: ended.map(keep) }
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
 */
export function restorePast(t: Tracker, past: Past): void {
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
}
