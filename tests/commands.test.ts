import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Ask, Call, Limits, Problem } from '../types'

import { nameAgents } from '../hooks/agents'
import type { Named } from '../hooks/commands'
import {
  MESSAGE_MAX,
  agentCard,
  askText,
  findAgent,
  listNames,
  messageLength,
  parseCommand,
  splitAsk,
} from '../hooks/commands'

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

const ID = 'a1b2c3d4e5f60718'
const MINUTE = 60_000
const NOW = 1_800_000_000_000

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: ID,
    description: 'Scan the dependencies',
    type: 'general-purpose',
    isListed: true,
    isWorkflow: false,
    state: 'running',
    startedAt: NOW - 3 * MINUTE,
    lastActivityAt: NOW - MINUTE,
    tokenCount: 0,
    running: [],
    recent: [],
    edited: {},
    asks: [],
    swarm: 1,
    ...over,
  }
}

function call(over: Partial<Call> = {}): Call {
  return {
    id: 'call-1',
    tool: 'Bash',
    sig: 'Bash {"command":"npm test"}',
    summary: 'npm test',
    startedAt: NOW - 2 * MINUTE,
    ...over,
  }
}

function problem(over: Partial<Problem> = {}): Problem {
  return {
    key: `stalled:${ID}`,
    kind: 'stalled',
    agentIds: [ID],
    evidence: 'quiet for 7m with no tool running',
    ...over,
  }
}

/** Agents as they are named on screen, with the ids id-1, id-2 and so on. */
function named(...names: string[]): Named[] {
  return names.map((name, index) => ({ id: `id-${index + 1}`, name }))
}

/** The lines of one agent's card. */
function card(
  subject: Agent,
  over: { name?: string; problems?: Problem[]; finding?: string; latest?: string } = {},
): string[] {
  return agentCard({
    agent: subject,
    name: over.name ?? 'api-docs',
    problems: over.problems ?? [],
    finding: over.finding ?? null,
    latest: over.latest ?? null,
    limits: LIMITS,
    now: NOW,
  }).split('\n')
}

describe('parseCommand', () => {
  test('nothing typed opens the pane', () => {
    expect(parseCommand('')).toEqual({ kind: 'open' })
    expect(parseCommand('   ')).toEqual({ kind: 'open' })
  })

  test('ask and more is an ask, with the rest kept as typed', () => {
    expect(parseCommand('ask api-docs how far along?')).toEqual({ kind: 'ask', rest: 'api-docs how far along?' })
  })

  test('the verb counts in any letter case', () => {
    expect(parseCommand('ASK x hi')).toEqual({ kind: 'ask', rest: 'x hi' })
    expect(parseCommand('Ask x hi')).toEqual({ kind: 'ask', rest: 'x hi' })
  })

  test('ask alone is an ask with an empty rest', () => {
    expect(parseCommand('ask')).toEqual({ kind: 'ask', rest: '' })
    expect(parseCommand('  ask  ')).toEqual({ kind: 'ask', rest: '' })
  })

  test('a word that only starts with ask is an agent, not the verb', () => {
    expect(parseCommand('asker')).toEqual({ kind: 'agent', query: 'asker' })
    expect(parseCommand('ask-me')).toEqual({ kind: 'agent', query: 'ask-me' })
    expect(parseCommand('asker of questions')).toEqual({ kind: 'agent', query: 'asker of questions' })
  })

  test('anything else is an agent query', () => {
    expect(parseCommand('api-docs')).toEqual({ kind: 'agent', query: 'api-docs' })
    expect(parseCommand('Research pane, UI and commands API')).toEqual({
      kind: 'agent',
      query: 'Research pane, UI and commands API',
    })
  })

  test('spaces around what was typed are dropped', () => {
    expect(parseCommand('  api-docs  ')).toEqual({ kind: 'agent', query: 'api-docs' })
    expect(parseCommand('  ask   api-docs how far?  ')).toEqual({ kind: 'ask', rest: 'api-docs how far?' })
    expect(parseCommand('ask\tapi-docs hi')).toEqual({ kind: 'ask', rest: 'api-docs hi' })
  })
})

