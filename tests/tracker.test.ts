import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Call, CallNote, Limits, Listed, SpawnNote, Tracker, TurnEndNote } from '../types'

import {
  activeCount,
  type CallAnswer,
  createTracker,
  askAtAGlance,
  describeAsk,
  describeCall,
  noteAlive,
  noteAsk,
  noteCallAllowed,
  noteCallEnd,
  noteCallStart,
  noteSpawn,
  noteTurnEnd,
  skipTime,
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
  maxOutputTokens: 700,
  modelTimeoutSeconds: 45,
  popupSeconds: 15,
  alertMinutes: 5,
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
// Any moment will do: the tracker is always told the time.
const T0 = 1_750_000_000_000
// How long a swarm must have been over before a new agent starts the next one.
const IDLE = LIMITS.newSwarmAfterIdleMinutes * MINUTE

const DONE: TurnEndNote = { answer: 'All done.', reason: 'answer' }

function spawn(over: Partial<SpawnNote> = {}): SpawnNote {
  return {
    agentId: 'a1',
    description: 'Scan the dependencies',
    type: 'general-purpose',
    prompt: 'List every dependency and flag the outdated ones.',
    isWorkflow: false,
    isResume: false,
    ...over,
  }
}

function listed(over: Partial<Listed> = {}): Listed {
  return {
    id: 'a1',
    description: 'Scan the dependencies',
    type: 'general-purpose',
    status: 'running',
    cwd: '/repo',
    label: 'Scan the dependencies',
    startTime: T0,
    tokenCount: 0,
    ...over,
  }
}

function call(id: string, tool: string, input: Record<string, unknown> = {}): CallNote {
  return { id, tool, input }
}

function bash(command: string, id = 'call-1'): CallNote {
  return call(id, 'Bash', { command })
}

function edit(path: string, id = 'call-1'): CallNote {
  return call(id, 'Edit', { file_path: path, old_string: 'before', new_string: 'after' })
}

/** A tracker that heard one agent spawn at T0. */
function spawned(over: Partial<SpawnNote> = {}): Tracker {
  const t = createTracker()

  noteSpawn(t, spawn(over), LIMITS, T0)

  return t
}

/** A tracker that read these entries from the agent list at T0. */
function synced(...entries: Listed[]): Tracker {
  const t = createTracker()

  syncList(t, entries, LIMITS, T0)

  return t
}

/** The record of an agent the test expects to be there. */
function agentOf(t: Tracker, id = 'a1'): Agent {
  const agent = t.agents.get(id)

  if (agent === undefined) {
    throw new Error(`the tracker holds no agent ${id}`)
  }

  return agent
}

function ids(items: readonly { id: string }[]): string[] {
  return items.map(item => item.id)
}

describe('createTracker', () => {
  test('starts with no agent, in a first swarm that has not ended', () => {
    const t = createTracker()

    expect(t.agents.size).toBe(0)
    expect(t.swarm).toBe(1)
    expect(t.swarmEndedAt).toBeNull()
    expect(activeCount(t)).toBe(0)
    expect(swarmAgents(t)).toEqual([])
  })
})

describe('noteSpawn', () => {
  test('creates a running agent that no list has shown', () => {
    const t = createTracker()

    noteSpawn(t, spawn({ name: 'dep-scan', parentId: 'lead', cwd: '/repo' }), LIMITS, T0)

    expect(agentOf(t)).toEqual({
      id: 'a1',
      name: 'dep-scan',
      description: 'Scan the dependencies',
      type: 'general-purpose',
      parentId: 'lead',
      cwd: '/repo',
      prompt: 'List every dependency and flag the outdated ones.',
      isListed: false,
      isWorkflow: false,
      state: 'running',
      startedAt: T0,
      // No `metAt`: it was heard from its first moment.
      lastActivityAt: T0,
      tokenCount: 0,
      running: [],
      recent: [],
      edited: {},
      asks: [],
      swarm: 1,
    })
    expect(activeCount(t)).toBe(1)
  })

  test('an agent the list showed just before its spawn was heard counts as heard from the start', () => {
    const t = synced(listed())

    expect(agentOf(t).metAt).toBe(T0)

    noteSpawn(t, spawn(), LIMITS, T0 + SECOND)

    expect(Object.keys(agentOf(t))).not.toContain('metAt')
  })

  test('a resume does not count as hearing an agent from the start', () => {
    const t = synced(listed())

    noteSpawn(t, spawn({ isResume: true, prompt: '', description: '' }), LIMITS, T0 + SECOND)

    expect(agentOf(t).metAt).toBe(T0)
  })

  test('leaves out what the spawn does not tell', () => {
    const keys = Object.keys(agentOf(spawned({ prompt: '' })))

    for (const key of ['name', 'parentId', 'cwd', 'prompt', 'label', 'endedAt', 'endReason', 'answer']) {
      expect(keys).not.toContain(key)
    }
  })

  test('marks a workflow agent', () => {
    const agent = agentOf(spawned({ isWorkflow: true }))

    expect(agent.isWorkflow).toBe(true)
    expect(agent.isListed).toBe(false)
    expect(agent.state).toBe('running')
  })

  test('wakes an agent that had ended', () => {
    const t = spawned()

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)

    expect(agentOf(t).state).toBe('completed')

    noteSpawn(t, spawn({ isResume: true, prompt: 'One more thing.' }), LIMITS, T0 + 5 * MINUTE)

    const agent = agentOf(t)

    expect(agent.state).toBe('running')
    expect(agent.lastActivityAt).toBe(T0 + 5 * MINUTE)
    expect(agent.startedAt).toBe(T0)
    expect(agent.prompt).toBe('One more thing.')
    expect(Object.keys(agent)).not.toContain('endedAt')
    expect(Object.keys(agent)).not.toContain('endReason')
    expect(Object.keys(agent)).not.toContain('answer')
    expect(t.agents.size).toBe(1)
    expect(t.swarmEndedAt).toBeNull()
  })

  test('adds to an agent the list showed first, and an empty field erases nothing', () => {
    const t = synced(listed({ name: 'dep-scan' }))
    const again = spawn({ description: '', prompt: 'The full task text.', isWorkflow: true })

    noteSpawn(t, again, LIMITS, T0 + SECOND)

    const agent = agentOf(t)

    expect(agent.description).toBe('Scan the dependencies')
    expect(agent.name).toBe('dep-scan')
    expect(agent.prompt).toBe('The full task text.')
    expect(agent.isWorkflow).toBe(true)
    expect(agent.isListed).toBe(true)
    // It was running already, so the spawn is no news of activity.
    expect(agent.lastActivityAt).toBe(T0)
    expect(t.agents.size).toBe(1)
  })
})

describe('an agent nobody announced', () => {
  function hearGhost(t: Tracker, now: number): void {
    noteCallStart(t, 'ghost', bash('ls'), now)
    noteAsk(t, 'ghost', bash('ls'), now)
    noteCallAllowed(t, 'ghost', 'call-1', now)
    noteCallEnd(t, 'ghost', 'call-1', false, now)
    noteTurnEnd(t, 'ghost', DONE, now)
  }

  test('is not created by its calls, its asks or the end of its turn', () => {
    const t = createTracker()

    hearGhost(t, T0)

    expect(t.agents.size).toBe(0)
    expect(t.swarm).toBe(1)
    expect(t.swarmEndedAt).toBeNull()
  })

  test('changes nothing about the agents that are known', () => {
    const t = spawned()
    const before = JSON.stringify(agentOf(t))

    hearGhost(t, T0 + MINUTE)

    expect(JSON.stringify(agentOf(t))).toBe(before)
    expect(t.agents.size).toBe(1)
  })
})

describe('tool calls', () => {
  test('a call is in flight until its end, then kept as finished', () => {
    const t = spawned()
    const started = {
      id: 'call-1',
      tool: 'Bash',
      sig: 'Bash "npm test"',
      summary: 'npm test',
      startedAt: T0 + SECOND,
    }

    noteCallStart(t, 'a1', bash('npm test'), T0 + SECOND)

    expect(agentOf(t).running).toEqual([started])
    expect(agentOf(t).recent).toEqual([])
    expect(agentOf(t).lastActivityAt).toBe(T0 + SECOND)

    noteCallEnd(t, 'a1', 'call-1', false, T0 + 9 * SECOND)

    expect(agentOf(t).running).toEqual([])
    expect(agentOf(t).recent).toEqual([{ ...started, endedAt: T0 + 9 * SECOND, failed: false }])
    expect(agentOf(t).lastActivityAt).toBe(T0 + 9 * SECOND)
  })

  test('a call that errored or was refused is kept as failed', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('npm test'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'call-1', true, T0 + 2 * SECOND)

    expect(agentOf(t).recent[0]?.failed).toBe(true)
    expect(agentOf(t).recent[0]?.endedAt).toBe(T0 + 2 * SECOND)
  })

  test('a second start with the same id is ignored', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('npm test'), T0 + SECOND)
    noteCallStart(t, 'a1', bash('npm test'), T0 + 5 * SECOND)

    expect(agentOf(t).running).toHaveLength(1)
    expect(agentOf(t).running[0]?.startedAt).toBe(T0 + SECOND)
    expect(agentOf(t).lastActivityAt).toBe(T0 + SECOND)
  })

  test('calls in flight together end one by one, in any order', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('npm test', 'first'), T0 + SECOND)
    noteCallStart(t, 'a1', bash('npm run lint', 'second'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'second', false, T0 + 3 * SECOND)

    expect(ids(agentOf(t).running)).toEqual(['first'])
    expect(ids(agentOf(t).recent)).toEqual(['second'])

    noteCallEnd(t, 'a1', 'first', true, T0 + 4 * SECOND)

    expect(agentOf(t).running).toEqual([])
    expect(ids(agentOf(t).recent)).toEqual(['second', 'first'])
  })

  test('an end nobody saw start is activity and nothing more', () => {
    const t = spawned()

    noteCallEnd(t, 'a1', 'never-started', false, T0 + MINUTE)

    expect(agentOf(t).running).toEqual([])
    expect(agentOf(t).recent).toEqual([])
    expect(agentOf(t).lastActivityAt).toBe(T0 + MINUTE)
  })

  test('only the newest 60 finished calls are kept', () => {
    const t = spawned()

    for (let i = 1; i <= 75; i += 1) {
      noteCallStart(t, 'a1', bash(`echo ${i}`, `call-${i}`), T0 + i * SECOND)
      noteCallEnd(t, 'a1', `call-${i}`, false, T0 + i * SECOND + 500)
    }

    const recent = agentOf(t).recent

    expect(recent).toHaveLength(60)
    expect(recent[0]?.id).toBe('call-16')
    expect(recent[59]?.id).toBe('call-75')
  })

  test('a call proves an agent that had ended alive again, on a turn that has no answer yet', () => {
    const t = spawned()

    noteTurnEnd(t, 'a1', { answer: 'First pass done.', reason: 'answer' }, T0 + MINUTE)

    expect(t.swarmEndedAt).toBe(T0 + MINUTE)

    noteCallStart(t, 'a1', bash('npm test'), T0 + 2 * MINUTE)

    const agent = agentOf(t)

    expect(agent.state).toBe('running')
    expect(agent.running).toHaveLength(1)

    for (const key of ['answer', 'endedAt', 'endReason', 'turnEndedAt']) {
      expect(Object.keys(agent)).not.toContain(key)
    }

    expect(t.swarmEndedAt).toBeNull()
  })
})

