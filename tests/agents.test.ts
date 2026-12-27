import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Limits } from '../types'

import { agentNames, finishedAt, isActive, isEnded, nameAgents, openAsks } from '../hooks/agents'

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
  popupSeconds: 15,
  alertMinutes: 5,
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

describe('isActive', () => {
  test('is true for an agent at work, and not for one that ended or rests between turns', () => {
    for (const state of ['pending', 'running', 'waiting'] as const) {
      expect(isActive(agent({ state }))).toBe(true)
    }

    for (const state of ['idle', 'completed', 'failed', 'killed'] as const) {
      expect(isActive(agent({ state }))).toBe(false)
    }
  })
})

describe('finishedAt', () => {
  test('an ended agent finished when its end was learned of, else at its end, else at its last activity', () => {
    const ended = { state: 'completed', lastActivityAt: 1500 } as const

    expect(finishedAt(agent({ ...ended, endedAt: 2000, endSeenAt: 3000 }))).toBe(3000)
    expect(finishedAt(agent({ ...ended, endedAt: 2000 }))).toBe(2000)
    expect(finishedAt(agent(ended))).toBe(1500)
  })

  test('one that rests between turns finished its latest turn', () => {
    expect(finishedAt(agent({ state: 'idle', turnEndedAt: 2500 }))).toBe(2500)
    expect(finishedAt(agent({ state: 'idle' }))).toBe(undefined)
  })

  test('one at work has finished nothing', () => {
    for (const state of ['pending', 'running', 'waiting'] as const) {
      expect(finishedAt(agent({ state, turnEndedAt: 2500 }))).toBe(undefined)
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

  test('an id too long to show is still an id', () => {
    const id = '550e8400e29b41d4a716446655440000ffff'

    // Cut to 28 characters it ends in an ellipsis, which no id does.
    expect(nameAgents([agent({ id, name: id })]).get(id)).toBe('Scan the dependencies')
    expect(nameAgents([agent({ name: `agent-${id}` })]).get('a1b2c3d4e5f60718')).toBe('Scan the dependencies')
  })
})

describe('agentNames', () => {
  const whole = 'Summarize README in two sentences'
  const shown = 'Summarize README in two sen\u2026'
  const alike = 'Summarize README in two sentimental ways'

  /** What agents with these tasks are called, in the order they started. */
  function called(...tasks: string[]) {
    const agents = tasks.map((description, index) => agent({ id: `id-${index}`, description, startedAt: index }))
    const names = agentNames([...agents].reverse())

    return agents.map(({ id }) => names.get(id))
  }

  test('a name that is shown whole has no other spelling', () => {
    expect(called('Scan the dependencies', 'scout', 'scout')).toEqual([
      { name: 'Scan the dependencies', full: [] },
      { name: 'scout', full: [] },
      { name: 'scout #2', full: [] },
    ])
  })

  test('a longer one is cut on screen, and whole in full', () => {
    expect(called(whole)).toEqual([{ name: shown, full: [whole] }])
  })

  test('twins carry the same number in both', () => {
    expect(called(whole, whole)).toEqual([
      { name: shown, full: [whole] },
      { name: `${shown} #2`, full: [`${whole} #2`] },
    ])
  })

  test('names that only look alike once cut count without the number too', () => {
    expect(called(whole, alike, whole, alike)).toEqual([
      { name: shown, full: [whole] },
      { name: `${shown} #2`, full: [`${alike} #2`, alike] },
      { name: `${shown} #3`, full: [`${whole} #3`] },
      { name: `${shown} #4`, full: [`${alike} #4`, alike] },
    ])
  })

  test('an agent really called "scout #2" keeps that name in full when another is shown under it', () => {
    expect(called('scout', 'scout', 'scout #2')).toEqual([
      { name: 'scout', full: [] },
      { name: 'scout #2', full: [] },
      { name: 'scout #2 #2', full: ['scout #2'] },
    ])
  })

  test('shows the same names as nameAgents', () => {
    const agents = [whole, alike, 'scout', 'scout', 'On track'].map((description, index) =>
      agent({ id: `id-${index}`, description, startedAt: 1000 - index }),
    )

    const shownNames = nameAgents(agents)

    for (const [id, names] of agentNames(agents)) {
      expect(names.name).toBe(shownNames.get(id))
    }

    expect(agentNames(agents).size).toBe(5)
  })
})