describe('findAgent', () => {
  test('a full name beats a name that only starts with the query', () => {
    expect(findAgent('api', named('api-docs', 'api'))).toEqual({ kind: 'one', id: 'id-2', name: 'api', rest: '' })
  })

  test('the start of one name is enough', () => {
    expect(findAgent('api-d', named('api-docs', 'api-tests'))).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api-docs',
      rest: '',
    })
  })

  test('a part of one name is enough when no name starts with it', () => {
    expect(findAgent('tests', named('api-docs', 'api-tests'))).toEqual({
      kind: 'one',
      id: 'id-2',
      name: 'api-tests',
      rest: '',
    })
  })

  test('a name that starts with the query beats one that only contains it', () => {
    expect(findAgent('tests', named('api-tests', 'tests for the pane'))).toEqual({
      kind: 'one',
      id: 'id-2',
      name: 'tests for the pane',
      rest: '',
    })
  })

  test('a start that several names share names them all, in the order given', () => {
    expect(findAgent('api', named('api-tests', 'pane', 'api-docs'))).toEqual({
      kind: 'many',
      names: ['api-tests', 'api-docs'],
    })
  })

  test('a part that several names share names them all too', () => {
    expect(findAgent('docs', named('api-docs', 'pane docs', 'tracker'))).toEqual({
      kind: 'many',
      names: ['api-docs', 'pane docs'],
    })
  })

  test('nothing fits a name that no agent has', () => {
    expect(findAgent('database', named('api-docs', 'api-tests'))).toEqual({ kind: 'none' })
    expect(findAgent('api', [])).toEqual({ kind: 'none' })
  })

  test('letter case and extra spaces do not matter', () => {
    const agents = named('Research pane, UI and commands API', 'Build the tracker')

    expect(findAgent('  research   PANE, ui and Commands api ', agents)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'Research pane, UI and commands API',
      rest: '',
    })
    expect(findAgent('BUILD  THE', agents)).toEqual({ kind: 'one', id: 'id-2', name: 'Build the tracker', rest: '' })
  })

  test('a query in quotes is read without them', () => {
    const agents = named('api docs writer', 'api tests')

    expect(findAgent('"api docs writer"', agents)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: '',
    })
    expect(findAgent("'api tests'", agents)).toEqual({ kind: 'one', id: 'id-2', name: 'api tests', rest: '' })
    expect(findAgent('" api docs "', agents)).toEqual({ kind: 'one', id: 'id-1', name: 'api docs writer', rest: '' })
  })

  test('an empty query finds nobody', () => {
    const agents = named('api-docs', 'api-tests')

    expect(findAgent('', agents)).toEqual({ kind: 'none' })
    expect(findAgent('   ', agents)).toEqual({ kind: 'none' })
    expect(findAgent('""', agents)).toEqual({ kind: 'none' })
  })

  test('agents told apart by a number are found by their own name', () => {
    const agents = named('scout', 'scout #2', 'scout #3')

    expect(findAgent('scout', agents)).toEqual({ kind: 'one', id: 'id-1', name: 'scout', rest: '' })
    expect(findAgent('scout #2', agents)).toEqual({ kind: 'one', id: 'id-2', name: 'scout #2', rest: '' })
    expect(findAgent('sco', agents)).toEqual({ kind: 'many', names: ['scout', 'scout #2', 'scout #3'] })
  })
})

