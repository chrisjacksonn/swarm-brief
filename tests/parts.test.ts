import { describe, expect, test } from 'claude-code/testing'

import type { Agent } from '../types'

import { nameAgents } from '../hooks/agents'
import { placeAgents } from '../hooks/parts'
import type { Place } from '../hooks/parts'

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'a1b2c3d4e5f60718',
    description: '',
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

/** Agents with these names, in the order they started. */
function named(...names: string[]): Agent[] {
  return names.map((name, index) => agent({ id: `id-${index}`, name, startedAt: index }))
}

/** Where agents with these names are placed, in the same order. */
function placed(...names: string[]): Place[] {
  const agents = named(...names)
  const places = placeAgents([...agents].reverse())

  return agents.map(({ id }) => places.get(id) ?? { key: '', part: 'missing', step: 'missing' })
}

/** The part and the step on screen of each, as `mysql: attack 2`. */
function shown(...names: string[]): string[] {
  return placed(...names).map(({ part, step }) => (step === '' ? part : `${part}: ${step}`))
}

describe('placeAgents: the step and the part of a name', () => {
  // Each beside a twin, since a name only splits for sure when its part is shared.
  const cases: [string, string][] = [
    ['attack targets/mysql (2)', 'mysql: attack 2'],
    ['fix targets/mysql (2)', 'mysql: fix 2'],
    ['build targets/mysql', 'mysql: build'],
    ['mysql-fix', 'mysql: fix'],
    ['fix-mysql-2', 'mysql: fix 2'],
    ['mysql_attack_12', 'mysql: attack 12'],
    ['auth-reviewer', 'auth: review'],
    ['mysql fix', 'mysql: fix'],
    ['build checker', 'checker: build'],
    ['Review auth tests', 'auth: review tests'],
    ['Fix login bug', 'login: fix bug'],
    ['Explore the tracker limits', 'tracker limits: explore'],
    ['Write tests for the parser', 'parser: write tests'],
    ['Review the code changes in the auth module', 'auth: review code changes'],
    ['Review of auth', 'auth: review'],
    ['Implement phase 2 of checkout', 'checkout: implement phase 2'],
    ['Fix and verify login', 'login: fix and verify'],
    ['Clean up the tracker', 'tracker: clean up'],
    ['re-check targets/mysql', 'mysql: re-check'],
    ['Fix the TLS race in targets/mysql', 'mysql: fix TLS race'],
    ['Fix hooks/parts.ts tests', 'parts.ts: fix tests'],
    ['Fix src/api/index.ts', 'api/index.ts: fix'],
    ['Fix login (mobile)', 'login (mobile): fix'],
    ['fix(auth): tokens', 'auth: tokens: fix'],
    ['Fix "login page"', 'login: fix page'],
    ["Fix 'login' form", 'login form: fix'],
    ['\u{1f525} fix login \u{1f680}', 'login: fix'],
    ['Fix issue #42', 'issue #42: fix'],
    ['build-phase-2', 'phase-2: build'],
    ['fix CI/CD', 'CI/CD: fix'],
    ['Fix c++', 'c++: fix'],
  ]

  for (const [name, expected] of cases) {
    test(`${name} is ${expected}`, () => {
      expect(shown(name, name)[0]).toBe(expected)
    })
  }

  const whole = [
    'go-drivers',
    'reviewer',
    'code-reviewer',
    'mysql',
    'fix',
    'fix-2',
    'Fix it',
    'Fix tests',
    'Fix 42',
    'fix-worker-1',
    'team-a-fix',
    // A step at both ends: never split by the first one.
    'lint-fixer',
    'test-runner',
    'build-fixer',
    'build-cache-fix',
    'Verify login fix',
    'Check if it works',
    'Needs review',
    'Quick fix',
    'tests, code',
    '\u{1f680}',
    '???',
  ]

  for (const name of whole) {
    test(`${name} does not split, not even beside a twin or another agent with its step`, () => {
      expect(shown(name, name, 'Fix checkout', 'Fix search')[0]).toBe(name)
    })
  }

  test('an agent without a name is known by its task', () => {
    const tasks = ['Fix login bug', 'Fix search'].map((description, index) =>
      agent({ id: `id-${index}`, name: undefined, description }),
    )

    expect(placeAgents(tasks).get('id-0')).toEqual({ key: 'login', part: 'login', step: 'fix bug' })
  })
})