describe('what came back of a call', () => {
  /** The record of one call that ended with this answer. */
  function ended(note: CallNote, answer?: CallAnswer, failed = false): Call {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', note, T0 + SECOND)
    noteCallEnd(t, 'a1', note.id, failed, T0 + 2 * SECOND, answer)

    const made = agentOf(t).recent[0]

    if (made === undefined) {
      throw new Error('the tracker kept no call')
    }

    return made
  }

  const resultOf = (note: CallNote, answer?: CallAnswer, failed = false): string | undefined =>
    ended(note, answer, failed).result
  const read = call('r1', 'Read', { file_path: '/repo/a.ts' })

  test('is kept as a short fingerprint, never as text', () => {
    const secret = 'the password is hunter2 '
    const made = ended(bash('cat notes'), { text: secret.repeat(10_000) })

    expect(made.result?.length).toBeLessThan(24)
    expect(JSON.stringify(made)).not.toContain('hunter2')
  })

  test('the same text gives the same result, another text another one', () => {
    expect(resultOf(read, { text: 'one' })).toBe(resultOf(read, { text: 'one' }))
    expect(resultOf(read, { text: 'one' })).not.toBe(resultOf(read, { text: 'two' }))
  })

  test('a long text is told apart by its start, its end and its length', () => {
    const body = 'x'.repeat(200_000)
    const long = resultOf(read, { text: body })

    expect(resultOf(read, { text: body })).toBe(long)
    expect(resultOf(read, { text: `y${body.slice(1)}` })).not.toBe(long)
    expect(resultOf(read, { text: `${body.slice(1)}y` })).not.toBe(long)
    expect(resultOf(read, { text: `${body}x` })).not.toBe(long)
  })

  test('a very large answer costs no more than a long one', () => {
    const t = spawned()
    const text = '12.5s 2026-12-27T15:20:33Z '.repeat(1_000_000)
    const began = performance.now()

    for (let i = 0; i < 20; i += 1) {
      noteCallStart(t, 'a1', bash('cat big', `c${i}`), T0 + i)
      noteCallEnd(t, 'a1', `c${i}`, false, T0 + i, { text })
    }

    // Reading all 27 million characters 20 times would take far longer.
    expect(performance.now() - began).toBeLessThan(500)
  })

  test('what a command prints is the same whenever it ran and however long it took', () => {
    const first = 'ok 12 tests in 1.24s (setup 350 ms) at 2026-12-27T15:20:33.120Z, 15:20:33'
    const later = 'ok 12 tests in 12.9s (setup 41 ms) at 2026-12-28T01:02:03.004Z, 01:02:03'

    expect(resultOf(bash('npm test'), { text: first })).toBe(resultOf(bash('npm test'), { text: later }))
    expect(resultOf(bash('npm test'), { text: first })).not.toBe(
      resultOf(bash('npm test'), { text: first.replace('12 tests', '11 tests') }),
    )
    expect(resultOf(bash('node --test'), { text: '# pass 3\n# duration_ms 45.123' })).toBe(
      resultOf(bash('node --test'), { text: '# pass 3\n# duration_ms 1207.4' }),
    )
  })

  test('a time in a file is part of the file', () => {
    expect(resultOf(read, { text: 'timeout: 5s' })).not.toBe(resultOf(read, { text: 'timeout: 9s' }))
  })

  test('why a call was refused is its result', () => {
    const refused = resultOf(bash('rm -rf /'), { deny: 'not allowed' }, true)

    expect(refused).toBeDefined()
    expect(refused).toBe(resultOf(bash('rm -rf /'), { deny: 'not allowed' }, true))
  })

  test('is not known without an answer, or where the text is not all of it', () => {
    expect(resultOf(read)).toBeUndefined()
    expect(resultOf(read, { result: { type: 'text' } })).toBeUndefined()
    expect(resultOf(read, { text: '' })).toBeUndefined()
    expect(resultOf(read, { text: 'a picture', result: { type: 'image', file: {} } })).toBeUndefined()
    expect(resultOf(bash('cat a.png'), { text: '', result: { stdout: '', isImage: true } })).toBeUndefined()
    expect(
      resultOf(call('m1', 'mcp__figma__shot', {}), {
        text: 'here it is',
        result: { content: [{ type: 'text', text: 'here it is' }, { type: 'image', data: 'AAAA' }], isError: false },
      }),
    ).toBeUndefined()
    // A command that says nothing has said so.
    expect(resultOf(bash('touch a'), { text: '' })).toBeDefined()
  })

  test('an odd answer is one that is not known, and never throws', () => {
    for (const odd of [null, 7, 'text', [], { text: 9 }, { text: null, result: null }, { result: [null, 3] }]) {
      expect(resultOf(read, odd as unknown as CallAnswer)).toBeUndefined()
    }
  })

  test('what drives a screen is new each time it works', () => {
    const t = spawned()
    const press = { action: 'key', text: 'Tab' }

    for (const id of ['k1', 'k2']) {
      noteCallStart(t, 'a1', call(id, 'mcp__claude-in-chrome__computer', press), T0 + SECOND)
      noteCallEnd(t, 'a1', id, false, T0 + 2 * SECOND, { text: 'Pressed key: Tab' })
    }

    const [one, two] = agentOf(t).recent

    expect(one?.result).toBeDefined()
    expect(one?.result).not.toBe(two?.result)
  })
})

describe('what a call means for the ones after it', () => {
  const effectOf = (tool: string, input: Record<string, unknown>): string | undefined =>
    describeCall(call('c1', tool, input), '/repo', T0).effect

  test('waiting, or looking at something that runs elsewhere, is a wait', () => {
    for (const command of [
      'sleep 30',
      'sleep 30 && npm test',
      'npm test; sleep 5',
      'cd /repo && sleep $WAIT; cat a.json',
      'while ! test -f done; do sleep 1; done',
      'for i in 1 2 3; do\n  curl -s "localhost/?a=1&b=2"\n  sleep 5\ndone',
      'make 2>&1; sleep 5',
      'gh run view 7 --json status',
      'gh pr checks 12',
      'docker compose logs api',
      'kubectl rollout status deploy/api',
      'pgrep -f vite',
      'tail -f out.txt',
      'cd /repo && tail -n 50 build.log',
      'grep -c done /tmp/run.out',
    ]) {
      expect([command, effectOf('Bash', { command })]).toEqual([command, 'waits'])
    }

    expect(effectOf('TaskOutput', { task_id: 'b1' })).toBe('waits')
    expect(effectOf('Monitor', { command: 'x' })).toBe('waits')
    expect(effectOf('mcp__ci__get_build_status', {})).toBe('waits')
    expect(effectOf('Read', { file_path: '/tmp/tasks/b1.output' })).toBe('waits')
  })

  test('anything else is not', () => {
    for (const command of [
      'npm test',
      'npm test 2>&1 | tail -20',
      'npm test > run.log; cat src/a.ts',
      'git status',
      'grep -rn "sleep 5" src',
      'grep -rn "console.log" src',
      'npm start & sleep 3; curl localhost:3000',
      'gh pr create --fill',
      'kubectl apply -f a.yml',
      'psql -c "select 1"',
      'node watch-me.js',
      'cat src/a.ts',
    ]) {
      expect([command, effectOf('Bash', { command })]).toEqual([command, undefined])
    }

    expect(effectOf('Read', { file_path: '/repo/src/log.ts' })).toBeUndefined()
    expect(effectOf('Edit', { file_path: '/repo/run.log' })).toBeUndefined()
    expect(effectOf('mcp__docs__search', { query: 'status' })).toBeUndefined()
    expect(effectOf('Bash', { command: 7 })).toBeUndefined()
  })

  test('a command that may change something acts the first time it works', () => {
    const t = spawned()
    const made = (id: string, command: string, answer: CallAnswer | undefined, failed = false): string | undefined => {
      noteCallStart(t, 'a1', bash(command, id), T0 + SECOND)
      noteCallEnd(t, 'a1', id, failed, T0 + 2 * SECOND, answer)

      return agentOf(t).recent.find(one => one.id === id)?.effect
    }

    expect(made('c1', 'npm install', { text: 'added 3' })).toBe('acts')
    expect(made('c2', 'npm install', { text: 'added 3' })).toBeUndefined()
    expect(made('c3', 'ls', { text: 'a.ts', isReadOnly: true })).toBeUndefined()
    expect(made('c4', 'make', { text: 'no rule' }, true)).toBeUndefined()
    // Nothing is known of what it did.
    expect(made('c5', 'make all', undefined)).toBeUndefined()
  })

  test('an edit makes the last call of every other agent in the same folder outdated', () => {
    const t = createTracker()
    const last = (id: string): string | undefined => {
      const agent = agentOf(t, id)

      return (agent.running[0] ?? agent.recent[agent.recent.length - 1])?.effect
    }

    for (const agentId of ['editor', 'near', 'busy', 'waiting', 'acting']) {
      noteSpawn(t, spawn({ agentId, cwd: '/repo' }), LIMITS, T0)
    }

    noteSpawn(t, spawn({ agentId: 'far', cwd: '/repo/.claude/worktrees/far' }), LIMITS, T0)
    noteSpawn(t, spawn({ agentId: 'new', cwd: '/repo' }), LIMITS, T0)

    for (const id of ['near', 'far']) {
      noteCallStart(t, id, bash('npm test', `${id}-1`), T0 + SECOND)
      noteCallEnd(t, id, `${id}-1`, true, T0 + 2 * SECOND, { text: '1 failed' })
    }

    noteCallStart(t, 'busy', bash('npm test', 'busy-1'), T0 + SECOND)
    noteCallStart(t, 'waiting', bash('sleep 60', 'waiting-1'), T0 + SECOND)
    noteCallStart(t, 'acting', bash('npm install', 'acting-1'), T0 + SECOND)
    noteCallEnd(t, 'acting', 'acting-1', false, T0 + 2 * SECOND, { text: 'added 3' })
    noteCallStart(t, 'editor', edit('/repo/a.ts', 'e1'), T0 + 3 * SECOND)

    expect(last('near')).toBeUndefined()

    noteCallEnd(t, 'editor', 'e1', false, T0 + 4 * SECOND)

    expect(last('near')).toBe('outdated')
    expect(last('busy')).toBe('outdated')
    expect(last('waiting')).toBe('waits')
    expect(last('acting')).toBe('acts')
    // Another worktree holds other files, and an agent's own edit is known as such.
    expect(last('far')).toBeUndefined()
    expect(last('editor')).toBeUndefined()
    expect(agentOf(t, 'new').recent).toEqual([])
  })

  test('an edit that failed makes nothing outdated', () => {
    const t = createTracker()

    noteSpawn(t, spawn({ agentId: 'editor' }), LIMITS, T0)
    noteSpawn(t, spawn({ agentId: 'near' }), LIMITS, T0)
    noteCallStart(t, 'near', bash('npm test', 'n1'), T0 + SECOND)
    noteCallStart(t, 'editor', edit('/repo/a.ts', 'e1'), T0 + SECOND)
    noteCallEnd(t, 'editor', 'e1', true, T0 + 2 * SECOND)

    expect(agentOf(t, 'near').running[0]?.effect).toBeUndefined()
  })
})

