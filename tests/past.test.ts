import { describe, expect, test } from 'claude-code/testing'

import type { Limits } from '../types'

import { pastOf, restorePast } from '../hooks/past'
import { activeCount, createTracker, noteSpawn, noteTurnEnd, swarmAgents, syncList } from '../hooks/tracker'

const LIMITS: Limits = {
  stallMinutes: 5,
  loopSameCalls: 4,
  loopFailStreak: 3,
  needsYouAfterSeconds: 10,
  autoOpenAgents: 4,
  writeEverySeconds: 60,
  newSwarmAfterIdleMinutes: 30,
  tickSeconds: 5,
  trimTask: 200,
  trimMessage: 400,
  trimResult: 1200,
  maxAgentsPerWrite: 12,
  model: 'haiku',
  maxOutputTokens: 2000,
  modelTimeoutSeconds: 45,
}

const T0 = 1_700_000_000_000
const MINUTE = 60_000

function listed(id: string, status: 'running' | 'completed' | 'failed' | 'killed') {
  return { id, name: `name-${id}`, description: `task of ${id}`, type: 'Explore', status, cwd: '/repo', label: '', startTime: T0, tokenCount: 0 }
}

/** A tracker with two finished agents, one failed one and one still running. */
function busy() {
  const t = createTracker()

  syncList(t, [listed('a', 'running'), listed('b', 'running'), listed('c', 'running'), listed('d', 'running')], LIMITS, T0)
  noteTurnEnd(t, 'a', { answer: 'Only lodash is outdated.', reason: 'answer' }, T0 + MINUTE)
  noteTurnEnd(t, 'c', { answer: 'x'.repeat(5000), reason: 'error' }, T0 + MINUTE)
  syncList(t, [listed('a', 'completed'), listed('b', 'completed'), listed('c', 'failed'), listed('d', 'running')], LIMITS, T0 + 2 * MINUTE)

  return t
}

describe('pastOf', () => {
  test('keeps the ended agents and leaves the running ones out', () => {
    const past = pastOf(busy())

    expect(past.agents.map(agent => agent.id).sort()).toEqual(['a', 'b', 'c'])
    expect(past.swarm).toBe(1)
    expect(past.swarmEndedAt).toBeNull()
  })

  test('keeps what the brief needs of each one', () => {
    const kept = pastOf(busy()).agents.find(agent => agent.id === 'a')

    expect(kept).toEqual({
      id: 'a',
      name: 'name-a',
      description: 'task of a',
      type: 'Explore',
      state: 'completed',
      startedAt: T0,
      endedAt: T0 + 2 * MINUTE,
      answer: 'Only lodash is outdated.',
      endReason: 'answer',
      swarm: 1,
      isWorkflow: false,
    })
  })

  test('cuts a long answer and holds no undefined, so it can be stored', () => {
    const past = pastOf(busy())
    const failed = past.agents.find(agent => agent.id === 'c')
    const plain = past.agents.find(agent => agent.id === 'b')

    expect(Array.from(failed?.answer ?? '')).toHaveLength(600)
    expect(failed?.state).toBe('failed')
    expect(plain !== undefined && 'answer' in plain).toBe(false)
    expect(JSON.parse(JSON.stringify(past))).toEqual(past)
  })

  test('keeps at most 150, the most recently ended first', () => {
    const t = createTracker()
    const ids = Array.from({ length: 170 }, (_, i) => `agent-${String(i).padStart(3, '0')}`)

    syncList(t, ids.map(id => listed(id, 'running')), LIMITS, T0)
    ids.forEach((id, i) => {
      syncList(t, ids.map((one, j) => listed(one, j <= i ? 'completed' : 'running')), LIMITS, T0 + (i + 1) * 1000)
    })

    const past = pastOf(t)

    expect(past.agents).toHaveLength(150)
    expect(past.agents[0]?.id).toBe('agent-169')
    expect(past.agents.some(agent => agent.id === 'agent-000')).toBe(false)
  })
})

describe('restorePast', () => {
  test('a fresh tracker gets its ended agents back, with their counts', () => {
    const past = pastOf(busy())
    const fresh = createTracker()

    restorePast(fresh, past)

    expect(swarmAgents(fresh).map(agent => `${agent.id}:${agent.state}`).sort()).toEqual([
      'a:completed',
      'b:completed',
      'c:failed',
    ])
    expect(fresh.agents.get('a')?.answer).toBe('Only lodash is outdated.')
    expect(fresh.agents.get('a')?.endedAt).toBe(T0 + 2 * MINUTE)
    expect(activeCount(fresh)).toBe(0)
  })

  test('a restored agent the engine still lists as running again is taken as running', () => {
    const fresh = createTracker()

    restorePast(fresh, pastOf(busy()))
    syncList(fresh, [listed('a', 'running')], LIMITS, T0 + 5 * MINUTE)

    expect(fresh.agents.get('a')?.state).toBe('running')
    expect(fresh.agents.get('a')?.endedAt).toBeUndefined()
    expect(activeCount(fresh)).toBe(1)
  })

  test('an agent the tracker already knows is left as it is', () => {
    const fresh = createTracker()

    noteSpawn(fresh, { agentId: 'a', description: 'woken up', type: 'Explore', prompt: 'again', isWorkflow: false, isResume: false }, LIMITS, T0 + 9 * MINUTE)
    restorePast(fresh, pastOf(busy()))

    expect(fresh.agents.get('a')?.state).toBe('running')
    expect(fresh.agents.get('a')?.description).toBe('woken up')
  })

  test('the swarm number and its end come back, so counts start over when they should', () => {
    const t = busy()

    syncList(t, [listed('a', 'completed'), listed('b', 'completed'), listed('c', 'failed'), listed('d', 'completed')], LIMITS, T0 + 3 * MINUTE)

    const fresh = createTracker()

    restorePast(fresh, pastOf(t))

    expect(fresh.swarmEndedAt).toBe(T0 + 3 * MINUTE)

    // A new agent long after the swarm ended opens the next swarm, as it would have without the reload.
    syncList(fresh, [listed('e', 'running')], LIMITS, T0 + 40 * MINUTE)

    expect(fresh.swarm).toBe(2)
    expect(swarmAgents(fresh).map(agent => agent.id)).toEqual(['e'])
  })
})