describe('placeAgents: an agent alone on its part', () => {
  test('keeps the name it has in the list of Claude Code', () => {
    const names = ['dep-scan', 'bundle-audit', 'auth-refactor', 'lint-fixer', 'fix-mysql', 'Review of billing', 'go-drivers']

    expect(shown(...names)).toEqual(names)
    expect(shown('Fix login bug')).toEqual(['Fix login bug'])
    expect(shown('attack targets/mysql (2)')).toEqual(['attack targets/mysq\u2026'])
  })

  test('is called what nameAgents calls it', () => {
    const agents = named('dep-scan', 'scout', 'scout', 'scout #2', 'Fix tests', 'Fix tests', 'On track', 'mysql')
    const names = nameAgents(agents)

    for (const [id, place] of placeAgents(agents)) {
      expect(place).toEqual({ key: place.key, part: names.get(id) ?? '', step: '' })
    }
  })

  test('is split when its name opens with a step that another agent does on another part', () => {
    expect(shown('build crosscheck', 'build aurora')).toEqual(['crosscheck: build', 'aurora: build'])
    expect(shown('attack targets/mysql (2)', 'attack targets/aurora')).toEqual(['mysql: attack 2', 'aurora: attack'])
  })

  test('is not split for another step, nor for the same step on no part of its own', () => {
    expect(shown('build crosscheck', 'attack aurora')).toEqual(['build crosscheck', 'attack aurora'])
    expect(shown('build crosscheck', 'build', 'Build it', 'build-2')[0]).toBe('build crosscheck')
  })

  test('is not split when the step is joined to the rest, or stands at the end', () => {
    const names = ['mysql-fix', 'fix-aurora', 'search fix', 'Fix checkout']

    expect(shown(...names)).toEqual(['mysql-fix', 'fix-aurora', 'search fix', 'checkout: fix'])
  })

  test('is split once another agent joins its part, under the same key', () => {
    const [first] = placed('mysql-fix')
    const [then, joined] = placed('mysql-fix', 'attack mysql')

    expect(first?.part).toBe('mysql-fix')
    expect(then).toEqual({ key: first?.key ?? '', part: 'mysql', step: 'fix' })
    expect(joined).toEqual({ key: first?.key ?? '', part: 'mysql', step: 'attack' })
  })
})

describe('placeAgents: agents that share a part', () => {
  const together: string[][] = [
    ['build targets/mysql', 'attack targets/mysql (1)', 'fix targets/mysql (2)', 'Fix race in targets/mysql'],
    ['fix-mysql-2', 'mysql-attack', 'Review mysql tests', 'Fix MySQL', 'mysql-reviewer'],
    ['Fix login bug', 'Review the login page', 'Write tests for login', 'Verify login'],
    ['fix-go-drivers', 'Review go drivers', 'Check the go-drivers docs'],
    ['Fix issue 42', 'Review issue #42'],
    ['Implement phase 2', 'phase-2-review', 'fix-phase-2'],
  ]

  for (const names of together) {
    test(names.join(', '), () => {
      const places = placed(...names)

      expect(new Set(places.map(({ key }) => key)).size).toBe(1)
      expect(new Set(places.map(({ part }) => part)).size).toBe(1)
      expect(new Set(places.map(({ step }) => step)).size).toBe(names.length)
    })
  }
})