describe('edited files', () => {
  test('a successful Edit is recorded under its absolute path once it has ended', () => {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', edit('/repo/src/a.ts'), T0 + SECOND)

    expect(agentOf(t).edited).toEqual({})

    noteCallEnd(t, 'a1', 'call-1', false, T0 + 2 * SECOND)

    expect(agentOf(t).edited).toEqual({ '/repo/src/a.ts': T0 + 2 * SECOND })
  })

  test('a relative path is read from the folder the agent works in', () => {
    const t = spawned({ cwd: '/work/tree' })

    noteCallStart(t, 'a1', edit('src/../lib/b.ts'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'call-1', false, T0 + 2 * SECOND)

    expect(agentOf(t).edited).toEqual({ '/work/tree/lib/b.ts': T0 + 2 * SECOND })
  })

  test('Write and NotebookEdit record their file too', () => {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', call('w1', 'Write', { file_path: '/repo/notes.md', content: 'hi' }), T0 + SECOND)
    noteCallStart(t, 'a1', call('n1', 'NotebookEdit', { notebook_path: 'lab/run.ipynb' }), T0 + SECOND)
    noteCallEnd(t, 'a1', 'w1', false, T0 + 2 * SECOND)
    noteCallEnd(t, 'a1', 'n1', false, T0 + 3 * SECOND)

    expect(agentOf(t).edited).toEqual({
      '/repo/notes.md': T0 + 2 * SECOND,
      '/repo/lab/run.ipynb': T0 + 3 * SECOND,
    })
  })

  test('a failed Edit is not recorded, and neither is a Read', () => {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', edit('/repo/src/a.ts', 'e1'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'e1', true, T0 + 2 * SECOND)
    noteCallStart(t, 'a1', call('r1', 'Read', { file_path: '/repo/src/a.ts' }), T0 + 3 * SECOND)
    noteCallEnd(t, 'a1', 'r1', false, T0 + 4 * SECOND)

    expect(agentOf(t).edited).toEqual({})
    expect(ids(agentOf(t).recent)).toEqual(['e1', 'r1'])
  })

  test('at most 200 paths are kept, and the one edited longest ago goes first', () => {
    const t = spawned({ cwd: '/repo' })
    const editAt = (name: string, at: number): void => {
      noteCallStart(t, 'a1', edit(`/repo/${name}`, `edit-${at}`), at)
      noteCallEnd(t, 'a1', `edit-${at}`, false, at)
    }

    for (let i = 1; i <= 200; i += 1) {
      editAt(`f${i}.ts`, T0 + i)
    }

    // f1 is edited again, which leaves f2 as the one edited longest ago.
    editAt('f1.ts', T0 + 300)
    editAt('one-more.ts', T0 + 301)

    const edited = agentOf(t).edited

    expect(Object.keys(edited)).toHaveLength(200)
    expect(edited['/repo/f1.ts']).toBe(T0 + 300)
    expect(edited['/repo/f2.ts']).toBeUndefined()
    expect(edited['/repo/f3.ts']).toBe(T0 + 3)
    expect(edited['/repo/one-more.ts']).toBe(T0 + 301)
  })
})

describe('asks', () => {
  test('an ask stays open until its call is allowed', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('git push'), T0 + SECOND)
    noteAsk(t, 'a1', bash('git push'), T0 + 2 * SECOND)

    expect(agentOf(t).asks).toEqual([{ id: 'call-1', what: 'wants to run git push', since: T0 + 2 * SECOND }])

    noteCallAllowed(t, 'a1', 'call-1', T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
    expect(agentOf(t).running).toHaveLength(1)
  })

  test('the end of its call closes an ask as well', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('git push'), T0 + SECOND)
    noteAsk(t, 'a1', bash('git push'), T0 + 2 * SECOND)
    // Refused: the call ends without ever having been allowed.
    noteCallEnd(t, 'a1', 'call-1', true, T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
    expect(agentOf(t).recent[0]?.failed).toBe(true)
  })

  test('asking twice about one call opens one ask', () => {
    const t = spawned()

    noteAsk(t, 'a1', bash('git push'), T0 + 2 * SECOND)
    noteAsk(t, 'a1', bash('git push'), T0 + 8 * SECOND)

    expect(agentOf(t).asks).toHaveLength(1)
    expect(agentOf(t).asks[0]?.since).toBe(T0 + 2 * SECOND)
  })

  test('asks about different calls are closed one by one', () => {
    const t = spawned({ cwd: '/repo' })

    noteAsk(t, 'a1', bash('git push', 'push'), T0 + SECOND)
    noteAsk(t, 'a1', edit('/repo/package.json', 'bump'), T0 + 2 * SECOND)
    noteCallAllowed(t, 'a1', 'push', T0 + 3 * SECOND)

    expect(agentOf(t).asks).toEqual([
      { id: 'bump', what: 'wants to edit package.json', since: T0 + 2 * SECOND },
    ])
  })

  test('waiting on the person is no activity, an allowed call is', () => {
    const t = spawned()

    noteCallStart(t, 'a1', bash('git push'), T0 + SECOND)
    noteAsk(t, 'a1', bash('git push'), T0 + 2 * SECOND)

    expect(agentOf(t).lastActivityAt).toBe(T0 + SECOND)

    noteCallAllowed(t, 'a1', 'call-1', T0 + MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + MINUTE)
  })

  test('a question stays open when its call is reported allowed, and closes when the call ends', () => {
    const t = spawned()
    const question = { question: 'Drop the users table?', header: 'Schema', options: [], multiSelect: false }

    noteCallStart(t, 'a1', call('q1', 'AskUserQuestion', { questions: [question] }), T0 + SECOND)
    // The engine may say "allowed" before the person has answered: the question is the call itself.
    noteCallAllowed(t, 'a1', 'q1', T0 + 2 * SECOND)

    expect(agentOf(t).asks.map(ask => ask.id)).toEqual(['q1'])

    noteCallEnd(t, 'a1', 'q1', false, T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
  })

  test('a plan waiting for approval stays open the same way', () => {
    const t = spawned()

    noteCallStart(t, 'a1', call('p1', 'ExitPlanMode', {}), T0 + SECOND)
    noteCallAllowed(t, 'a1', 'p1', T0 + 2 * SECOND)

    expect(agentOf(t).asks).toEqual([{ id: 'p1', what: 'wants its plan approved', since: T0 + SECOND }])

    noteCallEnd(t, 'a1', 'p1', false, T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
  })

  test('a question to the person is an ask from the start of its call', () => {
    const t = spawned()
    const question = { question: 'Drop the users table?', header: 'Schema', options: [], multiSelect: false }

    noteCallStart(t, 'a1', call('q1', 'AskUserQuestion', { questions: [question] }), T0 + SECOND)

    expect(agentOf(t).asks).toEqual([{ id: 'q1', what: 'asks "Drop the users table?"', since: T0 + SECOND }])
    expect(ids(agentOf(t).running)).toEqual(['q1'])

    // Heard again as a permission ask, it is still the one ask.
    noteAsk(t, 'a1', call('q1', 'AskUserQuestion', { questions: [question] }), T0 + 2 * SECOND)

    expect(agentOf(t).asks).toHaveLength(1)

    noteCallEnd(t, 'a1', 'q1', false, T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
  })

  test('a plan waiting for approval is an ask from the start of its call', () => {
    const t = spawned()

    noteCallStart(t, 'a1', call('p1', 'ExitPlanMode', { plan: '1. Rewrite the parser' }), T0 + SECOND)

    expect(agentOf(t).asks).toEqual([{ id: 'p1', what: 'wants its plan approved', since: T0 + SECOND }])

    // Approved: the call ends, and with it the ask.
    noteCallEnd(t, 'a1', 'p1', false, T0 + MINUTE)

    expect(agentOf(t).asks).toEqual([])
  })
})

describe('what is kept of an ended agent', () => {
  test('its call history is no longer judged, so only its last call stays', () => {
    const t = synced(listed({ cwd: '/repo' }))

    noteCallStart(t, 'a1', bash('npm test', 'c1'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'c1', true, T0 + 2 * SECOND)
    noteCallStart(t, 'a1', edit('/repo/src/a.ts', 'c2'), T0 + 3 * SECOND)
    noteCallEnd(t, 'a1', 'c2', false, T0 + 4 * SECOND)

    expect(agentOf(t).recent).toHaveLength(2)
    expect(Object.keys(agentOf(t).edited)).toEqual(['/repo/src/a.ts'])

    syncList(t, [listed({ status: 'completed', cwd: '/repo' })], LIMITS, T0 + MINUTE)

    expect(ids(agentOf(t).recent)).toEqual(['c2'])
    expect(agentOf(t).edited).toEqual({})
  })

  test('noteAlive counts as activity and nothing else', () => {
    const t = spawned()

    noteAlive(t, 'a1', T0 + MINUTE)
    noteAlive(t, 'nobody', T0 + MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + MINUTE)
    expect(agentOf(t).running).toEqual([])
    expect(t.agents.size).toBe(1)
  })
})

describe('syncList', () => {
  test('creates an agent from a list entry', () => {
    const t = createTracker()
    const entry = listed({
      name: 'dep-scan',
      parentId: 'lead',
      tokenCount: 4100,
      startTime: T0 - MINUTE,
      lastRequestAt: T0 - 5 * SECOND,
    })

    syncList(t, [entry], LIMITS, T0)

    expect(agentOf(t)).toEqual({
      id: 'a1',
      name: 'dep-scan',
      description: 'Scan the dependencies',
      type: 'general-purpose',
      parentId: 'lead',
      cwd: '/repo',
      isListed: true,
      isWorkflow: false,
      state: 'running',
      startedAt: T0 - MINUTE,
      // Met now, long after it started: what it did before is no ground for a verdict.
      metAt: T0,
      lastActivityAt: T0 - 5 * SECOND,
      tokenCount: 4100,
      running: [],
      recent: [],
      edited: {},
      asks: [],
      swarm: 1,
    })
    expect(Object.keys(agentOf(t))).not.toContain('label')
    expect(Object.keys(agentOf(t))).not.toContain('endedAt')
  })

  test('keeps the label only while it says more than the task', () => {
    const t = synced(listed({ label: 'Reading package.json' }))

    expect(agentOf(t).label).toBe('Reading package.json')

    syncList(t, [listed({ label: 'Comparing versions' })], LIMITS, T0 + MINUTE)

    expect(agentOf(t).label).toBe('Comparing versions')

    syncList(t, [listed({ label: 'Scan the dependencies' })], LIMITS, T0 + 2 * MINUTE)

    expect(Object.keys(agentOf(t))).not.toContain('label')
  })

  test('an agent first seen ended takes the last time it was seen at work as its end', () => {
    const t = createTracker()
    const start = T0 - HOUR
    const lastSeen = start + 10 * MINUTE
    const asked = listed({ id: 'asked', status: 'completed', startTime: start, lastRequestAt: lastSeen })
    const silent = listed({ id: 'silent', status: 'failed', startTime: start })

    syncList(t, [asked, silent], LIMITS, T0)

    expect(agentOf(t, 'asked').state).toBe('completed')
    expect(agentOf(t, 'asked').endedAt).toBe(lastSeen)
    expect(agentOf(t, 'asked').lastActivityAt).toBe(lastSeen)
    expect(agentOf(t, 'silent').state).toBe('failed')
    expect(agentOf(t, 'silent').endedAt).toBe(start)
    expect(activeCount(t)).toBe(0)
  })

  test('makes a spawned agent a listed one and keeps what the spawn told', () => {
    const t = spawned({ cwd: '/repo/.worktrees/a1' })

    syncList(t, [listed({ name: 'dep-scan', cwd: '', startTime: T0 - SECOND })], LIMITS, T0 + 5 * SECOND)

    const agent = agentOf(t)

    expect(agent.isListed).toBe(true)
    expect(agent.name).toBe('dep-scan')
    expect(agent.cwd).toBe('/repo/.worktrees/a1')
    expect(agent.prompt).toBe('List every dependency and flag the outdated ones.')
    expect(agent.startedAt).toBe(T0)
    expect(t.agents.size).toBe(1)
  })

  test('a status of completed ends the agent', () => {
    const t = synced(listed())

    noteCallStart(t, 'a1', bash('npm test'), T0 + SECOND)
    noteAsk(t, 'a1', bash('npm test'), T0 + 2 * SECOND)
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + MINUTE)

    const agent = agentOf(t)

    expect(agent.state).toBe('completed')
    expect(agent.endedAt).toBe(T0 + MINUTE)
    expect(agent.running).toEqual([])
    expect(agent.asks).toEqual([])

    // It ended once: a later sync that still shows it ended moves nothing.
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + 2 * MINUTE)

    expect(agentOf(t).endedAt).toBe(T0 + MINUTE)
  })

  test('a changed token count is activity, an unchanged one is not', () => {
    const t = synced(listed({ tokenCount: 1200 }))

    syncList(t, [listed({ tokenCount: 1200 })], LIMITS, T0 + MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0)

    syncList(t, [listed({ tokenCount: 1850 })], LIMITS, T0 + 2 * MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + 2 * MINUTE)
    expect(agentOf(t).tokenCount).toBe(1850)
  })

  test('a later request moves the last activity, an earlier one moves nothing back', () => {
    const t = synced(listed())

    syncList(t, [listed({ lastRequestAt: T0 + 40 * SECOND })], LIMITS, T0 + 45 * SECOND)

    expect(agentOf(t).lastActivityAt).toBe(T0 + 40 * SECOND)

    noteCallStart(t, 'a1', bash('npm test'), T0 + 50 * SECOND)
    syncList(t, [listed({ lastRequestAt: T0 + 40 * SECOND })], LIMITS, T0 + 55 * SECOND)

    expect(agentOf(t).lastActivityAt).toBe(T0 + 50 * SECOND)
    expect(agentOf(t).running).toHaveLength(1)
  })

  test('a request settles the asks and the calls that were open before it', () => {
    const t = synced(listed())

    // Their ends were never heard, but the agent asked the model again at 20s.
    noteCallStart(t, 'a1', bash('npm test', 'old-call'), T0 + 10 * SECOND)
    noteAsk(t, 'a1', bash('git push', 'old-ask'), T0 + 11 * SECOND)
    noteCallStart(t, 'a1', bash('npm run build', 'new-call'), T0 + 25 * SECOND)
    noteAsk(t, 'a1', bash('npm run build', 'new-call'), T0 + 26 * SECOND)

    syncList(t, [listed({ lastRequestAt: T0 + 20 * SECOND })], LIMITS, T0 + 30 * SECOND)

    const agent = agentOf(t)

    expect(ids(agent.running)).toEqual(['new-call'])
    expect(ids(agent.asks)).toEqual(['new-call'])
    expect(ids(agent.recent)).toEqual(['old-call'])
    expect(agent.recent[0]?.endedAt).toBe(T0 + 20 * SECOND)
    expect(agent.recent[0]?.failed).toBeUndefined()
  })

  test('a call or an ask that opened at the very moment of the request stays open', () => {
    const t = synced(listed())

    noteCallStart(t, 'a1', bash('npm test'), T0 + 20 * SECOND)
    noteAsk(t, 'a1', bash('npm test'), T0 + 20 * SECOND)
    syncList(t, [listed({ lastRequestAt: T0 + 20 * SECOND })], LIMITS, T0 + 30 * SECOND)

    expect(agentOf(t).running).toHaveLength(1)
    expect(agentOf(t).asks).toHaveLength(1)
    expect(agentOf(t).recent).toEqual([])
  })

  test('an agent that left the list is over, in the state its last turn gave', () => {
    const t = synced(
      listed({ id: 'answered' }),
      listed({ id: 'errored' }),
      listed({ id: 'refused' }),
      listed({ id: 'aborted' }),
      listed({ id: 'silent' }),
    )

    noteTurnEnd(t, 'answered', { answer: 'Found two bugs.', reason: 'answer' }, T0 + MINUTE)
    noteTurnEnd(t, 'errored', { answer: '', reason: 'error' }, T0 + MINUTE)
    noteTurnEnd(t, 'refused', { answer: '', reason: 'refusal' }, T0 + MINUTE)
    noteTurnEnd(t, 'aborted', { answer: '', reason: 'aborted' }, T0 + MINUTE)
    noteCallStart(t, 'silent', bash('sleep 600'), T0 + MINUTE)
    noteAsk(t, 'silent', bash('sleep 600'), T0 + MINUTE)

    syncList(t, [], LIMITS, T0 + 2 * MINUTE)

    expect(agentOf(t, 'answered').state).toBe('completed')
    expect(agentOf(t, 'answered').answer).toBe('Found two bugs.')
    expect(agentOf(t, 'errored').state).toBe('failed')
    expect(agentOf(t, 'refused').state).toBe('failed')
    expect(agentOf(t, 'aborted').state).toBe('killed')
    // No word of how it ended: nothing true can be said of it, so it is forgotten, not counted as done.
    expect(t.agents.has('silent')).toBe(false)

    for (const agent of t.agents.values()) {
      expect(agent.endedAt).toBe(T0 + 2 * MINUTE)
    }

    // Four are kept. The one that left with no word of its end is not.
    expect(t.agents.size).toBe(4)
    expect(t.swarmEndedAt).toBe(T0 + 2 * MINUTE)
  })

  test('an agent that had ended before it left the list keeps its state and the time it ended', () => {
    const t = synced(listed())

    syncList(t, [listed({ status: 'failed' })], LIMITS, T0 + MINUTE)
    syncList(t, [], LIMITS, T0 + 2 * MINUTE)

    expect(agentOf(t).state).toBe('failed')
    expect(agentOf(t).endedAt).toBe(T0 + MINUTE)
  })

  test('an agent the list never showed is not touched', () => {
    const t = spawned({ agentId: 'wf-1', isWorkflow: true })

    noteCallStart(t, 'wf-1', bash('npm test'), T0 + SECOND)

    const before = JSON.stringify(agentOf(t, 'wf-1'))

    syncList(t, [listed({ id: 'other' })], LIMITS, T0 + MINUTE)
    syncList(t, [], LIMITS, T0 + 2 * MINUTE)

    expect(JSON.stringify(agentOf(t, 'wf-1'))).toBe(before)
    expect(agentOf(t, 'wf-1').state).toBe('running')
    // The listed one left with no word of its end, and is forgotten.
    expect(t.agents.has('other')).toBe(false)
  })

  test('an agent the list never shows is taken as stopped once it has been silent long enough', () => {
    const t = spawned({ agentId: 'wf-1', isWorkflow: true })

    noteCallStart(t, 'wf-1', bash('npm test', 'c1'), T0 + SECOND)
    noteCallEnd(t, 'wf-1', 'c1', false, T0 + 2 * SECOND)
    syncList(t, [], LIMITS, T0 + 14 * MINUTE)

    expect(agentOf(t, 'wf-1').state).toBe('running')

    syncList(t, [], LIMITS, T0 + 16 * MINUTE)

    // Stopped when it was last heard, not when the mod gave up on it.
    expect(agentOf(t, 'wf-1').state).toBe('killed')
    expect(agentOf(t, 'wf-1').endedAt).toBe(T0 + 2 * SECOND)
    expect(activeCount(t)).toBe(0)
  })

  test('a silent agent with a call still in flight is not given up on', () => {
    const t = spawned({ agentId: 'wf-1', isWorkflow: true })

    noteCallStart(t, 'wf-1', bash('npm test', 'c1'), T0 + SECOND)
    syncList(t, [], LIMITS, T0 + 60 * MINUTE)

    expect(agentOf(t, 'wf-1').state).toBe('running')
  })

  test('a woken agent loses its ending', () => {
    const t = synced(listed())

    noteTurnEnd(t, 'a1', DONE, T0 + 50 * SECOND)
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + MINUTE)

    expect(agentOf(t).endedAt).toBe(T0 + MINUTE)
    expect(agentOf(t).answer).toBe('All done.')

    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 2 * MINUTE)

    const agent = agentOf(t)

    expect(agent.state).toBe('running')
    expect(Object.keys(agent)).not.toContain('endedAt')
    expect(Object.keys(agent)).not.toContain('endReason')
    expect(Object.keys(agent)).not.toContain('answer')
    expect(t.swarmEndedAt).toBeNull()
  })

  test('a list that lags behind an end that was just heard does not cost the agent its answer', () => {
    const t = spawned()

    // It ends before any list has shown it, and the first list still has it running.
    noteTurnEnd(t, 'a1', DONE, T0 + 3 * SECOND)
    syncList(t, [listed({ lastRequestAt: T0 + SECOND })], LIMITS, T0 + 5 * SECOND)

    expect(agentOf(t).state).toBe('running')
    expect(agentOf(t).answer).toBe('All done.')

    syncList(t, [listed({ status: 'completed', lastRequestAt: T0 + SECOND })], LIMITS, T0 + 10 * SECOND)

    expect(agentOf(t).state).toBe('completed')
    expect(agentOf(t).answer).toBe('All done.')
  })
})

