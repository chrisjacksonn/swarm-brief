import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Limits } from '../types'

import { isEnded, nameAgents, openAsks } from '../hooks/agents'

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
  maxOutputTokens: 700,
  modelTimeoutSeconds: 45,
}

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'a1b2c3d4e5f60718',
    description: 'Scan the dependencies',
    type: 'general-purpose',
    isListed: true,
    isWorkflow: false,
    state: 'running',
    startedAt: 1000,
    lastActivityAt: 1000,
    tokenCount: 0,
    running: [],
    recent: [],
    edited: {},
    asks: [],
    swarm: 1,
    ...over,
  }
}

describe('isEnded', () => {
  test('is true for completed, failed and killed alone', () => {
    expect(isEnded(agent({ state: 'completed' }))).toBe(true)
    expect(isEnded(agent({ state: 'failed' }))).toBe(true)
    expect(isEnded(agent({ state: 'killed' }))).toBe(true)

    for (const state of ['pending', 'running', 'waiting', 'idle'] as const) {
      expect(isEnded(agent({ state }))).toBe(false)
    }
  })
})

describe('openAsks', () => {
  const ask = { id: 'call-1', what: 'wants to run git push', since: 100_000 }

  test('an ask counts once it has been open for the limit', () => {
    expect(openAsks(agent({ asks: [ask] }), LIMITS, 110_000)).toEqual([ask])
  })

  test('a fresh ask does not count yet: a classifier may still settle it', () => {
    expect(openAsks(agent({ asks: [ask] }), LIMITS, 109_999)).toEqual([])
  })

  test('an ended agent waits on nobody', () => {
    expect(openAsks(agent({ asks: [ask], state: 'completed' }), LIMITS, 500_000)).toEqual([])
  })
})

describe('nameAgents', () => {
  test('uses the name when the agent has one', () => {
    const names = nameAgents([agent({ name: 'dep-scan' })])

    expect(names.get('a1b2c3d4e5f60718')).toBe('dep-scan')
  })

  test('falls back to the task, and never shows an id', () => {
    const id = 'a1b2c3d4e5f60718'

    expect(nameAgents([agent()]).get(id)).toBe('Scan the dependencies')
    expect(nameAgents([agent({ name: id })]).get(id)).toBe('Scan the dependencies')
    expect(nameAgents([agent({ name: 'agent-0f3a9c21bb' })]).get(id)).toBe('Scan the dependencies')
    expect(nameAgents([agent({ name: '', description: '' })]).get(id)).toBe('general-purpose agent')
    expect(nameAgents([agent({ name: '', description: '', type: '' })]).get(id)).toBe('unnamed agent')
  })

  test('tells agents with one name apart in the order they started', () => {
    const names = nameAgents([
      agent({ id: 'late', name: 'scout', startedAt: 300 }),
      agent({ id: 'first', name: 'scout', startedAt: 100 }),
      agent({ id: 'middle', name: 'scout', startedAt: 200 }),
    ])

    expect(names.get('first')).toBe('scout')
    expect(names.get('middle')).toBe('scout #2')
    expect(names.get('late')).toBe('scout #3')
  })

  test('a made-up number never lands on a name an agent really has', () => {
    const names = nameAgents([
      agent({ id: 'real', name: 'scout #2', startedAt: 100 }),
      agent({ id: 'first', name: 'scout', startedAt: 200 }),
      agent({ id: 'second', name: 'scout', startedAt: 300 }),
    ])

    expect(names.get('real')).toBe('scout #2')
    expect(names.get('first')).toBe('scout')
    expect(names.get('second')).toBe('scout #3')
    expect(new Set(names.values()).size).toBe(3)
  })

  test('an agent named like the brief\'s own verdict is shown as an agent', () => {
    const names = nameAgents([
      agent({ id: 'x', name: 'On track' }),
      agent({ id: 'y', name: 'off track', startedAt: 2000 }),
    ])

    expect(names.get('x')).toBe('On track (agent)')
    expect(names.get('y')).toBe('off track (agent)')
  })

  test('cuts a long name and strips control characters', () => {
    const names = nameAgents([agent({ name: 'x'.repeat(60) }), agent({ id: 'b', name: 'red\u001b[31m team' })])

    expect(Array.from(names.get('a1b2c3d4e5f60718') ?? '')).toHaveLength(28)
    expect(names.get('b')).toBe('red team')
  })
})
