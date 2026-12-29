import { describe, expect, test } from 'claude-code/testing'

import type { AgentState, Limits, Tracker } from '../types'

import { stalled } from '../hooks/checks'
import { pastKey, pastOf, rejoin, restorePast } from '../hooks/past'
import {
  activeCount,
  createTracker,
  noteAsk, noteAutoCheck,
  noteCallStart,
  noteSpawn,
  noteTurnEnd,
  swarmAgents,
  syncList,
} from '../hooks/tracker'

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
  popupSeconds: 15,
  alertMinutes: 5,
}

const T0 = 1_700_000_000_000
const MINUTE = 60_000

function listed(id: string, status: AgentState) {
  return { id, name: `name-${id}`, description: `task of ${id}`, type: 'Explore', status, cwd: '/repo', label: '', startTime: T0, tokenCount: 0 }
}

/** A spawn as the tracker hears it, for an agent called `a` unless told otherwise. */
const HEARD = {
  agentId: 'a',
  description: 'a task',
  type: 'Explore',
  prompt: 'Do the task.',
  isWorkflow: false,
  isResume: false,
}
const PUSH = { id: 'call-1', tool: 'Bash', input: { command: 'git push' } }

/** The tracker as a reload of the mod leaves it: new, with what was stored put back. */
function reloaded(t: Tracker, now: number) {
  const fresh = createTracker()

  return { fresh, waiting: restorePast(fresh, pastOf(t), now) }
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
  test('keeps the ended agents apart from the ones that have not', () => {
    const past = pastOf(busy())

    expect(past.agents.map(agent => agent.id).sort()).toEqual(['a', 'b', 'c'])
    expect(past.active?.map(agent => agent.id)).toEqual(['d'])
    expect(past.swarm).toBe(1)
    expect(past.swarmEndedAt).toBeNull()
  })

  test('keeps of an active agent what only an event could tell', () => {
    const t = createTracker()

    noteSpawn(t, { ...HEARD, agentId: 'd', name: 'deployer', prompt: 'x'.repeat(2000) }, LIMITS, T0)
    noteAsk(t, 'd', PUSH, T0 + MINUTE)

    const kept = pastOf(t).active?.[0]

    expect(kept?.name).toBe('deployer')
    expect(kept?.asks).toEqual([{ id: 'call-1', what: 'wants to run git push', since: T0 + MINUTE }])
    expect(Array.from(kept?.prompt ?? '')).toHaveLength(300)
    expect(JSON.parse(JSON.stringify(pastOf(t)))).toEqual(pastOf(t))
  })

  test("leaves out an ask that is still in auto mode's own check", () => {
    const t = createTracker()

    noteSpawn(t, { ...HEARD, agentId: 'd', name: 'deployer' }, LIMITS, T0)
    noteAsk(t, 'd', PUSH, T0 + MINUTE)
    noteAutoCheck(t, 'd', PUSH.id, true, T0 + MINUTE)
    expect(pastOf(t).active?.[0]?.asks).toEqual([])

    noteAutoCheck(t, 'd', PUSH.id, false, T0 + 2 * MINUTE)
    expect(pastOf(t).active?.[0]?.asks).toEqual([{ id: 'call-1', what: 'wants to run git push', since: T0 + 2 * MINUTE }])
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
    const { fresh } = reloaded(busy(), T0 + 3 * MINUTE)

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
    const { fresh } = reloaded(busy(), T0 + 3 * MINUTE)

    syncList(fresh, [listed('a', 'running')], LIMITS, T0 + 5 * MINUTE)

    expect(fresh.agents.get('a')?.state).toBe('running')
    expect(fresh.agents.get('a')?.endedAt).toBeUndefined()
    expect(activeCount(fresh)).toBe(1)
  })

  test('an agent the tracker already knows is left as it is', () => {
    const fresh = createTracker()

    noteSpawn(fresh, { ...HEARD, description: 'woken up' }, LIMITS, T0 + 9 * MINUTE)
    restorePast(fresh, pastOf(busy()), T0 + 9 * MINUTE)

    expect(fresh.agents.get('a')?.state).toBe('running')
    expect(fresh.agents.get('a')?.description).toBe('woken up')
  })

  test('the swarm number and its end come back, so counts start over when they should', () => {
    const t = busy()

    syncList(t, [listed('a', 'completed'), listed('b', 'completed'), listed('c', 'failed'), listed('d', 'completed')], LIMITS, T0 + 3 * MINUTE)

    const { fresh } = reloaded(t, T0 + 4 * MINUTE)

    expect(fresh.swarmEndedAt).toBe(T0 + 3 * MINUTE)

    // A new agent long after the swarm ended opens the next swarm, as it would have without the reload.
    syncList(fresh, [listed('e', 'running')], LIMITS, T0 + 40 * MINUTE)

    expect(fresh.swarm).toBe(2)
    expect(swarmAgents(fresh).map(agent => agent.id)).toEqual(['e'])
  })
})