describe('turns', () => {
  test('an agent that carries on after waiting ten minutes on its helpers is active now', () => {
    const t = spawned()

    syncList(t, [listed({ tokenCount: 900, lastRequestAt: T0 + MINUTE })], LIMITS, T0 + MINUTE)
    noteTurnEnd(t, 'a1', { answer: 'Waiting for two helpers.', reason: 'answer' }, T0 + 2 * MINUTE)
    syncList(t, [listed({ status: 'waiting', tokenCount: 900 })], LIMITS, T0 + 3 * MINUTE)

    expect(agentOf(t).answer).toBe('Waiting for two helpers.')

    // Woken: the list says so before any new request or token count does.
    syncList(t, [listed({ status: 'running', tokenCount: 900 })], LIMITS, T0 + 13 * MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + 13 * MINUTE)

    for (const key of ['answer', 'endReason', 'turnEndedAt']) {
      expect(Object.keys(agentOf(t))).not.toContain(key)
    }
  })

  test('a request sent after a turn ended belongs to the next turn, even if no rest was seen', () => {
    const t = synced(listed())

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)
    syncList(t, [listed({ lastRequestAt: T0 + MINUTE + 2 * SECOND })], LIMITS, T0 + MINUTE + 5 * SECOND)

    expect(agentOf(t).state).toBe('running')
    expect(Object.keys(agentOf(t))).not.toContain('answer')
  })

  test('an agent that vanishes in the middle of a later turn is forgotten, not finished with an old answer', () => {
    const t = synced(listed())

    noteTurnEnd(t, 'a1', { answer: 'turn one answer', reason: 'answer' }, T0 + MINUTE)
    syncList(t, [listed({ status: 'idle' })], LIMITS, T0 + MINUTE + SECOND)
    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 5 * MINUTE)
    // A cleared conversation: the list is empty from one look to the next.
    syncList(t, [], LIMITS, T0 + 6 * MINUTE)

    expect(t.agents.size).toBe(0)
  })

  test('a teammate that rests is not at work, and its swarm is over until it is woken', () => {
    const t = synced(listed(), listed({ id: 'a2' }))

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)
    noteTurnEnd(t, 'a2', DONE, T0 + MINUTE)
    syncList(t, [listed({ status: 'idle' }), listed({ id: 'a2', status: 'idle' })], LIMITS, T0 + 2 * MINUTE)

    expect(activeCount(t)).toBe(0)
    expect(t.swarmEndedAt).toBe(T0 + 2 * MINUTE)
    expect(agentOf(t).turnEndedAt).toBe(T0 + MINUTE)
    expect(agentOf(t).answer).toBe('All done.')

    syncList(t, [listed({ status: 'running' }), listed({ id: 'a2', status: 'idle' })], LIMITS, T0 + 3 * MINUTE)

    expect(activeCount(t)).toBe(1)
    expect(t.swarmEndedAt).toBeNull()
  })

  test('a teammate that is dismissed while it rests finished when its last turn did', () => {
    const t = synced(listed(), listed({ id: 'a2' }))

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)
    noteTurnEnd(t, 'a2', DONE, T0 + MINUTE)
    syncList(t, [listed({ status: 'idle' }), listed({ id: 'a2', status: 'idle' })], LIMITS, T0 + 2 * MINUTE)
    // Ten minutes later one is shown as completed and the other is simply gone.
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + 12 * MINUTE)

    expect(agentOf(t, 'a1').endedAt).toBe(T0 + MINUTE)
    expect(agentOf(t, 'a2').state).toBe('completed')
    expect(agentOf(t, 'a2').endedAt).toBe(T0 + MINUTE)
  })

  describe('a teammate that is dismissed', () => {
    const GOODBYE = call('bye', 'SendMessage', {
      to: 'team-lead',
      message: { type: 'shutdown_response', request_id: 'shutdown-1', approve: true },
    })
    const ABORTED: TurnEndNote = { answer: '', reason: 'aborted' }

    /** One that finished its work at T0 + 1 minute and has rested since. */
    function rested(): Tracker {
      const t = synced(listed())

      noteTurnEnd(t, 'a1', { answer: 'docs holds 3 files.', reason: 'answer' }, T0 + MINUTE)
      syncList(t, [listed({ status: 'idle' })], LIMITS, T0 + MINUTE + SECOND)

      return t
    }

    function expectDone(t: Tracker): void {
      // Now, and at a later look, when the list may still show it as killed.
      for (const at of [T0 + 6 * MINUTE, T0 + 7 * MINUTE]) {
        expect(agentOf(t).state).toBe('completed')
        expect(agentOf(t).answer).toBe('docs holds 3 files.')
        expect(agentOf(t).endedAt).toBe(T0 + MINUTE)
        expect(activeCount(t)).toBe(0)

        syncList(t, [listed({ status: 'killed' })], LIMITS, at)
      }
    }

    test('has done its work, though the engine calls it killed', () => {
      const t = rested()

      noteCallStart(t, 'a1', GOODBYE, T0 + 5 * MINUTE)
      noteCallEnd(t, 'a1', 'bye', false, T0 + 5 * MINUTE)
      noteTurnEnd(t, 'a1', ABORTED, T0 + 5 * MINUTE)
      syncList(t, [listed({ status: 'killed' })], LIMITS, T0 + 5 * MINUTE + SECOND)

      expectDone(t)
    })

    test('the same when a look saw it at work on its goodbye, or never saw it again', () => {
      for (const last of [[listed({ status: 'killed' as const })], []]) {
        const t = rested()

        syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 5 * MINUTE)

        expect(Object.keys(agentOf(t))).not.toContain('answer')

        noteCallStart(t, 'a1', GOODBYE, T0 + 5 * MINUTE + SECOND)
        noteTurnEnd(t, 'a1', ABORTED, T0 + 5 * MINUTE + SECOND)
        syncList(t, last, LIMITS, T0 + 5 * MINUTE + 2 * SECOND)

        expectDone(t)
      }
    })

    test('the same when it was ended while it rested, with no goodbye heard', () => {
      const t = rested()

      syncList(t, [listed({ status: 'killed' })], LIMITS, T0 + 5 * MINUTE)

      expectDone(t)
    })

    test('one that is stopped in the middle of its work was stopped early', () => {
      const t = rested()
      const refusal = call('no', 'SendMessage', { message: { type: 'shutdown_response', approve: false } })

      syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 5 * MINUTE)
      noteCallStart(t, 'a1', refusal, T0 + 5 * MINUTE)
      noteCallEnd(t, 'a1', 'no', false, T0 + 5 * MINUTE)
      noteTurnEnd(t, 'a1', ABORTED, T0 + 6 * MINUTE)
      syncList(t, [listed({ status: 'killed' })], LIMITS, T0 + 6 * MINUTE + SECOND)

      expect(agentOf(t).state).toBe('killed')
      expect(agentOf(t).endedAt).toBe(T0 + 6 * MINUTE + SECOND)
    })

    test('one that goes on working after all is followed again', () => {
      const t = rested()

      noteCallStart(t, 'a1', GOODBYE, T0 + 5 * MINUTE)
      noteCallStart(t, 'a1', bash('npm test'), T0 + 6 * MINUTE)
      syncList(t, [listed({ status: 'killed' })], LIMITS, T0 + 7 * MINUTE)

      expect(agentOf(t).state).toBe('killed')
    })
  })

  test('a rest nobody heard begin starts at the look that sees it', () => {
    const t = synced(listed({ isUnseen: true }))

    syncList(t, [listed({ status: 'idle', isUnseen: true })], LIMITS, T0 + 5 * MINUTE)

    expect(agentOf(t).isUnseen).toBe(true)
    expect(agentOf(t).turnEndedAt).toBe(T0 + 5 * MINUTE)

    syncList(t, [listed({ status: 'idle' })], LIMITS, T0 + 6 * MINUTE)

    expect(Object.keys(agentOf(t))).not.toContain('isUnseen')
    expect(agentOf(t).turnEndedAt).toBe(T0 + 5 * MINUTE)
  })
})