describe('placeAgents: agents that must not share a part', () => {
  const apart: string[][] = [
    // General words pull nobody together.
    ['Fix tests', 'Fix tests', 'Review tests', 'Write unit tests', 'Run the test suite'],
    ['Fix bug', 'Fix the bugs', 'Fix bug #2', 'fix-bug-3', 'Fix bug 4'],
    ['Review code', 'code-review', 'code-reviewer', 'Review the code changes', 'Review all changes'],
    ['Update docs', 'Write docs', 'Review the docs', 'Update the project docs'],
    ['Explore the repo', 'Explore the codebase', 'Scan the project files', 'Build the app', 'Fix the app'],
    ['Fix it', 'Check it', 'Fix this', 'Fix everything', 'Fix the remaining issues', 'Address review comments'],
    ['security-review', 'security-audit', 'final-review', 'final-check', 'quick-fix', 'bug-fix'],
    ['fix-1', 'fix-2', 'review-1', 'fix', 'fix'],
    ['Fix tests/docs', 'Review tests/docs'],
    // Neither do names that say who it is, and not what for.
    ['reviewer', 'reviewer', 'scout', 'scout', 'scout #2', 'Explore agent', 'Explore agent'],
    ['worker-1', 'worker-2', 'fix-worker-1', 'review-worker-1'],
    ['go-drivers', 'go-drivers', 'api-docs', 'api-docs'],
    // Names that are alike, and mean something else.
    ['fix login', 'fix logout', 'fix login-form', 'fix login and signup', 'fix login and tests', 'fix logins'],
    ['fix mysql', 'fix mysql2', 'fix mysql-proxy', 'fix targets/mysql', 'fix targets/mysql-proxy', 'fix drivers/mysql'],
    ['fix c', 'fix c++', 'fix c#', 'fix node', 'fix node.js', 'fix .node'],
    ['fix api/users', 'fix web/users', 'fix users', 'fix api', 'fix web/api/users'],
    ['Fix src/a/index.ts', 'Fix src/b/index.ts', 'Fix index.ts', 'Fix src/a/index.tsx'],
    ['Port login to web', 'Port login to mobile', 'Port mobile to login', 'Fix the login flow in checkout', 'Fix checkout'],
    ['Copy lib/util to checkout', 'Port lib/util to checkout', 'Fix lib/util', 'Compare lib/util with lib/old'],
    ['build cache fix', 'cache fix', 'test-runner', 'test-runner', 'lint-fixer', 'build-fixer', 'fix-runner'],
    ['Check if login works', 'Fix login', 'Explain why login is slow', 'Test with login'],
    // A number that names the thing itself is no second try.
    ['Implement phase 1', 'Implement phase 2', 'build-phase-3', 'build-phase-4'],
    ['Fix issue 42', 'Fix issue 43', 'Fix issue #4', 'Review PR 42', 'Fix #42'],
    ['Review chapter 1', 'Review chapter 2', 'Review chapter (3)', 'review-chapter-4'],
    ['Fix login 2', 'Fix login 3', 'Test shard 1/2', 'Test shard 2/2'],
    // An id is no part.
    ['Fix a1b2c3d4e5f60718', 'Review a1b2c3d4e5f60718', 'fix-0f3a9c21bb', 'review-0f3a9c21bb'],
    ['team-a-fix', 'team-b-fix', 'team-a-review', 'attack a', 'fix a'],
  ]

  for (const names of apart) {
    test(names.join(', '), () => {
      const places = placed(...names)

      expect(new Set(places.map(({ key }) => key)).size).toBe(names.length)
      // Nor do any two of them look alike on screen.
      expect(new Set(places.map(({ part }) => part.toLowerCase())).size).toBe(names.length)
    })
  }

  test('long names that differ only at the end, past where a name is cut', () => {
    const long = `Fix ${'the login of the shop '.repeat(12)}`
    const places = placed(`${long}one`, `${long}two`)

    expect(places[0]?.key).not.toBe(places[1]?.key)
  })

  test('agents that are known by their type alone', () => {
    const nameless = [1, 2].map(n => agent({ id: `id-${n}`, name: '', type: 'test-runner', startedAt: n }))
    const places = placeAgents(nameless)

    expect(places.get('id-1')).toEqual({ key: '#id-1', part: 'test-runner agent', step: '' })
    expect(places.get('id-2')).toEqual({ key: '#id-2', part: 'test-runner agent #2', step: '' })
  })

  test('an agent whose id is the name of a part', () => {
    const places = placeAgents([agent({ id: 'mysql', name: 'scout' }), agent({ id: 'other', name: 'fix mysql' })])

    expect(places.get('mysql')?.key).not.toBe(places.get('other')?.key)
  })
})