describe('splitAsk', () => {
  const writers = named('api docs writer', 'api tests')
  const pair = named('api-docs', 'api-tests')

  test('a one-word name and a message', () => {
    expect(splitAsk('api-docs how far along?', pair)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api-docs',
      rest: 'how far along?',
    })
  })

  test('a name of several words, with the rest as the message', () => {
    expect(splitAsk('api docs writer please stop', writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: 'please stop',
    })
    expect(
      splitAsk('research pane, ui and commands api what did you find?', named('Research pane, UI and commands API')),
    ).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'Research pane, UI and commands API',
      rest: 'what did you find?',
    })
  })

  test('a name cut short on screen is found by the part that shows', () => {
    const agents = named('Research pane, UI and comma\u2026', 'Build the tracker')

    expect(splitAsk('Research pane, UI and comma what did you find?', agents)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'Research pane, UI and comma\u2026',
      rest: 'what did you find?',
    })
    expect(splitAsk('research what did you find?', agents)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'Research pane, UI and comma\u2026',
      rest: 'what did you find?',
    })
  })

  test('a line that two full names could both start is not guessed at', () => {
    // "api" told "docs are missing", or "api docs" told "are missing"? Nothing is sent.
    expect(splitAsk('api docs are missing', named('api', 'api docs'))).toEqual({
      kind: 'many',
      names: ['api docs', 'api'],
    })
  })

  test('a full name wins over names that only start with the first word', () => {
    expect(splitAsk('api stop now', named('api-docs', 'api', 'api-tests'))).toEqual({
      kind: 'one',
      id: 'id-2',
      name: 'api',
      rest: 'stop now',
    })
  })

  test('the start of a name is enough', () => {
    expect(splitAsk('api-d what is left?', pair)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api-docs',
      rest: 'what is left?',
    })
    expect(splitAsk('api docs please stop', writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: 'please stop',
    })
  })

  test('a word from the middle of a name is not enough to send to it', () => {
    expect(splitAsk('writer please stop', writers)).toEqual({ kind: 'none' })
  })

  test('an ordinary sentence never finds an agent by the letters inside its name', () => {
    const agents = named('dep-scan', 'api-docs')

    // "can" is inside "dep-scan", "do" inside "api-docs", and "a" starts one of them.
    expect(splitAsk('can you all stop?', agents)).toEqual({ kind: 'none' })
    expect(splitAsk('do they need more time', agents)).toEqual({ kind: 'none' })
    expect(splitAsk('a quick status please', agents)).toEqual({ kind: 'none' })
    expect(splitAsk('ap status please', agents)).toEqual({ kind: 'none' })
  })

  test('agents that share a name are never picked between: the bare name means all of them', () => {
    const agents = named('api-docs', 'api-docs #2', 'lint')

    expect(splitAsk('api-docs how far along are you?', agents)).toEqual({
      kind: 'many',
      names: ['api-docs #1', 'api-docs #2'],
    })
    expect(splitAsk('api-docs #2 how far along are you?', agents)).toEqual({
      kind: 'one',
      id: 'id-2',
      name: 'api-docs #2',
      rest: 'how far along are you?',
    })
    expect(splitAsk('api-docs #1 which version?', agents)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api-docs',
      rest: 'which version?',
    })
    // With no copies there is no "#1".
    expect(splitAsk('lint #1 stop', agents)).toEqual({ kind: 'one', id: 'id-3', name: 'lint', rest: '#1 stop' })
  })

  test('a name that starts with the first word wins over one that holds more of the words', () => {
    expect(splitAsk('docs api stop', named('the docs api', 'docs writer'))).toEqual({
      kind: 'one',
      id: 'id-2',
      name: 'docs writer',
      rest: 'api stop',
    })
  })

  test('two full names that fit the same words name both', () => {
    expect(splitAsk('api docs', named('api', 'api docs'))).toEqual({ kind: 'many', names: ['api docs', 'api'] })
  })

  test('a first word that several names share names them all', () => {
    expect(splitAsk('api stop now', pair)).toEqual({ kind: 'many', names: ['api-docs', 'api-tests'] })
  })

  test('a name no agent has finds nobody', () => {
    expect(splitAsk('database stop now', pair)).toEqual({ kind: 'none' })
    expect(splitAsk('api-docs stop now', [])).toEqual({ kind: 'none' })
  })

  test('a name in quotes may hold spaces, and the message follows it', () => {
    expect(splitAsk('"api docs writer" please stop', writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: 'please stop',
    })
    // In quotes it is the full name or nothing.
    expect(splitAsk("'api docs'   are you done?", writers)).toEqual({ kind: 'none' })
    expect(splitAsk("'API Docs Writer'   are you done?", writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: 'are you done?',
    })
  })

  test('quotes settle where the name ends', () => {
    expect(splitAsk('"api" docs are missing', named('api', 'api docs'))).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api',
      rest: 'docs are missing',
    })
  })

  test('a name in quotes that fits several agents, or none, is not guessed at', () => {
    expect(splitAsk('"api" stop', pair)).toEqual({ kind: 'none' })
    expect(splitAsk('"database" stop', pair)).toEqual({ kind: 'none' })
  })

  test('a name with no message gives the agent and an empty rest', () => {
    expect(splitAsk('api-docs', pair)).toEqual({ kind: 'one', id: 'id-1', name: 'api-docs', rest: '' })
    expect(splitAsk('api-d', pair)).toEqual({ kind: 'one', id: 'id-1', name: 'api-docs', rest: '' })
    expect(splitAsk('"api docs writer"', writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: '',
    })
  })

  test('a full name of several words is never cut into a name and a message', () => {
    expect(splitAsk('api docs writer', writers)).toEqual({ kind: 'one', id: 'id-1', name: 'api docs writer', rest: '' })
    expect(splitAsk('API  Docs Writer', named('api docs writer', 'api docs reader'))).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: '',
    })
  })

  test('one word that several names share, with no message, names them so the person can choose', () => {
    expect(splitAsk('api', pair)).toEqual({ kind: 'many', names: ['api-docs', 'api-tests'] })
    // Too short to stand for anyone.
    expect(splitAsk('ap', pair)).toEqual({ kind: 'none' })
  })

  test('the message keeps its words in order and as they were typed', () => {
    expect(splitAsk('API-DOCS First do THIS, then that, then report', pair)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api-docs',
      rest: 'First do THIS, then that, then report',
    })
  })

  test('the message keeps its own spacing and line breaks', () => {
    expect(splitAsk('  api   docs   writer   use this:\n  a = 1\n  b  =  2  ', writers)).toEqual({
      kind: 'one',
      id: 'id-1',
      name: 'api docs writer',
      rest: 'use this:\n  a = 1\n  b  =  2',
    })
  })

  test('a long message comes back whole', () => {
    const message = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ')

    expect(splitAsk(`api-docs ${message}`, pair)).toEqual({ kind: 'one', id: 'id-1', name: 'api-docs', rest: message })
    expect(splitAsk(message, pair)).toEqual({ kind: 'none' })
  })

  test('an empty string finds nobody', () => {
    expect(splitAsk('', pair)).toEqual({ kind: 'none' })
    expect(splitAsk('   ', pair)).toEqual({ kind: 'none' })
  })
})