describe('a list that is on its way while something happens', () => {
  test('its word of an end does not stand against an agent that was woken meanwhile', () => {
    const t = synced(listed())

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + 2 * MINUTE)
    // Asked for at three minutes, it arrives after the agent was woken.
    noteSpawn(t, spawn({ isResume: true, prompt: '', description: '' }), LIMITS, T0 + 3 * MINUTE + 50)
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + 3 * MINUTE)

    expect(agentOf(t).state).toBe('running')

    // Nor does it when it leaves the agent out.
    syncList(t, [], LIMITS, T0 + 3 * MINUTE)

    expect(agentOf(t).state).toBe('running')

    // The next one is newer, and is believed.
    syncList(t, [listed({ status: 'completed' })], LIMITS, T0 + 3 * MINUTE + 5 * SECOND)

    expect(agentOf(t).state).toBe('completed')
  })
})

describe('new work', () => {
  test('an agent that is woken for it starts with a clean slate', () => {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', edit('/repo/src/a.ts'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'call-1', false, T0 + 2 * SECOND)
    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 3 * SECOND)
    noteTurnEnd(t, 'a1', DONE, T0 + 4 * SECOND)
    syncList(t, [listed({ status: 'idle' })], LIMITS, T0 + 5 * SECOND)

    expect(agentOf(t).recent).toHaveLength(1)

    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + MINUTE)

    expect(agentOf(t).turn).toBe(1)
    expect(agentOf(t).recent).toEqual([])
    expect(agentOf(t).edited).toEqual({})
  })

  test('one that only waited on its helpers goes on where it was', () => {
    const t = spawned({ cwd: '/repo' })

    noteCallStart(t, 'a1', edit('/repo/src/a.ts'), T0 + SECOND)
    noteCallEnd(t, 'a1', 'call-1', false, T0 + 2 * SECOND)
    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + 3 * SECOND)
    noteTurnEnd(t, 'a1', DONE, T0 + 4 * SECOND)
    syncList(t, [listed({ status: 'waiting' })], LIMITS, T0 + 5 * SECOND)
    syncList(t, [listed({ status: 'running' })], LIMITS, T0 + MINUTE)

    expect(agentOf(t).turn).toBeUndefined()
    expect(agentOf(t).recent).toHaveLength(1)
    expect(Object.keys(agentOf(t).edited)).toEqual(['/repo/src/a.ts'])
  })
})

describe('skipTime', () => {
  test('time in which nothing ran is not held against an agent that has not ended', () => {
    const t = synced(listed(), listed({ id: 'done' }))

    noteTurnEnd(t, 'done', DONE, T0 + SECOND)
    syncList(t, [listed(), listed({ id: 'done', status: 'completed' })], LIMITS, T0 + 2 * SECOND)
    noteAlive(t, 'a1', T0 + 10 * SECOND)

    const before = agentOf(t, 'done').lastActivityAt

    skipTime(t, HOUR, LIMITS, T0 + HOUR + 15 * SECOND)

    expect(agentOf(t).lastActivityAt).toBe(T0 + HOUR + 10 * SECOND)
    expect(agentOf(t, 'done').lastActivityAt).toBe(before)
  })

  test('it never moves an agent into the future, and an odd gap changes nothing', () => {
    const t = synced(listed())

    noteAlive(t, 'a1', T0 + 10 * SECOND)
    skipTime(t, HOUR, LIMITS, T0 + MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + MINUTE)

    for (const gap of [0, -5 * MINUTE, Number.NaN]) {
      skipTime(t, gap, LIMITS, T0 + 2 * HOUR)
    }

    expect(agentOf(t).lastActivityAt).toBe(T0 + MINUTE)
  })

  test('the moment an agent was met moves along, so it still counts as not seen since', () => {
    const t = synced(listed())

    skipTime(t, HOUR, LIMITS, T0 + HOUR + MINUTE)

    expect(agentOf(t).metAt).toBe(T0 + HOUR)
    expect(agentOf(t).lastActivityAt).toBe(T0 + HOUR)
  })

  test('an agent that was stalled before the machine slept is still in the same stall', () => {
    const t = synced(listed())

    noteAlive(t, 'a1', T0 + SECOND)
    // Quiet for seven minutes, and then the machine sleeps for an hour.
    skipTime(t, HOUR, LIMITS, T0 + HOUR + 7 * MINUTE)

    expect(agentOf(t).lastActivityAt).toBe(T0 + SECOND)
  })
})

describe('noteTurnEnd', () => {
  test('a result handed in as data is the answer of a turn that ends without a text', () => {
    const t = spawned({ isWorkflow: true })

    noteCallStart(t, 'a1', call('out', 'StructuredOutput', { price: '$0.045 per hour', region: 'us-east-2' }), T0 + SECOND)
    noteCallEnd(t, 'a1', 'out', false, T0 + SECOND)
    noteTurnEnd(t, 'a1', { answer: '', reason: 'answer' }, T0 + 2 * SECOND)

    expect(agentOf(t).answer).toBe('$0.045 per hour; region: us-east-2')
    expect(agentOf(t).recent[0]?.summary).toBe('handed in its result')
  })

  test('a text of its own comes before what it handed in', () => {
    const t = spawned()

    noteCallStart(t, 'a1', call('out', 'StructuredOutput', { price: '$1' }), T0 + SECOND)
    noteTurnEnd(t, 'a1', { answer: 'It costs a dollar.', reason: 'answer' }, T0 + 2 * SECOND)

    expect(agentOf(t).answer).toBe('It costs a dollar.')
  })

  test('keeps the answer and the reason', () => {
    const t = spawned()

    noteTurnEnd(t, 'a1', { answer: 'Found two outdated packages.', reason: 'answer' }, T0 + MINUTE)

    const agent = agentOf(t)

    expect(agent.answer).toBe('Found two outdated packages.')
    expect(agent.endReason).toBe('answer')
    expect(agent.lastActivityAt).toBe(T0 + MINUTE)
  })

  test('ends an agent no list shows, in the state its reason gives', () => {
    const t = createTracker()
    const states = { answer: 'completed', aborted: 'killed', error: 'failed', refusal: 'failed' } as const

    for (const reason of ['answer', 'aborted', 'error', 'refusal'] as const) {
      noteSpawn(t, spawn({ agentId: reason }), LIMITS, T0)
      noteCallStart(t, reason, bash('npm test'), T0 + SECOND)
      noteAsk(t, reason, bash('npm test'), T0 + 2 * SECOND)
      noteTurnEnd(t, reason, { answer: '', reason }, T0 + MINUTE)

      const agent = agentOf(t, reason)

      expect(agent.state).toBe(states[reason])
      expect(agent.endReason).toBe(reason)
      expect(agent.endedAt).toBe(T0 + MINUTE)
      expect(agent.running).toEqual([])
      expect(agent.asks).toEqual([])
    }
  })

  test('leaves the state of a listed agent to the next sync', () => {
    const t = synced(listed())

    noteCallStart(t, 'a1', call('helper', 'Agent', { description: 'Check the lockfile' }), T0 + SECOND)
    noteTurnEnd(t, 'a1', { answer: 'Waiting on my helper.', reason: 'answer' }, T0 + MINUTE)

    const agent = agentOf(t)

    expect(agent.state).toBe('running')
    expect(agent.answer).toBe('Waiting on my helper.')
    expect(agent.endReason).toBe('answer')
    expect(agent.running).toHaveLength(1)
    expect(Object.keys(agent)).not.toContain('endedAt')
    expect(t.swarmEndedAt).toBeNull()
  })

  test('keeps 8000 characters of a long answer: its start, and its end, where what is still open tends to stand', () => {
    const t = spawned()

    noteTurnEnd(t, 'a1', { answer: 'x'.repeat(7999), reason: 'answer' }, T0 + MINUTE)

    expect(agentOf(t).answer).toBe('x'.repeat(7999))

    const answer = `Fixed the cart. ${'x'.repeat(20_000)} Not fixed: the refund.`

    noteTurnEnd(t, 'a1', { answer, reason: 'answer' }, T0 + 2 * MINUTE)

    expect(agentOf(t).answer).toHaveLength(8000)
    expect(agentOf(t).answer).toMatch(/^Fixed the cart\. x+ \u2026 x+ Not fixed: the refund\.$/)
  })

  test('an empty answer does not replace an earlier one', () => {
    const t = synced(listed())

    noteTurnEnd(t, 'a1', { answer: 'Found two outdated packages.', reason: 'answer' }, T0 + MINUTE)
    noteTurnEnd(t, 'a1', { answer: ' \n', reason: 'aborted' }, T0 + 2 * MINUTE)

    expect(agentOf(t).answer).toBe('Found two outdated packages.')
    expect(agentOf(t).endReason).toBe('aborted')
  })
})