describe('placeAgents: the key', () => {
  test('stays the same whoever else is there, and whatever state the agent is in', () => {
    const names = ['fix api/users', 'fix-mysql-2', 'Review auth tests', 'scout', 'Fix tests', 'reviewer', 'dep-scan']
    const others = named('fix web/users', 'attack targets/mysql', 'mysql', 'scout', 'Fix auth', 'fix dep').map(other =>
      agent({ ...other, id: `other-${other.id}`, startedAt: -1 }),
    )

    for (const one of named(...names)) {
      const alone = placeAgents([one]).get(one.id)?.key
      const ended = { ...one, state: 'completed', endedAt: 9000, answer: 'Done' } as const

      expect(typeof alone).toBe('string')
      expect(placeAgents([...others, one]).get(one.id)?.key).toBe(alone)
      expect(placeAgents([ended, ...others]).get(one.id)?.key).toBe(alone)
    }
  })
})

describe('placeAgents: the steps of a part', () => {
  test('the same step twice is numbered in the order the agents started', () => {
    expect(shown('fix-login', 'Fix login', 'login-fix')).toEqual(['login: fix', 'login: fix 2', 'login: fix 3'])
  })

  test('two that started at once are told apart by their ids, whatever the order they come in', () => {
    const twins = ['b', 'a'].map(id => agent({ id, name: 'fix-login' }))

    for (const agents of [twins, [...twins].reverse()]) {
      const places = placeAgents(agents)

      expect(places.get('a')?.step).toBe('fix')
      expect(places.get('b')?.step).toBe('fix 2')
    }
  })

  test('a number an agent has in its own name is not given to another', () => {
    expect(shown('fix-login', 'fix-login', 'fix-login-2', 'fix-login-2')).toEqual([
      'login: fix',
      'login: fix 3',
      'login: fix 2',
      'login: fix 4',
    ])
  })

  test('steps that only look alike once cut are told apart too', () => {
    const steps = placed(
      'Fix the race of readers and writers in targets/mysql',
      'Fix the race of readers and closers in targets/mysql',
    ).map(({ step }) => step)

    expect(steps).toEqual(['fix race of readers\u2026', 'fix race of readers\u2026 2'])
  })
})

describe('placeAgents: the part on screen', () => {
  test('paths that end alike show as much as tells them apart', () => {
    expect(shown('fix api/users', 'fix web/users', 'fix src/login')).toEqual(['api/users: fix', 'web/users: fix', 'login: fix'])
    expect(shown('fix a/api/users', 'fix b/api/users')).toEqual(['a/api/users: fix', 'b/api/users: fix'])
    expect(shown('fix targets/mysql', 'fix mysql')).toEqual(['targets/mysql: fix', 'mysql: fix'])
    // The one that is only called mysql keeps its name, too.
    expect(shown('mysql', 'fix targets/mysql', 'attack targets/mysql')).toEqual([
      'mysql',
      'targets/mysql: fix',
      'targets/mysql: attack',
    ])
  })

  test('a part is at most 20 characters, and says in full what was cut', () => {
    const places = placed(
      'Explore the connection pool limits of postgres',
      'Explore the connection pool limits of redis',
      'pane, UI and commands API',
      'a-very-long-name-that-says-nothing',
      'a-very-long-name-that-says-nothing',
      'x'.repeat(150),
      'scout',
    )

    for (const { part } of places) {
      expect(Array.from(part).length).toBeLessThanOrEqual(20)
    }

    expect(places.map(({ part }) => part)).toEqual([
      'connection pool lim\u2026',
      'connection pool\u2026 #2',
      'pane, UI and comman\u2026',
      'a-very-long-name-th\u2026',
      'a-very-long-name\u2026 #2',
      `${'x'.repeat(19)}\u2026`,
      'scout',
    ])
    expect(places.map(({ fullPart }) => fullPart)).toEqual([
      'connection pool limits of postgres',
      'connection pool limits of redis',
      'pane, UI and commands API',
      'a-very-long-name-that-says-nothing',
      'a-very-long-name-that-says-nothing',
      'x'.repeat(150),
      undefined,
    ])
    expect('fullPart' in (places[6] ?? {})).toBe(false)
  })
})