describe('agentCard', () => {
  const push: Ask = { id: 'call-7', what: 'wants to run git push', since: NOW - 4 * MINUTE }
  const fresh = agent()
  const busy = agent({
    startedAt: NOW - 12 * MINUTE,
    prompt: 'List every outdated package.',
    label: 'Reading package.json',
    running: [
      call({ id: 'call-2', summary: 'npm outdated', startedAt: NOW - 2 * MINUTE }),
      call({ id: 'call-3', summary: 'npm audit', startedAt: NOW - MINUTE }),
    ],
    recent: [call({ summary: 'read package.json', startedAt: NOW - 5 * MINUTE, endedAt: NOW - 5 * MINUTE })],
  })
  const needy = agent({ asks: [push, { id: 'call-8', what: 'asks "Drop the table?"', since: NOW - MINUTE }] })
  const done = agent({
    state: 'completed',
    startedAt: NOW - 20 * MINUTE,
    endedAt: NOW - 5 * MINUTE,
    answer: 'Everything is current except two packages.\n\nDetails follow.',
    endReason: 'answer',
    recent: [call({ summary: 'npm outdated', startedAt: NOW - 7 * MINUTE, endedAt: NOW - 6 * MINUTE })],
  })
  const failed = agent({
    state: 'failed',
    endedAt: NOW - 2 * MINUTE,
    endReason: 'error',
    recent: [call({ startedAt: NOW - 3 * MINUTE, endedAt: NOW - 3 * MINUTE, failed: true })],
  })
  const killed = agent({ state: 'killed' })
  const finding = 'Two packages are a major version behind.'

  test('a fresh running agent', () => {
    expect(card(fresh)).toEqual([
      'api-docs (general-purpose): working for 3m',
      'Task: Scan the dependencies',
      'Nothing else seen from it yet.',
    ])
  })

  test('a busy agent shows its oldest call in flight and its progress', () => {
    expect(card(busy)).toEqual([
      'api-docs (general-purpose): working for 12m',
      'Task: Scan the dependencies: List every outdated package.',
      'Now: running npm outdated for 2m',
      'Latest: Reading package.json',
    ])
  })

  test('its latest message wins over its progress summary', () => {
    expect(card(busy, { latest: 'Three packages checked,\nnine to go.' })[3]).toBe(
      'Latest: Three packages checked, nine to go.',
    )
    expect(card(busy, { latest: '   ' })[3]).toBe('Latest: Reading package.json')
  })

  test('an agent that needs you says what its oldest ask wants', () => {
    expect(card(needy)).toEqual([
      'api-docs (general-purpose): needs you, wants to run git push (4m)',
      'Task: Scan the dependencies',
      'Nothing else seen from it yet.',
    ])
  })

  test('an ask that may still be settled without the person does not count yet', () => {
    const asking = agent({ asks: [{ ...push, since: NOW - 2000 }] })

    expect(card(asking)[0]).toBe('api-docs (general-purpose): working for 3m')
  })

  test('a long ask is cut, so that how long it has waited still shows', () => {
    const asking = agent({ asks: [{ ...push, what: `wants to run ${'x'.repeat(300)}` }] })
    const first = card(asking)[0] ?? ''

    expect(first.startsWith('api-docs (general-purpose): needs you, wants to run xxx')).toBe(true)
    expect(first.endsWith('\u2026 (4m)')).toBe(true)
    expect(card(agent({ asks: [{ ...push, what: '' }] }))[0]).toBe('api-docs (general-purpose): needs you (4m)')
  })

  test('a completed agent with a finding', () => {
    expect(card(done, { finding })).toEqual([
      'api-docs (general-purpose): done 5m ago, after 15m of work',
      'Task: Scan the dependencies',
      'Last: npm outdated, 6m ago',
      'Result: Two packages are a major version behind.',
    ])
  })

  test('the finding wins over the raw answer, which is used when there is none', () => {
    expect(card(done, { finding })).not.toContain('Result: Everything is current except two packages.')
    expect(card(done)[3]).toBe('Result: Everything is current except two packages.')
  })

  test('a failed agent shows the call that failed', () => {
    expect(card(failed)).toEqual([
      'api-docs (general-purpose): failed 2m ago',
      'Task: Scan the dependencies',
      'Last: npm test, 3m ago (failed)',
    ])
  })

  test('with no call in flight, the newest finished call is the one shown', () => {
    const between = agent({
      recent: [
        call({ summary: 'read package.json', startedAt: NOW - 9 * MINUTE, endedAt: NOW - 8 * MINUTE }),
        call({ id: 'call-2', summary: 'npm outdated', startedAt: NOW - 2 * MINUTE, endedAt: NOW - MINUTE }),
      ],
    })

    expect(card(between)[2]).toBe('Last: npm outdated, 1m ago')
  })

  test('a call with no short form is shown by the name of its tool', () => {
    expect(card(agent({ running: [call({ summary: '' })] }))[2]).toBe('Now: running Bash for 2m')
  })

  test('a stopped agent with no end time leaves the time out', () => {
    expect(card(killed)).toEqual([
      'api-docs (general-purpose): stopped early',
      'Task: Scan the dependencies',
      'Nothing else seen from it yet.',
    ])
    expect(card(agent({ state: 'killed', endedAt: NOW - MINUTE }))[0]).toBe(
      'api-docs (general-purpose): stopped early 1m ago',
    )
    expect(card(agent({ state: 'completed' }))[0]).toBe('api-docs (general-purpose): done')
    expect(card(agent({ state: 'failed' }))[0]).toBe('api-docs (general-purpose): failed')
  })

  test('the quiet states have their own words', () => {
    expect(card(agent({ state: 'waiting' }))[0]).toBe('api-docs (general-purpose): waiting on its own background work')
    expect(card(agent({ state: 'idle' }))[0]).toBe('api-docs (general-purpose): idle')
    expect(card(agent({ state: 'pending' }))[0]).toBe('api-docs (general-purpose): not started yet')
  })

  test('an ended agent runs nothing and waits on nobody, whatever was left open', () => {
    const cut = agent({
      state: 'killed',
      endedAt: NOW - MINUTE,
      asks: [push],
      running: [call({ id: 'call-2', summary: 'npm outdated' })],
      recent: [call({ summary: 'read package.json', startedAt: NOW - 5 * MINUTE, endedAt: NOW - 5 * MINUTE })],
    })

    expect(card(cut)).toEqual([
      'api-docs (general-purpose): stopped early 1m ago',
      'Task: Scan the dependencies',
      'Last: read package.json, 5m ago',
    ])
  })

  test('a problem naming the agent is listed under Checks, one naming another agent is not', () => {
    const problems = [
      problem({ key: `looping:${ID}`, kind: 'looping', evidence: 'ran npm test 4 times with the same input' }),
      problem({ key: 'stalled:b7', agentIds: ['b7'], evidence: 'quiet for 9m with no tool running' }),
      problem({
        key: 'clashing:src/a.ts',
        kind: 'clashing',
        agentIds: [ID, 'b7'],
        evidence: '2 agents edited src/a.ts',
      }),
    ]
    const lines = card(fresh, { problems })

    expect(lines).toHaveLength(3)
    expect(lines[2]).toBe(
      'Checks: looping, ran npm test 4 times with the same input; clashing, 2 agents edited src/a.ts',
    )
    expect(lines.join('\n')).not.toContain('quiet for 9m')
  })

  test('a stopped agent is called stopped early under Checks', () => {
    const problems = [problem({ key: `stopped:${ID}`, kind: 'stopped', evidence: 'ended before it gave an answer' })]

    expect(card(killed, { problems })[2]).toBe('Checks: stopped early, ended before it gave an answer')
    expect(card(killed, { problems: [problem({ kind: 'stopped', evidence: '' })] })[2]).toBe('Checks: stopped early')
  })

  test('a long list of checks is cut to 200 characters', () => {
    const problems = [problem({ evidence: 'x'.repeat(300) })]
    const checks = card(fresh, { problems })[2] ?? ''

    expect(Array.from(checks.slice('Checks: '.length))).toHaveLength(200)
    expect(checks.endsWith('\u2026')).toBe(true)
  })

  test('a long task is cut to 160 characters', () => {
    const task = card(agent({ prompt: 'Read every manifest. '.repeat(20) }))[1] ?? ''

    expect(task.startsWith('Task: Scan the dependencies: Read every manifest. Read')).toBe(true)
    expect(Array.from(task.slice('Task: '.length))).toHaveLength(160)
  })

  test('an agent with everything to show fills five lines and no more', () => {
    const lines = card(busy, { latest: 'Three packages checked.', problems: [problem()] })

    expect(lines).toEqual([
      'api-docs (general-purpose): working for 12m',
      'Task: Scan the dependencies: List every outdated package.',
      'Now: running npm outdated for 2m',
      'Latest: Three packages checked.',
      'Checks: stalled, quiet for 7m with no tool running',
    ])
  })

  test('every card has between three and five lines', () => {
    const cards = [
      card(fresh),
      card(busy),
      card(busy, { latest: 'Three packages checked.', problems: [problem(), problem({ kind: 'looping' })] }),
      card(needy),
      card(done, { finding }),
      card(failed),
      card(failed, { problems: [problem({ kind: 'failed', evidence: 'ended with an error' })] }),
      card(killed),
      card(agent({ description: '', type: '', state: 'pending' }), { name: '' }),
    ]

    for (const lines of cards) {
      expect(lines.length).toBeGreaterThan(2)
      expect(lines.length).not.toBeGreaterThan(5)
    }
  })

  test('no line holds the agent id, even when the agent is named by its task', () => {
    const subject = agent({ asks: [push], running: [call()] })
    const name = nameAgents([subject]).get(ID) ?? ''
    const lines = card(subject, { name, problems: [problem(), problem({ key: `looping:${ID}`, kind: 'looping' })] })

    expect(name).toBe('Scan the dependencies')
    expect(lines[0]).toBe('Scan the dependencies (general-purpose): needs you, wants to run git push (4m)')
    expect(lines).toHaveLength(4)

    for (const line of lines) {
      expect(line).not.toContain(ID)
    }
  })

  test('line breaks and escape sequences in what an agent wrote never reach a line', () => {
    const control = /[\u0000-\u001f\u007f-\u009f]/
    const prompt = 'Check the lockfile.\nThen \u001b[31mreport\u001b[0m back.\r\n'
    const answer = '\u001b[1mFound\u001b[0m two\u0007 problems\nMore below'
    const working = card(agent({ prompt, label: 'Reading\nthe \u001b[1mlockfile\u001b[0m\u0007' }))
    const ended = card(agent({ state: 'completed', prompt, answer }))

    expect(working).toEqual([
      'api-docs (general-purpose): working for 3m',
      'Task: Scan the dependencies: Check the lockfile. Then report back.',
      'Latest: Reading the lockfile',
    ])
    expect(ended).toEqual([
      'api-docs (general-purpose): done',
      'Task: Scan the dependencies: Check the lockfile. Then report back.',
      'Result: Found two problems',
    ])

    for (const line of [...working, ...ended]) {
      expect(line).not.toMatch(control)
    }
  })

  test('an agent nothing is known about still gets three plain lines', () => {
    expect(card(agent({ description: '', type: '', state: 'pending' }), { name: '' })).toEqual([
      'unnamed agent: not started yet',
      'Task: not known',
      'Nothing else seen from it yet.',
    ])
  })
})