describe('swarms', () => {
  /** A tracker whose first swarm, of one agent, was over a minute after T0. */
  function afterOneSwarm(): Tracker {
    const t = spawned()

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)

    return t
  }

  test('the swarm is over when its last agent ends, and on again when one starts', () => {
    const t = createTracker()

    noteSpawn(t, spawn({ agentId: 'a1' }), LIMITS, T0)
    noteSpawn(t, spawn({ agentId: 'a2' }), LIMITS, T0)
    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)

    expect(t.swarmEndedAt).toBeNull()

    noteTurnEnd(t, 'a2', DONE, T0 + 2 * MINUTE)

    expect(t.swarmEndedAt).toBe(T0 + 2 * MINUTE)

    // Nothing changes while it stays over.
    syncList(t, [], LIMITS, T0 + 3 * MINUTE)

    expect(t.swarmEndedAt).toBe(T0 + 2 * MINUTE)

    noteSpawn(t, spawn({ agentId: 'a3' }), LIMITS, T0 + 4 * MINUTE)

    expect(t.swarmEndedAt).toBeNull()
    expect(t.swarm).toBe(1)
  })

  test('an agent that starts once the idle limit has passed opens swarm 2', () => {
    const t = afterOneSwarm()

    noteSpawn(t, spawn({ agentId: 'a2' }), LIMITS, T0 + MINUTE + IDLE)

    expect(t.swarm).toBe(2)
    expect(t.swarmEndedAt).toBeNull()
    expect(ids(swarmAgents(t))).toEqual(['a2'])
    expect(agentOf(t, 'a2').swarm).toBe(2)
    expect(agentOf(t, 'a1').swarm).toBe(1)
    expect(t.agents.size).toBe(2)
  })

  test('one second before the idle limit it joins swarm 1', () => {
    const t = afterOneSwarm()

    noteSpawn(t, spawn({ agentId: 'a2' }), LIMITS, T0 + MINUTE + IDLE - SECOND)

    expect(t.swarm).toBe(1)
    expect(ids(swarmAgents(t))).toEqual(['a1', 'a2'])
  })

  test('agents the list shows together after the idle limit share the one new swarm', () => {
    const t = afterOneSwarm()
    const later = T0 + 2 * HOUR
    const both = [listed({ id: 'b1', startTime: later }), listed({ id: 'b2', startTime: later + 1 })]

    syncList(t, both, LIMITS, later + 5)

    expect(t.swarm).toBe(2)
    expect(ids(swarmAgents(t))).toEqual(['b1', 'b2'])
  })

  test('an agent first seen ended starts no new swarm', () => {
    const t = afterOneSwarm()
    const later = T0 + 2 * HOUR

    syncList(t, [listed({ id: 'late', status: 'completed', startTime: later })], LIMITS, later + MINUTE)

    expect(t.swarm).toBe(1)
    expect(agentOf(t, 'late').swarm).toBe(1)
    expect(agentOf(t, 'late').endedAt).toBe(later)
    expect(t.swarmEndedAt).toBe(T0 + MINUTE)
  })

  test('a woken agent stays in its swarm and starts no new one', () => {
    const t = afterOneSwarm()

    noteSpawn(t, spawn({ isResume: true }), LIMITS, T0 + 2 * HOUR)

    expect(t.swarm).toBe(1)
    expect(t.swarmEndedAt).toBeNull()
    expect(activeCount(t)).toBe(1)
  })

  test('activeCount covers the active agents of the current swarm alone', () => {
    const t = createTracker()

    noteSpawn(t, spawn({ agentId: 'a1' }), LIMITS, T0)
    noteSpawn(t, spawn({ agentId: 'a2' }), LIMITS, T0)

    expect(activeCount(t)).toBe(2)

    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)

    expect(activeCount(t)).toBe(1)

    noteTurnEnd(t, 'a2', DONE, T0 + MINUTE)

    expect(activeCount(t)).toBe(0)

    noteSpawn(t, spawn({ agentId: 'b1' }), LIMITS, T0 + 2 * HOUR)

    expect(activeCount(t)).toBe(1)
    expect(ids(swarmAgents(t))).toEqual(['b1'])
  })

  test('an agent of an earlier swarm that is woken joins the current one, and keeps it on', () => {
    const t = afterOneSwarm()

    noteSpawn(t, spawn({ agentId: 'b1' }), LIMITS, T0 + 2 * HOUR)
    // Left in its old swarm it would be at work while the counts say nobody is.
    noteCallStart(t, 'a1', bash('npm test'), T0 + 2 * HOUR + SECOND)

    expect(t.swarm).toBe(2)
    expect(agentOf(t, 'a1').swarm).toBe(2)
    expect(activeCount(t)).toBe(2)

    noteTurnEnd(t, 'b1', DONE, T0 + 2 * HOUR + MINUTE)

    expect(t.swarmEndedAt).toBeNull()

    noteTurnEnd(t, 'a1', DONE, T0 + 2 * HOUR + 2 * MINUTE)

    expect(t.swarmEndedAt).toBe(T0 + 2 * HOUR + 2 * MINUTE)
  })

  test('swarmAgents lists the current swarm in the order its agents started', () => {
    const t = createTracker()

    const second = listed({ id: 'second', startTime: T0 + 300 })
    const first = listed({ id: 'first', startTime: T0 + 100 })

    syncList(t, [second, first], LIMITS, T0 + 400)
    noteSpawn(t, spawn({ agentId: 'third' }), LIMITS, T0 + 500)

    expect(ids(swarmAgents(t))).toEqual(['first', 'second', 'third'])
  })
})

describe('workflow runs one after the other', () => {
  /** Agents of one run, each given as how many seconds after T0 it starts and ends. */
  function play(...runs: [run: string, ...spans: [from: number, to: number][]][]): Tracker {
    const t = createTracker()
    const events = runs.flatMap(([run, ...spans]) =>
      spans.flatMap(([from, to], nr) => {
        const agentId = `${run}-${nr + 1}`

        return [
          { at: from, go: () => noteSpawn(t, spawn({ agentId, isWorkflow: true, run }), LIMITS, T0 + from * SECOND) },
          { at: to, go: () => noteTurnEnd(t, agentId, DONE, T0 + to * SECOND) },
        ]
      }),
    )

    events.filter(one => one.at !== Infinity).sort((a, b) => a.at - b.at).forEach(one => one.go())

    return t
  }

  const counted = (t: Tracker) => ids(swarmAgents(t))

  test('the next run, half a minute later, is counted alone', () => {
    const t = play(['wf_a', [0, 100], [0, 200]], ['wf_b', [232, Infinity], [233, Infinity]])

    expect(counted(t)).toEqual(['wf_b-1', 'wf_b-2'])
    expect([t.swarm, t.swarmEndedAt, activeCount(t)]).toEqual([2, null, 2])
  })

  test('so it is when the run before ends a second after the next one began', () => {
    const t = play(['wf_a', [0, 100], [5, 485]], ['wf_b', [484, Infinity], [484, Infinity]])

    expect(counted(t)).toEqual(['wf_b-1', 'wf_b-2'])
  })

  test('five runs in an hour leave the agents of the last one', () => {
    const t = play(
      ['wf_a', [0, 2785], [0, 2940]],
      ['wf_b', [3205, 3261], [3205, 3493]],
      ['wf_c', [3566, 3809], [3568, 3983]],
      ['wf_d', [4015, 4098], [4020, 4113], [4015, 4497]],
      ['wf_e', [4496, Infinity], [4496, Infinity], [4496, 5605]],
    )

    expect(counted(t)).toEqual(['wf_e-1', 'wf_e-2', 'wf_e-3'])
    expect(t.agents.size).toBe(12)
  })

  test('runs started together are one task, even when one is over at once', () => {
    expect(counted(play(['wf_a', [0, 5]], ['wf_b', [1, Infinity]]))).toEqual(['wf_a-1', 'wf_b-1'])
  })

  test('a run that is still at work well into the next one shares its counts', () => {
    const both = ['wf_a-1', 'wf_b-1']

    expect(counted(play(['wf_a', [0, Infinity]], ['wf_b', [100, Infinity]]))).toEqual(both)
    expect(counted(play(['wf_a', [0, 130]], ['wf_b', [100, Infinity]]))).toEqual(both)
  })

  test('the steps of one run are one task, however long it pauses between them', () => {
    const t = play(['wf_a', [0, 100], [110, 200], [200 + (2 * HOUR) / SECOND, Infinity]])

    expect(counted(t)).toEqual(['wf_a-1', 'wf_a-2', 'wf_a-3'])
    expect(t.swarm).toBe(1)
  })

  test('agents started without a workflow shortly after a run join it', () => {
    const t = play(['wf_a', [0, 100]])

    noteSpawn(t, spawn({ agentId: 'b1' }), LIMITS, T0 + 130 * SECOND)
    expect(counted(t)).toEqual(['wf_a-1', 'b1'])
  })

  test('a run leaves the agents that were started without a workflow before it', () => {
    const t = createTracker()

    noteSpawn(t, spawn({ agentId: 'a1' }), LIMITS, T0)
    noteTurnEnd(t, 'a1', DONE, T0 + MINUTE)
    noteSpawn(t, spawn({ agentId: 'b1', isWorkflow: true, run: 'wf_b' }), LIMITS, T0 + MINUTE + 30 * SECOND)

    expect(counted(t)).toEqual(['b1'])
  })
})

describe('forgetting earlier swarms', () => {
  /**
   * `count` agents, `old-0` first, that start together at `at` and end a
   * minute later, a millisecond apart and the last one first: the order they
   * ended in is not the order they are kept in.
   */
  function runAndEnd(t: Tracker, count: number, at: number): void {
    for (let i = 0; i < count; i += 1) {
      noteSpawn(t, spawn({ agentId: `old-${i}` }), LIMITS, at)
    }

    for (let i = count - 1; i >= 0; i -= 1) {
      noteTurnEnd(t, `old-${i}`, DONE, at + MINUTE + (count - 1 - i))
    }
  }

  test('past 400 records the agents of earlier swarms that ended first go, until 300 are left', () => {
    const t = createTracker()

    runAndEnd(t, 380, T0)

    for (let i = 0; i < 30; i += 1) {
      noteSpawn(t, spawn({ agentId: `new-${i}` }), LIMITS, T0 + 2 * HOUR)
    }

    expect(t.agents.size).toBe(410)

    syncList(t, [], LIMITS, T0 + 2 * HOUR + 5 * SECOND)

    // The 110 that ended first are gone: old-379 down to old-270.
    expect(t.agents.size).toBe(300)
    expect(t.agents.has('old-379')).toBe(false)
    expect(t.agents.has('old-270')).toBe(false)
    expect(t.agents.has('old-269')).toBe(true)
    expect(t.agents.has('old-0')).toBe(true)
    expect(swarmAgents(t)).toHaveLength(30)
    expect(activeCount(t)).toBe(30)
  })

  test('the current swarm is never forgotten, however large it grows', () => {
    const t = createTracker()

    runAndEnd(t, 405, T0)
    syncList(t, [], LIMITS, T0 + HOUR)

    expect(t.agents.size).toBe(405)
    expect(swarmAgents(t)).toHaveLength(405)
  })

  test('an agent of an earlier swarm stays while it is active or the list still shows it', () => {
    const t = synced(listed({ id: 'listed-1' }), listed({ id: 'listed-2' }))
    const stillListed = ['listed-1', 'listed-2'].map(id => listed({ id, status: 'completed' }))

    // The listed two end before all the others, so they would be the first to go.
    syncList(t, stillListed, LIMITS, T0 + 30 * SECOND)
    runAndEnd(t, 404, T0 + MINUTE)

    expect(t.swarm).toBe(1)

    noteSpawn(t, spawn({ agentId: 'new' }), LIMITS, T0 + 3 * HOUR)
    // The first of the others to end comes back to life.
    noteCallStart(t, 'old-403', bash('npm test'), T0 + 3 * HOUR + SECOND)

    expect(t.swarm).toBe(2)
    expect(t.agents.size).toBe(407)

    syncList(t, stillListed, LIMITS, T0 + 3 * HOUR + 5 * SECOND)

    // The 107 that go are the next to have ended: old-402 down to old-296.
    expect(t.agents.size).toBe(300)
    expect(agentOf(t, 'listed-1').swarm).toBe(1)
    expect(agentOf(t, 'listed-2').swarm).toBe(1)
    expect(agentOf(t, 'old-403').state).toBe('running')
    expect(t.agents.has('old-402')).toBe(false)
    expect(t.agents.has('old-296')).toBe(false)
    expect(t.agents.has('old-295')).toBe(true)
    // The woken one counts in the current swarm again.
    expect(ids(swarmAgents(t))).toEqual(['old-403', 'new'])
  })
})