describe('placeAgents: ids and odd input', () => {
  const id = 'a1b2c3d4e5f60718'

  test('an id is never shown: the task is, else the kind of agent', () => {
    const cases: [Partial<Agent>, string][] = [
      [{ name: id, description: 'Scan it all' }, 'Scan it all'],
      [{ name: 'agent-0f3a9c21bb', description: 'Fix login' }, 'Fix login'],
      [{ name: id, type: 'Explore' }, 'Explore agent'],
      [{ name: '', description: id, type: 'Explore' }, 'Explore agent'],
      [{ description: 'agent-0f3a9c21bb', type: 'Explore' }, 'Explore agent'],
      [{ name: `agent-${'0f3a9c21'.repeat(8)}`, type: 'Plan' }, 'Plan agent'],
      [{ name: '', description: '', type: '' }, 'unnamed agent'],
    ]

    for (const [over, part] of cases) {
      expect(placeAgents([agent(over)]).get(id)?.part).toBe(part)
    }
  })

  test('no agents, no places', () => {
    expect(placeAgents([]).size).toBe(0)
  })

  test('nothing makes it throw, and every agent has a place', () => {
    const odd = [
      '', ' ', '-', '--', '(', ')', '()', '(2)', '#2', '/', '//', 'fix /', 'fix //', 'fix ()', 'fix (login', 'fix login)',
      'fix -', 'fix the', 'the', 'and', 'fix and', 'fix and fix', 'fix of', 'of', 'review of', 'fix up', 're-', 're-re-',
      'fix ./', 'fix ../..', 'fix https://example.com/a/b/12', 'fix \u001b[31mlogin', '\u200b', '\ud83d', 'fix \ud83d',
      '\u4fee\u6b63 login', '__proto__', 'constructor', 'fix constructor', 'fix __proto__', `fix ${')'.repeat(90)}`,
      '-'.repeat(200), '/'.repeat(200), '('.repeat(200), `${'re-'.repeat(60)}x`, 'fix '.repeat(24), 'a/'.repeat(48),
    ]
    const agents = [
      ...named(...odd, ...odd),
      agent({ id: 'number', name: 7 as unknown as string }),
      agent({ id: 'null', name: null as unknown as string, description: undefined as unknown as string }),
      agent({ id: 'nan', startedAt: Number.NaN }),
    ]
    const places = placeAgents(agents)

    expect(places.size).toBe(agents.length)

    for (const { key, part, step } of places.values()) {
      expect(key).not.toBe('')
      expect(part.trim()).not.toBe('')
      expect(Array.from(part).length).toBeLessThanOrEqual(20)
      expect(step).toBe(step.trim())
    }
  })

  test('leaves the agents as they were', () => {
    const agents = named('fix-login', 'attack targets/mysql (2)').reverse()
    const before = JSON.stringify(agents)

    placeAgents(agents)

    expect(JSON.stringify(agents)).toBe(before)
  })
})

describe('placeAgents: speed', () => {
  /** The quickest of seven runs, in milliseconds: the least a busy machine adds to. */
  function quickest(agents: readonly Agent[]): number {
    const runs = [1, 2, 3, 4, 5, 6, 7].map(() => {
      const start = performance.now()

      placeAgents(agents)

      return performance.now() - start
    })

    return Math.min(...runs)
  }

  // Names that look alike are the hard case: every one has to be told apart.
  const shapes: [string, (n: number) => string][] = [
    ['sentences', n => `Fix ${n} ${'of the login and '.repeat(12)}`.slice(0, 200)],
    ['sentences short enough to split', n => `Fix ${n} ${'of the login and '.repeat(12)}`.slice(0, 99)],
    ['one long word', n => `fix-${n}-${'abc-'.repeat(50)}`.slice(0, 200)],
    ['the same text', () => 'x'.repeat(200)],
    ['the same part', () => 'attack targets/mysql'],
    ['paths that end alike', n => `fix ${n}/${'a/'.repeat(40)}users`],
    ['brackets', () => `fix ${')]}'.repeat(65)}`],
  ]

  for (const [what, name] of shapes) {
    test(`500 agents, ${what}`, () => {
      const few = quickest(named(...Array.from({ length: 50 }, (_, index) => name(index))))
      const many = quickest(named(...Array.from({ length: 500 }, (_, index) => name(index))))

      // Far more than it takes, for a machine with much else to do.
      expect(many).toBeLessThan(500)
      // Ten times the agents take tens of times as long at most, not a hundred.
      expect(many).toBeLessThan(80 * Math.max(0.5, few))
    })
  }
})