describe('askText', () => {
  const prefix = 'Message from the user (sent with /swarm ask): '

  test('says who the message is from and trims it', () => {
    expect(askText('  how far along?  \n')).toBe(`${prefix}how far along?`)
  })

  test('keeps the words, spaces and line breaks as typed', () => {
    expect(askText('use  two   spaces\n\tand a tab')).toBe(`${prefix}use  two   spaces\n\tand a tab`)
  })

  test('never cuts a message: one that is too long is for the caller to refuse', () => {
    const long = 'x'.repeat(5000)

    expect(askText(long)).toBe(`${prefix}${long}`)
    expect(messageLength(long)).toBeGreaterThan(MESSAGE_MAX)
    expect(messageLength('x'.repeat(2000))).toBe(MESSAGE_MAX)
  })

  test('the length counts what is sent, in characters a person would count', () => {
    // Spaces around it and control characters are not sent.
    expect(messageLength('  stop\u0007 now  ')).toBe('stop now'.length)
    expect(messageLength('\u{1f600}\u{1f600}')).toBe(2)
  })

  test('removes an escape character and keeps a newline inside the message', () => {
    expect(askText('stop\u001b now\r\nthen report\u0000 back')).toBe(`${prefix}stop now\nthen report back`)
  })
})

describe('listNames', () => {
  test('lists every name when there are no more than max', () => {
    expect(listNames(named('api-docs', 'api-tests'), 5)).toBe('api-docs, api-tests')
    expect(listNames(named('api-docs', 'api-tests', 'pane'), 3)).toBe('api-docs, api-tests, pane')
    expect(listNames(named('api-docs'), 3)).toBe('api-docs')
  })

  test('counts the ones it leaves out when there are more than max', () => {
    expect(listNames(named('a', 'b', 'c', 'd', 'e'), 3)).toBe('a, b, c and 2 more')
    expect(listNames(named('a', 'b'), 1)).toBe('a and 1 more')
  })

  test('always shows at least one name', () => {
    expect(listNames(named('a', 'b', 'c'), 0)).toBe('a and 2 more')
  })

  test('shows each name as plain text on one line', () => {
    expect(listNames(named('red\u001b[31m team', 'blue\nteam'), 5)).toBe('red team, blue team')
  })

  test('says so when there are no agents', () => {
    expect(listNames([], 3)).toBe('no agents yet')
  })
})