describe('describeCall', () => {
  function summary(tool: string, input: Record<string, unknown>): string {
    return describeCall(call('c1', tool, input), '/repo', T0).summary
  }

  test('keeps the id, the tool and the time of the start', () => {
    const described = describeCall(bash('npm test', 'c7'), '/repo', T0 + SECOND)

    expect(described).toEqual({
      id: 'c7',
      tool: 'Bash',
      sig: 'Bash "npm test"',
      summary: 'npm test',
      startedAt: T0 + SECOND,
    })
  })

  test('a shell command is the same call whatever the model writes beside it', () => {
    const sig = (input: Record<string, unknown>): string => describeCall(call('c1', 'Bash', input), '/repo', T0).sig
    const command = 'npm test -- auth.spec.ts'

    expect(sig({ command, description: 'Run the auth tests again' })).toBe(sig({ command, description: 'Run the auth tests' }))
    expect(sig({ command, timeout: 120_000 })).toBe(sig({ command }))
    expect(sig({ command: 'npm test -- api.spec.ts', description: 'Run the auth tests' })).not.toBe(sig({ command }))
    // With no command to go by, the whole input tells calls apart.
    expect(sig({ description: 'one' })).not.toBe(sig({ description: 'two' }))
  })

  test('the hand-back call reads as what it is, not as the report it carries', () => {
    expect(summary('SubagentHandback', { report: 'All four runs failed with No such file or directory.' })).toBe(
      'handed back its report',
    )
  })

  test('the same input spells the same sig, whatever the order of its keys', () => {
    const one = call('c1', 'Grep', { pattern: 'TODO', path: 'src', '-n': true })
    const other = call('c2', 'Grep', { '-n': true, path: 'src', pattern: 'TODO' })

    expect(describeCall(one, '/repo', T0).sig).toBe(describeCall(other, '/repo', T0 + MINUTE).sig)
  })

  test('another input or another tool spells another sig', () => {
    const sig = (tool: string, pattern: string): string =>
      describeCall(call('c1', tool, { pattern }), '/repo', T0).sig

    expect(sig('Grep', 'TODO')).not.toBe(sig('Grep', 'FIXME'))
    expect(sig('Grep', 'TODO')).not.toBe(sig('Glob', 'TODO'))
  })

  test('a very long input gives a bounded sig that still tells inputs apart', () => {
    const long = 'x'.repeat(5000)
    const write = (id: string, input: Record<string, unknown>): string =>
      describeCall(call(id, 'Write', input), '/repo', T0).sig

    const one = write('c1', { file_path: '/repo/a.txt', content: long })
    const same = write('c2', { content: long, file_path: '/repo/a.txt' })
    const other = write('c3', { file_path: '/repo/a.txt', content: `${long}y` })

    expect(one).toHaveLength(209)
    expect(one).toBe(same)
    expect(one).not.toBe(other)
  })

  test('a sig of 300 characters is kept whole, and one more character gets it cut', () => {
    const whole = `Bash "${'x'.repeat(293)}"`
    const cut = describeCall(bash('x'.repeat(294)), '/repo', T0).sig

    expect(whole).toHaveLength(300)
    expect(describeCall(bash('x'.repeat(293)), '/repo', T0).sig).toBe(whole)
    expect(cut).toHaveLength(209)
    expect(cut.slice(0, 201)).toBe(`${whole.slice(0, 200)}#`)
  })

  test('a command is told by its own description, and by itself without its long paths', () => {
    const about = (input: Record<string, unknown>) => describeCall(call('c1', 'Bash', input), '/repo', T0).about
    const command = 'cd /Users/me/go/pkg/mod/driver@v2.11.0 && sed -n 85,120p /Users/me/go/pkg/mod/driver@v2.11.0/doc.go'

    expect(about({ command, description: 'Read how the driver retries writes' })).toBe('Read how the driver retries writes')
    expect(about({ command })).toBe('sed -n 85,120p doc.go')
    expect(about({ command: 'cat ~/work/notes/plan.md | grep "a/b/c/d" src/lib/x.ts' })).toBe('cat plan.md | grep "a/b/c/d" src/lib/x.ts')
    // Nothing to add: the summary says it all.
    expect(about({ command: 'npm test' })).toBeUndefined()
  })

  test('what a command sets up first is left out, and what it does is kept', () => {
    const about = (command: string) => describeCall(call('c1', 'Bash', { command }), '/repo', T0).about

    expect(about("export GOFLAGS='-trimpath -p=3'\nW=memorydb\ncp -r base $W")).toBe('cp -r base $W')
    expect(about('cd /a/b && export A=1 B="x y" && set -euo pipefail; git status')).toBe('git status')
    expect(about('W=$(mktemp -d); ls "$W"')).toBe('ls "$W"')
    // One that runs with a value set, or does nothing else, is the command itself.
    expect(about('CI=1 npm test')).toBeUndefined()
    expect(about('export A=1')).toBeUndefined()
  })

  test('an ask that had to be cut is kept whole beside it', () => {
    const command = `git push origin ${'feature-branch '.repeat(12)}`.trim()
    const t = spawned()

    noteAsk(t, 'a1', call('c1', 'Bash', { command }), T0)
    noteAsk(t, 'a1', call('c2', 'Bash', { command: 'git push' }), T0)

    expect(agentOf(t).asks[0]?.what.length).toBeLessThan(110)
    expect(agentOf(t).asks[0]?.full).toBe(`wants to run ${command}`)
    expect(agentOf(t).asks[1]?.full).toBeUndefined()
  })

  test('evidence keeps the command itself, whatever the description says', () => {
    const t = spawned()

    noteCallStart(t, 'a1', call('c1', 'Bash', { command: 'npm test', description: 'Check that all is well' }), T0 + SECOND)

    expect(agentOf(t).running[0]?.summary).toBe('npm test')
    expect(agentOf(t).doing?.what).toBe('Check that all is well')
  })

  test('the Bash summary leaves out the change of folder it opens with', () => {
    expect(summary('Bash', { command: 'cd /Users/me/go/pkg/mod/driver@v2.11.0 && sed -n 1,9p doc.go' })).toBe('sed -n 1,9p doc.go')
    expect(summary('Bash', { command: 'cd "/a b/c"; npm test' })).toBe('npm test')
    // All there is to it, or not its start: kept.
    expect(summary('Bash', { command: 'cd src' })).toBe('cd src')
    expect(summary('Bash', { command: 'ls && cd src && ls' })).toBe('ls && cd src && ls')
  })

  test('the Bash summary is the command on one line, cut when it is long', () => {
    expect(summary('Bash', { command: 'npm test \\\n  --watch' })).toBe('npm test \\ --watch')
    expect(Array.from(summary('Bash', { command: 'x'.repeat(200) }))).toHaveLength(80)
  })

  test('a file tool is summed up by what it does to which file', () => {
    expect(summary('Edit', { file_path: '/repo/src/a.ts' })).toBe('edit src/a.ts')
    expect(summary('Write', { file_path: 'docs/plan.md' })).toBe('write docs/plan.md')
    expect(summary('Read', { file_path: '/etc/ssl/certs/root/ca.pem' })).toBe('read .../certs/root/ca.pem')
    expect(summary('NotebookEdit', { notebook_path: '/repo/lab/run.ipynb' })).toBe('edit lab/run.ipynb')
  })

  test('searches, spawns and any other tool are summed up by their first words', () => {
    expect(summary('Grep', { pattern: 'TODO|FIXME', path: 'src' })).toBe('Grep TODO|FIXME')
    expect(summary('Glob', { pattern: '**/*.test.ts' })).toBe('Glob **/*.test.ts')
    expect(summary('Agent', { prompt: 'Read every file.', description: 'Audit the auth flow' })).toBe(
      'agent: Audit the auth flow',
    )
    expect(summary('WebFetch', { url: 'https://example.com/docs', prompt: 'What changed?' })).toBe(
      'reading example.com/docs',
    )
    // The site and the page are what tells one address from another.
    expect(summary('WebFetch', { url: 'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/failover.html?x=1#top' })).toBe(
      'reading docs.aws.amazon.com/.../failover.html',
    )
    expect(summary('WebSearch', { query: 'nat gateway price' })).toBe('searching "nat gateway price"')
    expect(summary('mcp__github__create_issue', { draft: true, title: 'Login fails on Safari' })).toBe(
      'mcp__github__create_issue Login fails on Safari',
    )
  })

  test('a call that names nothing readable is summed up by its tool', () => {
    expect(summary('Bash', {})).toBe('Bash')
    expect(summary('Bash', { command: 42 })).toBe('Bash')
    expect(summary('Edit', { file_path: '' })).toBe('Edit')
    expect(summary('Grep', {})).toBe('Grep')
    expect(summary('Agent', {})).toBe('Agent')
    expect(summary('TodoWrite', { todos: [] })).toBe('TodoWrite')
  })

  test('an id is never the words of a summary', () => {
    expect(summary('TaskOutput', { task_id: 'a1b2c3d4e5f60718', block: true })).toBe('TaskOutput')
    expect(summary('SendMessage', { to: 'agent-0f3a9c21bb', message: 'Check the tests too' })).toBe(
      'SendMessage Check the tests too',
    )
  })

  test('a summary is never longer than 100 characters', () => {
    const tool = `mcp__${'x'.repeat(70)}`

    expect(Array.from(summary(tool, { query: 'y'.repeat(70) }))).toHaveLength(100)
  })

  test('edits is the absolute path for Edit, Write and NotebookEdit', () => {
    const edits = (tool: string, input: Record<string, unknown>): string | undefined =>
      describeCall(call('c1', tool, input), '/repo', T0).edits

    expect(edits('Edit', { file_path: '/repo/src/a.ts' })).toBe('/repo/src/a.ts')
    expect(edits('Write', { file_path: 'docs/./plan.md' })).toBe('/repo/docs/plan.md')
    expect(edits('NotebookEdit', { notebook_path: 'lab/run.ipynb' })).toBe('/repo/lab/run.ipynb')
  })

  test('a relative path stays relative while the folder is not known', () => {
    for (const cwd of [undefined, '']) {
      const described = describeCall(edit('./src/a.ts'), cwd, T0)

      expect(described.edits).toBe('src/a.ts')
      expect(described.summary).toBe('edit src/a.ts')
    }
  })

  test('edits is absent for Bash and Read, and for an edit that names no file', () => {
    const keys = (tool: string, input: Record<string, unknown>): string[] =>
      Object.keys(describeCall(call('c1', tool, input), '/repo', T0))

    expect(keys('Bash', { command: 'sed -i s/a/b/ a.ts', file_path: '/repo/a.ts' })).not.toContain('edits')
    expect(keys('Read', { file_path: '/repo/src/a.ts' })).not.toContain('edits')
    expect(keys('Edit', { file_path: '' })).not.toContain('edits')
    expect(keys('Write', { file_path: 12 })).not.toContain('edits')
  })

  test('a command holding line breaks and an escape sequence gives one clean line', () => {
    const line = summary('Bash', { command: 'echo one\n\techo \u001b[31mtwo\u001b[0m\r\n' })

    expect(line).toBe('echo one echo two')
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/)
  })

  test('a path holding an escape sequence is drawn without it', () => {
    const line = summary('Edit', { file_path: '/repo/src/\u001b[2Jevil\n.ts' })

    expect(line).toBe('edit src/ evil .ts')
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/)
  })
})

describe('askAtAGlance', () => {
  const COPY = 'P=/private/tmp/claude-501/s/751646899292/scratchpad/ceph\ncp -R /Users/me/ceph/tests "$P"'
  const ask = (input: Record<string, unknown>) => askAtAGlance('Bash', input, '/repo')

  test('a long command is told by what the agent wrote beside it', () => {
    expect(ask({ command: COPY, description: 'Copy the Ceph test files.' })).toBe('wants to copy the Ceph test files')
    // Not a thing to do, or nothing at all: then its first step that does something, without the long paths.
    expect(ask({ command: COPY, description: 'Running the tests' })).toBe('wants to run cp -R tests "$P"')
    expect(ask({ command: COPY })).toBe('wants to run cp -R tests "$P"')
  })

  test('a short one is told as it is, and any other tool as before', () => {
    expect(ask({ command: 'git push origin main', description: 'Share the work' })).toBe('wants to run git push origin main')
    expect(askAtAGlance('Edit', { file_path: '/repo/src/a.ts', description: 'Fix it' }, '/repo')).toBe('wants to edit src/a.ts')
    expect(ask({ command: 42, description: 'Copy it' })).toBe('wants to use Bash')
  })

  test('the command itself is kept beside it, for the opened row', () => {
    const t = spawned()

    noteAsk(t, 'a1', call('c1', 'Bash', { command: COPY, description: 'Copy the Ceph test files' }), T0)

    expect(agentOf(t).asks[0]).toMatchObject({
      what: 'wants to copy the Ceph test files',
      full: `wants to run ${COPY.replace('\n', ' ')}`,
    })
  })
})

