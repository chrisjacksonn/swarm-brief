import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Ask, Call, Limits, Problem } from '../types'

import { agentNames, nameAgents } from '../hooks/agents'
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
  popupSeconds: 15,
  alertMinutes: 5,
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

/** Agents with no name of their own, named by their tasks as the mod does it, long names in full too. */
function tasks(...descriptions: string[]): Named[] {
  const agents = descriptions.map((description, index) =>
    agent({ id: `id-${index + 1}`, description, startedAt: NOW + index }),
  )
  const known = agentNames(agents)

  return agents.flatMap(({ id }) => {
    const names = known.get(id)

    return names === undefined ? [] : [{ id, ...names }]
  })
}

/** The answer that sends: who gets the message, and the message. */
function sent(id: string, name: string, rest: string) {
  return { kind: 'one', id, name, rest }
}

// A task too long for the screen, how it is shown there, and one that looks the same once cut.
const WHOLE = 'Summarize README in two sentences'
const SHOWN = 'Summarize README in two sen\u2026'
const ALIKE = 'Summarize README in two sentimental ways'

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

  test('demo by itself plays the demo, and a longer name is an agent', () => {
    expect(parseCommand(' Demo ')).toEqual({ kind: 'demo' })
    expect(parseCommand('demo-video')).toEqual({ kind: 'agent', query: 'demo-video' })
    expect(parseCommand('demo video')).toEqual({ kind: 'agent', query: 'demo video' })
    expect(parseCommand('"demo"')).toEqual({ kind: 'agent', query: '"demo"' })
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

  test('a name too long to show is found by any part of the whole of it', () => {
    const agents = tasks(WHOLE, 'Build the tracker')

    for (const query of [WHOLE, `"${WHOLE}"`, SHOWN, 'Summarize README in two sen...', 'sentences', 'two sent']) {
      expect(findAgent(query, agents)).toEqual(sent('id-1', SHOWN, ''))
    }

    expect(findAgent(ALIKE, tasks(WHOLE, ALIKE))).toEqual(sent('id-2', `${SHOWN} #2`, ''))
  })

  test('of two names alike but for their letter case, the exact spelling finds the right one', () => {
    const agents = tasks('Scout', 'scout')

    expect(findAgent('Scout', agents)).toEqual(sent('id-1', 'Scout', ''))
    expect(findAgent('"scout"', agents)).toEqual(sent('id-2', 'scout', ''))
    expect(findAgent('SCOUT', agents)).toEqual({ kind: 'many', names: ['Scout', 'scout'] })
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

describe('splitAsk, where a line could be read in two ways', () => {
  const both = named('api', 'api docs writer')

  test('the words after a full name may be the start of another name', () => {
    expect(splitAsk('api docs need a rewrite', both)).toEqual({ kind: 'many', names: ['api docs writer', 'api'] })
    // The beginning of a word is enough to doubt it.
    expect(splitAsk('api do this now', both)).toEqual({ kind: 'many', names: ['api docs writer', 'api'] })
    expect(splitAsk('api please document this', both)).toEqual(sent('id-1', 'api', 'please document this'))
  })

  test('in quotes, the same line reaches the one that is named', () => {
    expect(splitAsk('"api" docs need a rewrite', both)).toEqual(sent('id-1', 'api', 'docs need a rewrite'))
    expect(splitAsk('"api docs writer" need more', both)).toEqual(sent('id-2', 'api docs writer', 'need more'))
  })

  test('with nobody else to mean, the start of the name takes the words that belong to it', () => {
    expect(splitAsk('api docs need a rewrite', named('api docs writer'))).toEqual(
      sent('id-1', 'api docs writer', 'need a rewrite'),
    )
  })

  test('a comma after a name may be the person\'s own, not the one in a longer name', () => {
    expect(splitAsk('scout, please stop', tasks('scout', 'Scout, then report'))).toEqual({
      kind: 'many',
      names: ['scout', 'Scout, then report'],
    })
    expect(splitAsk('api: stop now', tasks('API: write the docs', 'api'))).toEqual({
      kind: 'many',
      names: ['api', 'API: write the docs'],
    })
    expect(splitAsk('api, docs need a rewrite', tasks('api', 'api, docs'))).toEqual({
      kind: 'many',
      names: ['api', 'api, docs'],
    })
    // With no agent called "research pane", there is nothing to doubt.
    expect(splitAsk('research pane, what did you find?', named('Research pane, UI and API', 'lint'))).toEqual(
      sent('id-1', 'Research pane, UI and API', 'what did you find?'),
    )
  })

  test('the start of a name with nothing after it is a name with no message', () => {
    // Never `api docs writer` told "docs".
    for (const typed of ['api docs', 'API  Docs', 'api doc', 'api docs wri']) {
      expect(splitAsk(typed, named('api docs writer', 'lint'))).toEqual(sent('id-1', 'api docs writer', ''))
    }
  })

  test('a message never loses its first word to the name', () => {
    const agents = tasks('Upgrade node version')

    // "no" is also how "node" starts. Told "rush on this", the agent would do the opposite.
    expect(splitAsk('upgrade no rush on this', agents)).toEqual(sent('id-1', 'Upgrade node version', ''))
    expect(splitAsk('upgrade node no rush on this', agents)).toEqual(
      sent('id-1', 'Upgrade node version', 'no rush on this'),
    )
    expect(splitAsk('upgrade there is no rush', agents)).toEqual(
      sent('id-1', 'Upgrade node version', 'there is no rush'),
    )
    expect(splitAsk('upg no rush on this', agents)).toEqual(sent('id-1', 'Upgrade node version', 'no rush on this'))
    expect(splitAsk('"upgrade node version" no rush on this', agents)).toEqual(
      sent('id-1', 'Upgrade node version', 'no rush on this'),
    )
  })
})

describe('splitAsk, for a name longer than the screen shows', () => {
  test('the whole name reaches it, bare or in quotes, with exactly what follows', () => {
    const agents = tasks(WHOLE, 'Build the tracker')

    const loose = 'Summarize  README\nin two   sentences'

    for (const name of [WHOLE, WHOLE.toLowerCase(), loose, `"${WHOLE}"`, `'${WHOLE}'`]) {
      expect(splitAsk(`${name} please stop and report`, agents)).toEqual(sent('id-1', SHOWN, 'please stop and report'))
    }

    expect(splitAsk(WHOLE, agents)).toEqual(sent('id-1', SHOWN, ''))
  })

  test('so does the name as the screen shows it, with three dots typed for its last character', () => {
    for (const name of [SHOWN, 'Summarize README in two sen...', 'Summarize README in two sen', `"${SHOWN}"`]) {
      expect(splitAsk(`${name} please stop`, tasks(WHOLE))).toEqual(sent('id-1', SHOWN, 'please stop'))
    }
  })

  test('twins are told apart by their number, after the shown name or the whole one', () => {
    const agents = tasks(WHOLE, WHOLE)

    for (const name of [WHOLE, SHOWN, `"${WHOLE}"`, `"${SHOWN}"`, 'Summarize README']) {
      expect(splitAsk(`${name} stop`, agents)).toEqual({ kind: 'many', names: [`${SHOWN} #1`, `${SHOWN} #2`] })
    }

    for (const name of [WHOLE, SHOWN]) {
      for (const quote of ['', '"']) {
        expect(splitAsk(`${quote}${name} #1${quote} stop`, agents)).toEqual(sent('id-1', SHOWN, 'stop'))
        expect(splitAsk(`${quote}${name} #2${quote} stop`, agents)).toEqual(sent('id-2', `${SHOWN} #2`, 'stop'))
      }
    }
  })

  test('two names that only look alike once cut are told apart by the whole of them', () => {
    const agents = tasks(WHOLE, ALIKE)

    for (const quote of ['', '"', "'"]) {
      expect(splitAsk(`${quote}${WHOLE}${quote} stop`, agents)).toEqual(sent('id-1', SHOWN, 'stop'))
      expect(splitAsk(`${quote}${ALIKE}${quote} stop`, agents)).toEqual(sent('id-2', `${SHOWN} #2`, 'stop'))
      expect(splitAsk(`${quote}${SHOWN}${quote} stop`, agents)).toEqual({
        kind: 'many',
        names: [`${SHOWN} #1`, `${SHOWN} #2`],
      })
    }
  })

  test('a whole name that another one carries on from is only settled by quotes', () => {
    const agents = tasks(WHOLE, `${WHOLE} for Bob`)

    for (const line of [`${WHOLE} for Bob please stop`, `${WHOLE} for now, stop`]) {
      expect(splitAsk(line, agents)).toEqual({ kind: 'many', names: [`${SHOWN} #2`, `${SHOWN} #1`] })
    }

    expect(splitAsk(`"${WHOLE}" for now, stop`, agents)).toEqual(sent('id-1', SHOWN, 'for now, stop'))
    expect(splitAsk(`"${WHOLE} for Bob" stop`, agents)).toEqual(sent('id-2', `${SHOWN} #2`, 'stop'))
  })
})

describe('splitAsk, for names alike but for their letter case or a number', () => {
  test('bare, two letter cases mean both agents; in quotes, the exact spelling decides', () => {
    const agents = tasks('Scout', 'scout')
    const both = { kind: 'many', names: ['Scout', 'scout'] }

    expect(splitAsk('scout stop', agents)).toEqual(both)
    expect(splitAsk('"scout" stop', agents)).toEqual(sent('id-2', 'scout', 'stop'))
    expect(splitAsk("'Scout' stop", agents)).toEqual(sent('id-1', 'Scout', 'stop'))
    expect(splitAsk('"SCOUT" stop', agents)).toEqual(both)
  })

  test('#1 means the first of two agents of one name, bare or in quotes', () => {
    const agents = tasks('scout', 'scout')

    expect(splitAsk('scout #1 stop', agents)).toEqual(sent('id-1', 'scout', 'stop'))
    expect(splitAsk('"scout #1" stop', agents)).toEqual(sent('id-1', 'scout', 'stop'))
    expect(splitAsk('"scout" stop', agents)).toEqual({ kind: 'many', names: ['scout #1', 'scout #2'] })
  })

  test('an agent really called "scout #1" is no copy of "scout"', () => {
    const agents = tasks('scout', 'scout #1')

    expect(splitAsk('scout stop', agents)).toEqual(sent('id-1', 'scout', 'stop'))
    expect(splitAsk('"scout #1" stop', agents)).toEqual(sent('id-2', 'scout #1', 'stop'))
    expect(splitAsk('scout #1 stop', agents)).toEqual({ kind: 'many', names: ['scout #1', 'scout'] })
  })

  test('every name listed back reaches its own agent when it is typed in quotes', () => {
    const swarms: [string, Named[], string[]][] = [
      ['api docs', named('api', 'api docs writer'), ['api docs writer', 'api']],
      ['scout', tasks('scout', 'scout', 'scout'), ['scout #1', 'scout #2', 'scout #3']],
      // A second `scout #2` does not make the first of them a `#1` of its own copies twice over.
      ['scout', tasks('scout', 'scout', 'scout #2'), ['scout #1', 'scout #2 #1', 'scout #2 #2']],
      ['scout', tasks('Scout', 'scout', 'scout'), ['Scout', 'scout #1', 'scout #2']],
      ['scan', tasks('scan a', 'scan a', 'scan b', 'scan b'), ['scan a #1', 'scan a #2', 'scan b #1', 'scan b #2']],
      ['summarize', tasks(WHOLE, WHOLE, ALIKE), [`${SHOWN} #1`, `${SHOWN} #2`, `${SHOWN} #3`]],
    ]

    for (const [typed, agents, names] of swarms) {
      expect(splitAsk(`${typed} stop`, agents)).toEqual({ kind: 'many', names })

      const reached = names.map(name => splitAsk(`"${name}" stop`, agents))

      expect(reached.map(found => found.kind)).toEqual(names.map(() => 'one'))
      expect(new Set(reached.map(found => (found.kind === 'one' ? found.id : ''))).size).toBe(names.length)
    }
  })
})

describe('splitAsk, for names and messages that hold quotes', () => {
  test('a name that holds a quote is reached in quotes of either kind, and bare', () => {
    const agents = tasks('Fix "auth" bug', "Check users' emails")

    for (const quote of ['"', "'", '']) {
      expect(splitAsk(`${quote}Fix "auth" bug${quote} stop`, agents)).toEqual(sent('id-1', 'Fix "auth" bug', 'stop'))
      expect(splitAsk(`${quote}Check users' emails${quote} stop`, agents)).toEqual(
        sent('id-2', "Check users' emails", 'stop'),
      )
    }
  })

  test('a name in quotes that nobody has is not cut at a quote inside it', () => {
    // A slip in the name: this is not `Fix` told `auht" bug" please stop`.
    expect(splitAsk('"Fix "auht" bug" please stop', tasks('Fix', 'Fix "auth" bug'))).toEqual({ kind: 'none' })
    expect(splitAsk("'scout's dcos' please stop", tasks('scout', "scout's docs"))).toEqual({ kind: 'none' })
  })

  test('quotes in the message stay in the message', () => {
    expect(splitAsk('"api" "docs" are gone', tasks('api', 'docs'))).toEqual(sent('id-1', 'api', '"docs" are gone'))
    expect(splitAsk('"api" "the plan" is bad', tasks('api', 'api"'))).toEqual(sent('id-1', 'api', '"the plan" is bad'))
    expect(splitAsk("'api' it's bad, isn't it?", tasks('api'))).toEqual(sent('id-1', 'api', "it's bad, isn't it?"))
  })

  test('a name that opens with a quote of its own may be typed bare, but only whole', () => {
    const agents = tasks('"Not found" page copy')

    expect(splitAsk('"Not found" page copy please stop', agents)).toEqual(
      sent('id-1', '"Not found" page copy', 'please stop'),
    )
    expect(splitAsk('"Not found" please stop', agents)).toEqual({ kind: 'none' })
  })
})

describe('splitAsk, whatever is typed', () => {
  test('a whole name reaches its own agent or lists it, and never reaches another', { timeoutMs: 60_000 }, () => {
    const short = ['api', 'API', 'api docs', 'api docs writer', 'api, docs', 'api #1', 'api #2', "api's docs"]
    const pool = [...short, WHOLE, ALIKE]
    let lines = 0

    for (const first of pool) {
      for (const second of pool) {
        for (const third of pool) {
          const agents = tasks(first, second, third)

          for (const { id, name, full = [] } of agents) {
            for (const spelled of [name, ...full]) {
              for (const quote of ['', '"', "'"]) {
                const found = splitAsk(`${quote}${spelled}${quote} zzz`, agents)

                lines += 1

                if (found.kind === 'many') {
                  expect([name, `${name} #1`].some(shown => found.names.includes(shown))).toBe(true)
                } else {
                  expect(found).toEqual(sent(id, name, 'zzz'))
                }
              }
            }
          }
        }
      }
    }

    expect(lines).toBeGreaterThan(9000)
  })

  test('a very long message does not hold the command up', () => {
    const agents = tasks(...Array.from({ length: 400 }, (_, index) => `Review the auth flow, part ${index}`))
    const name = 'Review the auth flow, part 7'
    // Pasted JSON has thousands of quotes and no space: each was once tried as the end of the name.
    const json = '{"a":"b"}'.repeat(11_000)
    const messages = [json, 'word '.repeat(20_000), `${'!'.repeat(100_000)}x`, ' #1'.repeat(33_000)]

    for (const message of messages) {
      for (const line of [`"${name}" ${message}`, `${name} ${message}`, message]) {
        const startedAt = Date.now()

        splitAsk(line, agents)
        expect(Date.now() - startedAt).not.toBeGreaterThan(1000)
      }
    }

    expect(splitAsk(`"${name}" ${json}`, agents)).toEqual(sent('id-8', name, json))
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
      'api-docs (general-purpose): done 5m ago, after 15m',
      'Task: Scan the dependencies',
      'Last: npm outdated, 6m ago',
      'Result: Two packages are a major version behind. Everything is current except two packages.',
    ])
  })

  test('the finding wins over the raw answer, which is used when there is none', () => {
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
      'api-docs (general-purpose): stopped on purpose',
      'Task: Scan the dependencies',
      'Nothing else seen from it yet.',
    ])
    expect(card(agent({ state: 'killed', endedAt: NOW - MINUTE }))[0]).toBe(
      'api-docs (general-purpose): stopped on purpose 1m ago',
    )
    // Nobody stopped this one: it fell silent.
    expect(card(agent({ state: 'killed', endedAt: NOW - MINUTE, endSeenAt: NOW }))[0]).toBe(
      'api-docs (general-purpose): stopped early 1m ago',
    )
    expect(card(agent({ state: 'completed' }))[0]).toBe('api-docs (general-purpose): done')
    expect(card(agent({ state: 'failed' }))[0]).toBe('api-docs (general-purpose): failed')
  })

  test('the quiet states have their own words', () => {
    expect(card(agent({ state: 'waiting' }))[0]).toBe('api-docs (general-purpose): waiting on its own background work')
    expect(card(agent({ state: 'idle', turnEndedAt: NOW - 3 * MINUTE }))[0]).toBe(
      'api-docs (general-purpose): done 3m ago, at rest until it is sent more work',
    )
    expect(card(agent({ state: 'idle', turnEndedAt: NOW - 3 * MINUTE, answer: 'Docs are written.' }))).toContain(
      'Result: Docs are written.',
    )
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
      'api-docs (general-purpose): stopped on purpose 1m ago',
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
  const prefix = 'Message from the user (sent with /swarm-brief ask): '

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

  test('a carriage return alone is a line break, and glues no words together', () => {
    expect(askText('do not\rdelete it')).toBe(`${prefix}do not\ndelete it`)
  })

  test('the length is always that of what is sent', () => {
    for (const message of ['stop', '  stop\r\nnow ', 'a\u0000b', '\u{1f600} ok', '\u{1f600}'.repeat(MESSAGE_MAX + 1)]) {
      expect(messageLength(message)).toBe(Array.from(askText(message)).length - prefix.length)
    }

    expect(messageLength('\u{1f600}'.repeat(MESSAGE_MAX + 1))).toBe(MESSAGE_MAX + 1)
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