describe('an agent still at work when the mod is reloaded', () => {
  test('one the engine lists is left to the list, and an ask it was waiting on comes back', () => {
    const t = createTracker()

    noteSpawn(t, { ...HEARD, agentId: 'd' }, LIMITS, T0)
    noteCallStart(t, 'd', PUSH, T0 + MINUTE)
    noteAsk(t, 'd', PUSH, T0 + MINUTE)
    syncList(t, [listed('d', 'running')], LIMITS, T0 + 2 * MINUTE)

    const { fresh, waiting } = reloaded(t, T0 + 3 * MINUTE)

    expect(fresh.agents.size).toBe(0)

    syncList(fresh, [listed('d', 'running')], LIMITS, T0 + 3 * MINUTE)
    rejoin(fresh, waiting)

    expect(fresh.agents.get('d')?.asks).toEqual([
      { id: 'call-1', what: 'wants to run git push', since: T0 + MINUTE, isRestored: true },
    ])

    // Answered while nobody was listening: its next request says so.
    syncList(fresh, [{ ...listed('d', 'running'), lastRequestAt: T0 + 4 * MINUTE }], LIMITS, T0 + 5 * MINUTE)

    expect(fresh.agents.get('d')?.asks).toEqual([])
  })

  test('one the list no longer shows, or shows as ended, takes nothing', () => {
    const t = createTracker()

    for (const id of ['gone', 'over']) {
      noteSpawn(t, { ...HEARD, agentId: id }, LIMITS, T0)
      noteAsk(t, id, { ...PUSH, id: `call-${id}` }, T0 + MINUTE)
    }

    syncList(t, [listed('gone', 'running'), listed('over', 'running')], LIMITS, T0 + MINUTE)

    const { fresh, waiting } = reloaded(t, T0 + 2 * MINUTE)

    syncList(fresh, [listed('over', 'completed')], LIMITS, T0 + 2 * MINUTE)
    rejoin(fresh, waiting)

    expect(fresh.agents.has('gone')).toBe(false)
    expect(fresh.agents.get('over')?.asks).toEqual([])
  })

  test('a workflow agent, which no list ever shows, is still counted, and not judged on silence it cannot explain', () => {
    const t = createTracker()

    noteSpawn(t, { ...HEARD, agentId: 'wf', name: 'count:docs', isWorkflow: true }, LIMITS, T0)

    const { fresh, waiting } = reloaded(t, T0 + 4 * MINUTE)
    const restored = fresh.agents.get('wf')

    expect(waiting).toEqual([])
    expect(restored?.state).toBe('running')
    expect(restored?.isWorkflow).toBe(true)
    expect(activeCount(fresh)).toBe(1)
    // It may be deep in a call that began before the reload.
    expect(restored !== undefined && stalled(restored, LIMITS, T0 + 14 * MINUTE)).toBeNull()

    noteTurnEnd(fresh, 'wf', { answer: '', reason: 'answer' }, T0 + 15 * MINUTE)

    expect(fresh.agents.get('wf')?.state).toBe('completed')
  })

  test('a teammate at rest keeps the answer of its last turn, and one at work again does not', () => {
    const t = createTracker()

    for (const id of ['rests', 'works']) {
      noteSpawn(t, { ...HEARD, agentId: id }, LIMITS, T0)
      noteTurnEnd(t, id, { answer: 'The parser is ported.', reason: 'answer' }, T0 + MINUTE)
    }

    // Ended as far as events tell; the list knows they only rest.
    syncList(t, [listed('rests', 'idle'), listed('works', 'idle')], LIMITS, T0 + 2 * MINUTE)

    const { fresh, waiting } = reloaded(t, T0 + 3 * MINUTE)

    syncList(fresh, [listed('rests', 'idle'), listed('works', 'running')], LIMITS, T0 + 3 * MINUTE)
    rejoin(fresh, waiting)

    expect(fresh.agents.get('rests')?.answer).toBe('The parser is ported.')
    expect(fresh.agents.get('rests')?.turnEndedAt).toBe(T0 + MINUTE)
    expect(fresh.agents.get('works')?.answer).toBeUndefined()
  })
})

describe('pastKey', () => {
  test('stays the same while agents only work, and changes with everything that is worth storing', () => {
    const t = createTracker()

    noteSpawn(t, { ...HEARD, agentId: 'd' }, LIMITS, T0)
    syncList(t, [listed('d', 'running')], LIMITS, T0)

    const calm = pastKey(t)

    noteCallStart(t, 'd', { ...PUSH, id: 'call-0' }, T0 + 1000)
    syncList(t, [{ ...listed('d', 'running'), tokenCount: 9000 }], LIMITS, T0 + 5000)

    expect(pastKey(t)).toBe(calm)

    noteAsk(t, 'd', PUSH, T0 + 6000)

    const asking = pastKey(t)

    expect(asking).not.toBe(calm)

    // The list shows the end first, and the last turn is heard to end after that.
    syncList(t, [listed('d', 'completed')], LIMITS, T0 + 7000)

    const over = pastKey(t)

    noteTurnEnd(t, 'd', { answer: 'Pushed.', reason: 'answer' }, T0 + 7500)

    expect(over).not.toBe(asking)
    expect(pastKey(t)).not.toBe(over)
  })
})