describe('describeAsk', () => {
  /** What an agent working in /repo is said to be asking. */
  function ask(tool: string, input: Record<string, unknown>): string {
    return describeAsk(tool, input, '/repo')
  }

  test('says what a tool wants to do', () => {
    expect(ask('Bash', { command: 'git push origin main' })).toBe('wants to run git push origin main')
    expect(ask('Edit', { file_path: '/repo/src/a.ts' })).toBe('wants to edit src/a.ts')
    expect(ask('NotebookEdit', { notebook_path: 'lab/run.ipynb' })).toBe('wants to edit lab/run.ipynb')
    expect(ask('Write', { file_path: 'docs/plan.md' })).toBe('wants to write docs/plan.md')
    expect(ask('Read', { file_path: '/home/me/.ssh/config' })).toBe('wants to read .../me/.ssh/config')
    expect(ask('WebFetch', { url: 'https://example.com/a' })).toBe('wants to fetch https://example.com/a')
    expect(ask('WebSearch', { query: 'bun test' })).toBe('wants to search the web for "bun test"')
  })

  test('names any other tool as it is called', () => {
    expect(ask('mcp__github__create_issue', { title: 'Bug' })).toBe('wants to use mcp__github__create_issue')
    expect(describeAsk('Skill', { skill: 'deploy' }, undefined)).toBe('wants to use Skill')
  })

  test('puts a question in its own words and counts the others', () => {
    const drop = { question: 'Drop the users table?', header: 'Schema', options: [], multiSelect: false }
    const keep = { question: 'Keep the backups?', header: 'Backups', options: [], multiSelect: false }

    expect(ask('AskUserQuestion', { questions: [drop] })).toBe('asks "Drop the users table?"')
    expect(ask('AskUserQuestion', { questions: [keep, drop] })).toBe('asks "Keep the backups?" (+1 more)')
    expect(ask('AskUserQuestion', { questions: [keep, drop, drop] })).toBe(
      'asks "Keep the backups?" (+2 more)',
    )
    expect(ask('AskUserQuestion', {})).toBe('asks a question')
    expect(ask('ExitPlanMode', { plan: '1. Rewrite the parser' })).toBe('wants its plan approved')
  })

  test('falls back to plain wording when the input is of the wrong type', () => {
    expect(ask('Bash', { command: 42 })).toBe('wants to use Bash')
    expect(ask('Edit', { file_path: 7 })).toBe('wants to use Edit')
    expect(ask('Write', { file_path: null })).toBe('wants to use Write')
    expect(ask('WebFetch', { url: { href: 'https://example.com' } })).toBe('wants to use WebFetch')
    expect(ask('WebSearch', { query: ['bun', 'test'] })).toBe('wants to use WebSearch')
    expect(ask('AskUserQuestion', { questions: 'Drop it?' })).toBe('asks a question')
    expect(ask('AskUserQuestion', { questions: [{ question: 5 }] })).toBe('asks a question')
  })

  test('keeps what it says to one clean line of bounded length', () => {
    const long = 'x'.repeat(300)
    const length = (said: string): number => Array.from(said).length
    const run = ask('Bash', { command: `rm -rf build\n\u001b[2J${long}` })
    const question = ask('AskUserQuestion', { questions: [{ question: `Sure?\n${long}` }] })

    expect(run).toMatch(/^wants to run rm -rf build x+\u2026$/)
    expect(length(run)).toBe('wants to run '.length + 90)
    expect(question).toMatch(/^asks "Sure\? x+\u2026"$/)
    expect(length(question)).toBe('asks ""'.length + 90)
    expect(length(ask('Edit', { file_path: `/repo/${long}.ts` }))).toBe('wants to edit '.length + 90)
    expect(length(ask('WebFetch', { url: `https://${long}` }))).toBe('wants to fetch '.length + 90)
    expect(length(ask('WebSearch', { query: long }))).toBe('wants to search the web for ""'.length + 70)
    expect(length(ask(`mcp__${long}`, {}))).toBe('wants to use '.length + 60)
  })
})

describe('odd input', () => {
  /** Hands a value over in place of whatever the types promise, as a hook might be handed it. */
  function odd<T>(value: unknown): T {
    return value as T
  }

  test('a call note with fields missing or of the wrong type is still described', () => {
    const bare = describeCall(odd({ id: 'c1', tool: 'Bash' }), '/repo', T0)
    const list = describeCall(odd({ id: 'c1', tool: 'Notify', input: ['hello'] }), '/repo', T0)
    const wrong = describeCall(odd({ id: 7, tool: null, input: 'ls' }), undefined, T0)
    const none = describeCall(odd(undefined), undefined, T0)

    expect(bare.summary).toBe('Bash')
    expect(list.summary).toBe('Notify')
    expect(wrong.id).toBe('')
    expect(wrong.summary).toBe('a tool')
    expect(none.summary).toBe('a tool')
    expect(none.startedAt).toBe(T0)
    expect(describeAsk(odd(undefined), odd(undefined), undefined)).toBe('wants to use a tool')
  })

  test('events with broken notes neither throw nor leave a broken record', () => {
    const t = spawned()

    for (const note of [undefined, null, 42, 'call', {}, { id: 7 }, { id: '' }]) {
      noteCallStart(t, 'a1', odd(note), T0 + SECOND)
      noteAsk(t, 'a1', odd(note), T0 + SECOND)
    }

    expect(agentOf(t).running).toEqual([])
    expect(agentOf(t).asks).toEqual([])

    // An id is enough to follow a call, whatever else is missing.
    noteCallStart(t, 'a1', odd({ id: 'c1' }), T0 + 2 * SECOND)
    noteAsk(t, 'a1', odd({ id: 'c1', tool: 9, input: [] }), T0 + 2 * SECOND)

    expect(agentOf(t).running[0]?.summary).toBe('a tool')
    expect(agentOf(t).asks[0]?.what).toBe('wants to use a tool')

    noteCallAllowed(t, 'a1', odd(undefined), T0 + 3 * SECOND)
    noteCallEnd(t, 'a1', 'c1', odd('yes'), T0 + 4 * SECOND)

    expect(agentOf(t).recent[0]?.failed).toBe(false)
    expect(agentOf(t).asks).toEqual([])
    expect(agentOf(t).lastActivityAt).toBe(T0 + 4 * SECOND)
  })

  test('a broken turn end still ends the turn', () => {
    const t = spawned()

    noteTurnEnd(t, 'a1', odd(undefined), T0 + MINUTE)

    expect(agentOf(t).state).toBe('completed')
    expect(agentOf(t).endedAt).toBe(T0 + MINUTE)

    noteTurnEnd(t, 'a1', odd({ answer: 12, reason: 'timeout' }), T0 + 2 * MINUTE)

    expect(agentOf(t).state).toBe('completed')
    expect(Object.keys(agentOf(t))).not.toContain('answer')
    expect(Object.keys(agentOf(t))).not.toContain('endReason')
  })

  test('a spawn or a list entry that names no agent creates nothing', () => {
    const t = createTracker()

    for (const note of [undefined, null, 'a1', {}, { agentId: 7 }, { agentId: '' }]) {
      noteSpawn(t, odd(note), LIMITS, T0)
    }

    syncList(t, odd([undefined, null, 'a1', {}, { id: 7 }, { id: '' }]), LIMITS, T0)

    expect(t.agents.size).toBe(0)
    expect(t.swarmEndedAt).toBeNull()
  })

  test('a list entry with broken fields still makes and keeps a sound record', () => {
    const t = createTracker()
    const sound = {
      id: 'a1',
      description: '',
      type: '',
      isListed: true,
      isWorkflow: false,
      state: 'running',
      startedAt: T0,
      metAt: T0,
      lastActivityAt: T0,
      tokenCount: 0,
      running: [],
      recent: [],
      edited: {},
      asks: [],
      swarm: 1,
    }

    const first = { id: 'a1', status: 'paused', startTime: 'soon', tokenCount: null, label: 4 }
    const second = { id: 'a1', status: 7, tokenCount: 'many', lastRequestAt: 'now' }

    syncList(t, odd([first]), LIMITS, T0)

    expect(agentOf(t)).toEqual(sound)

    syncList(t, odd([second]), LIMITS, T0 + MINUTE)

    expect(agentOf(t)).toEqual(sound)
  })

  test('an input that cannot be spelled is taken as one of a kind', () => {
    const one = describeCall(call('c1', 'Count', { upTo: BigInt(10) }), '/repo', T0)
    const two = describeCall(call('c2', 'Count', { upTo: BigInt(10) }), '/repo', T0)

    expect(one.summary).toBe('Count')
    expect(one.sig).not.toBe(two.sig)
  })

  test('no function throws, whatever it is handed in whatever place', () => {
    const t = spawned()
    const junk = [undefined, null, 0, NaN, '', 'junk', true, [], {}, BigInt(1), Symbol('junk'), () => 'junk']

    for (const a of junk) {
      for (const b of junk) {
        noteSpawn(t, odd(a), LIMITS, T0)
        noteSpawn(t, odd({ agentId: a, description: b, type: a, prompt: b, name: a, cwd: b }), LIMITS, T0)
        noteCallStart(t, odd(a), odd(b), T0)
        noteCallStart(t, 'a1', odd({ id: a, tool: b, input: a }), T0)
        noteCallStart(t, 'a1', odd({ id: 'junk', tool: a, input: b }), T0)
        noteAsk(t, odd(a), odd(b), T0)
        noteAsk(t, 'a1', odd({ id: 'junk', tool: a, input: { command: b, file_path: a } }), T0)
        noteCallAllowed(t, odd(a), odd(b), T0)
        noteCallAllowed(t, 'a1', odd(a), T0)
        noteCallEnd(t, odd(a), odd(b), odd(a), T0)
        noteCallEnd(t, 'a1', 'junk', odd(b), T0)
        noteTurnEnd(t, odd(a), odd(b), T0)
        noteTurnEnd(t, 'a1', odd({ answer: a, reason: b }), T0)
        syncList(t, odd(a), LIMITS, T0)
        syncList(t, odd([a, { id: a }, { id: 'l1', status: a, startTime: b, tokenCount: a }]), LIMITS, T0)
        syncList(t, odd([{ id: 'l1', label: a, lastRequestAt: b, cwd: a, name: b }]), LIMITS, T0)
        describeCall(odd({ id: a, tool: b, input: a }), odd(b), T0)
        describeCall(odd({ id: 'junk', tool: 'Edit', input: { file_path: a, command: b } }), odd(a), T0)
        describeAsk(odd(a), odd(b), odd(a))
        describeAsk('AskUserQuestion', odd({ questions: [{ question: a }, b] }), odd(b))
      }
    }

    // The only agents are the ones something named and still accounts for: 'junk' was
    // listed once and then left the list with no word of its end, so it is forgotten.
    expect(ids([...t.agents.values()]).sort()).toEqual(['a1', 'l1'])

    for (const agent of t.agents.values()) {
      expect(['running', 'completed']).toContain(agent.state)
      expect(Number.isFinite(agent.startedAt + agent.lastActivityAt + agent.tokenCount)).toBe(true)
      expect(typeof agent.description).toBe('string')
      expect(agent.recent.length <= 60).toBe(true)
    }
  })

  test('a list that could not be read ends nobody', () => {
    const t = synced(listed())

    syncList(t, odd(undefined), LIMITS, T0 + MINUTE)

    expect(agentOf(t).state).toBe('running')
    expect(t.swarmEndedAt).toBeNull()
  })
})
