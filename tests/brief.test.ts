import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Brief, Finding, Limits, Memo, Problem, Written } from '../types'

import { briefText, buildBrief, findingFor } from '../hooks/brief'
import type { BriefInput } from '../hooks/brief'
import { fingerprint } from '../hooks/written'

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

const MINUTE = 60_000
const NOW = 1_700_000_000_000
// The person last looked eight minutes ago.
const SINCE = NOW - 8 * MINUTE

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

/** The id of the test agent called `name`. Never the name itself: a name equal to the id is not shown. */
function idOf(name: string): string {
  return `id-of-${name}`
}

/** An agent with a name of its own, so a line's `who` is easy to read. */
function named(name: string, over: Partial<Agent> = {}): Agent {
  return agent({ id: idOf(name), name, ...over })
}

/** An active agent that has waited `minutes` for an answer. */
function asking(name: string, what: string, minutes: number, over: Partial<Agent> = {}): Agent {
  const asks = [{ id: `call-${name}`, what, since: NOW - minutes * MINUTE }]

  return named(name, { state: 'waiting', asks, ...over })
}

/** An agent that completed `minutes` ago. */
function finished(name: string, minutes: number, over: Partial<Agent> = {}): Agent {
  return named(name, { state: 'completed', endedAt: NOW - minutes * MINUTE, ...over })
}

function several(count: number, make: (index: number) => Agent): Agent[] {
  return Array.from({ length: count }, (_, index) => make(index))
}

/** A problem about the test agents with these names. */
function problem(kind: Problem['kind'], who: string[], evidence: string): Problem {
  const agentIds = who.map(idOf)

  return { key: `${kind}:${agentIds.join('+')}`, kind, agentIds, evidence }
}

/** A finding about the test agents with these names. */
function finding(who: string[], text: string): Finding {
  return { agentIds: who.map(idOf), text }
}

/** A memo that may leave out what the model was told and the counts it wrote for. */
type LooseMemo = Omit<Memo, 'told' | 'written'> & {
  told?: Memo['told']
  written: (Omit<Written, 'counts'> & { counts?: string }) | null
}

function memo(over: Partial<LooseMemo> = {}): LooseMemo {
  return {
    since: SINCE,
    lookedAt: SINCE,
    notified: [],
    tokens: { calls: 0, input: 0, output: 0 },
    written: null,
    writtenFor: null,
    writeError: null,
    finalFor: null,
    ...over,
  }
}

/** A memo whose written part holds these findings. */
function written(findings: Finding[], read = 'On track.'): LooseMemo {
  return memo({ written: { at: NOW - MINUTE, read, findings } })
}

/** The whole memo: unless a test says otherwise, the model was told of these agents as they are now. */
function told(given: LooseMemo, agents: readonly Agent[], counts = ''): Memo {
  return {
    ...given,
    told: given.told ?? Object.fromEntries(agents.map(one => [one.id, fingerprint(one, '')])),
    written: given.written === null ? null : { counts, ...given.written },
  }
}

function build(over: Partial<Omit<BriefInput, 'memo'>> & { memo?: LooseMemo } = {}): Brief {
  const { memo: given = memo(), ...rest } = over
  const input = { agents: [], swarm: 1, problems: [], limits: LIMITS, now: NOW, ...rest }
  // Unless a test says otherwise, the read was written for these very counts.
  const { counts } = buildBrief({ ...input, memo: told(given, input.agents) })

  return buildBrief({ ...input, memo: told(given, input.agents, counts) })
}

describe('counts', () => {
  test('the example the brief was asked for comes out word for word', () => {
    const active = ['pending', 'running', 'waiting'] as const
    const agents = [
      ...several(15, i => finished(`done-${i}`, 1)),
      ...several(7, i => named(`busy-${i}`, { state: active[i % active.length] ?? 'running' })),
      ...several(2, i => asking(`asker-${i}`, 'wants to run git push', 2)),
    ]

    expect(build({ agents }).counts).toBe('24 agents: 15 done, 7 working, 2 need you')
  })

  test('an agent that rests after its turn has done its work, unless the turn broke off', () => {
    const agents = [
      finished('scout', 1),
      named('mate-a', { state: 'idle', endReason: 'answer' }),
      named('mate-b', { state: 'idle' }),
      named('mate-c', { state: 'idle', endReason: 'error' }),
      asking('mate-d', 'wants to run git push', 2, { state: 'idle' }),
    ]

    // One that waits on the person needs them, whatever else can be said of it.
    expect(build({ agents }).counts).toBe('5 agents: 3 done, 0 working, 1 needs you, 1 failed')
  })

  test('a swarm whose agents are all gone says so instead of counting to zero', () => {
    const agents = [finished('from-before', 1, { swarm: 1 })]

    expect(build({ agents, swarm: 2 }).counts).toBe('No agents running')
  })

  test('one agent and one ask are singular', () => {
    const agents = [asking('solo', 'wants to run git push', 1)]

    expect(build({ agents }).counts).toBe('1 agent: 0 done, 0 working, 1 needs you')
  })

  test('failed and stopped are named only when there are some', () => {
    const base = [finished('a', 1), named('b')]
    const failed = named('c', { state: 'failed' })
    const alsoFailed = named('d', { state: 'failed' })
    const stopped = named('e', { state: 'killed' })

    expect(build({ agents: base }).counts).toBe('2 agents: 1 done, 1 working, 0 need you')
    expect(build({ agents: [...base, failed] }).counts).toBe(
      '3 agents: 1 done, 1 working, 0 need you, 1 failed',
    )
    expect(build({ agents: [...base, stopped] }).counts).toBe(
      '3 agents: 1 done, 1 working, 0 need you, 1 stopped',
    )
    expect(build({ agents: [...base, failed, alsoFailed, stopped] }).counts).toBe(
      '5 agents: 1 done, 1 working, 0 need you, 2 failed, 1 stopped',
    )
  })

  test('agents of an older swarm are left out', () => {
    const agents = [
      finished('old-done', 50, { swarm: 1 }),
      named('old-failed', { swarm: 1, state: 'failed' }),
      finished('new-done', 1, { swarm: 2 }),
      named('new-busy', { swarm: 2 }),
    ]

    expect(build({ agents, swarm: 2 }).counts).toBe('2 agents: 1 done, 1 working, 0 need you')
  })

  test('an ask younger than the limit still counts as working', () => {
    const ask = { id: 'call-1', what: 'wants to run git push' }
    const fresh = named('fresh', { asks: [{ ...ask, since: NOW - 9_999 }] })
    const ripe = named('ripe', { asks: [{ ...ask, since: NOW - 10_000 }] })

    expect(build({ agents: [fresh] }).counts).toBe('1 agent: 0 done, 1 working, 0 need you')
    expect(build({ agents: [ripe] }).counts).toBe('1 agent: 0 done, 0 working, 1 needs you')
  })

  test('an agent that ended with an ask still open is done, not waiting', () => {
    const agents = [asking('gone', 'wants to run git push', 3, { state: 'completed' })]

    expect(build({ agents }).counts).toBe('1 agent: 1 done, 0 working, 0 need you')
  })

  test('a tracker with no agents says so', () => {
    expect(build().hasAgents).toBe(false)
    expect(build({ agents: [named('one')] }).hasAgents).toBe(true)
  })
})

describe('needs you', () => {
  test('a line carries the name, what is asked and for how long', () => {
    const brief = build({ agents: [asking('dep-scan', 'wants to run git push', 2)] })

    expect(brief.needs).toEqual([{ who: 'dep-scan', text: 'wants to run git push (2m)' }])
    expect(brief.moreNeeds).toBe(0)
  })

  test('the longest wait comes first, and each ask of an agent gets a line', () => {
    const twice = named('migrator', {
      asks: [
        { id: 'call-1', what: 'asks "Drop the table?"', since: NOW - 5 * MINUTE },
        { id: 'call-2', what: 'wants to run npm publish', since: NOW - 30_000 },
      ],
    })
    const once = asking('dep-scan', 'wants to run git push', 3)

    expect(build({ agents: [once, twice] }).needs).toEqual([
      { who: 'migrator', text: 'asks "Drop the table?" (5m)' },
      { who: 'dep-scan', text: 'wants to run git push (3m)' },
      { who: 'migrator', text: 'wants to run npm publish (<1m)' },
    ])
  })

  test('every one is listed, and only a huge swarm is counted on', () => {
    const agents = (count: number) => several(count, i => asking(`asker-${i}`, 'wants to run git push', 100 - i))
    const brief = build({ agents: agents(12) })

    expect(brief.needs).toHaveLength(12)
    expect(brief.needs[0]?.who).toBe('asker-0')
    expect(brief.moreNeeds).toBe(0)
    expect(build({ agents: agents(45) }).needs).toHaveLength(40)
    expect(build({ agents: agents(45) }).moreNeeds).toBe(5)
  })

  test('a fresh ask and an ended agent get no line', () => {
    const fresh = named('fresh', {
      asks: [{ id: 'call-1', what: 'wants to run git push', since: NOW - 9_999 }],
    })
    const gone = asking('gone', 'wants to run git push', 3, { state: 'killed' })
    const brief = build({ agents: [fresh, gone] })

    expect(brief.needs).toEqual([])
    expect(brief.moreNeeds).toBe(0)
  })

  test('an agent of an older swarm that still waits gets its line', () => {
    const agents = [
      asking('straggler', 'wants to run git push', 4, { swarm: 1 }),
      named('newcomer', { swarm: 2 }),
    ]

    expect(build({ agents, swarm: 2 }).needs).toEqual([
      { who: 'straggler', text: 'wants to run git push (4m)' },
    ])
  })
})

describe('looks wrong', () => {
  test('two agents share a line, and the evidence follows the word', () => {
    const problems = [problem('clashing', ['api', 'web'], 'both edited src/app.ts within 2m')]
    const brief = build({ agents: [named('api'), named('web')], problems })

    expect(brief.problems).toEqual([
      { who: 'api + web', text: 'clashing, both edited src/app.ts within 2m' },
    ])
    expect(brief.moreProblems).toBe(0)
  })

  test('each kind of problem has its own word, in the order given', () => {
    const agents = [
      named('a', { state: 'failed', endedAt: NOW - MINUTE }),
      named('b', { state: 'killed', endedAt: NOW - MINUTE }),
      named('c'),
      named('d'),
    ]
    const problems = [
      problem('looping', ['d'], 'ran npm test 5 times with the same input'),
      problem('failed', ['a'], 'ended on an error: rate limited'),
      problem('stopped', ['b'], 'was stopped before it answered'),
      problem('stalled', ['c'], 'quiet for 7m with no tool running'),
    ]

    const brief = build({ agents, problems })

    expect(brief.problems).toEqual([
      { who: 'd', text: 'looping, ran npm test 5 times with the same input' },
      { who: 'a', text: 'failed, ended on an error: rate limited' },
      { who: 'b', text: 'stopped early, was stopped before it answered' },
      { who: 'c', text: 'stalled, quiet for 7m with no tool running' },
    ])
    expect(brief.moreProblems).toBe(0)
  })

  test('one pair clashing on several files is one line that says how many more', () => {
    const agents = [named('lint-fixer'), named('type-cleanup'), named('docs')]
    const problems = [
      problem('clashing', ['type-cleanup', 'lint-fixer'], 'both edited src/a.ts'),
      problem('clashing', ['type-cleanup', 'lint-fixer'], 'both edited src/b.ts'),
      problem('clashing', ['type-cleanup', 'lint-fixer'], 'both edited src/c.ts'),
      problem('clashing', ['docs', 'lint-fixer'], 'both edited README.md'),
    ]
    const brief = build({ agents, problems })

    expect(brief.problems).toEqual([
      { who: 'lint-fixer + type-cleanup', text: 'clashing, both edited src/a.ts and 2 more files' },
      { who: 'docs + lint-fixer', text: 'clashing, both edited README.md' },
    ])
    expect(brief.moreProblems).toBe(0)
  })

  test('a failure the person has already seen is left out, a stall stays', () => {
    const agents = [
      named('seen', { state: 'failed', endedAt: SINCE - 1 }),
      named('seen-too', { state: 'killed', endedAt: SINCE - MINUTE }),
      named('unseen', { state: 'failed', endedAt: SINCE }),
      named('no-end', { state: 'failed' }),
      named('quiet', { lastActivityAt: SINCE - 30 * MINUTE }),
    ]
    const problems = [
      problem('failed', ['seen'], 'ended on an error'),
      problem('stopped', ['seen-too'], 'was stopped before it answered'),
      problem('failed', ['unseen'], 'ended on an error'),
      problem('failed', ['no-end'], 'ended on an error'),
      problem('stalled', ['quiet'], 'quiet for 38m with no tool running'),
    ]

    expect(build({ agents, problems }).problems).toEqual([
      { who: 'unseen', text: 'failed, ended on an error' },
      { who: 'quiet', text: 'stalled, quiet for 38m with no tool running' },
    ])
  })

  test('every one is listed, and only a huge swarm is counted on', () => {
    const names = several(43, i => named(`stuck-${i}`)).map(one => one.name ?? '')
    const agents = names.map(name => named(name))
    const problems = names.map(name => problem('stalled', [name], 'quiet for 7m with no tool running'))
    const brief = build({ agents, problems })

    expect(brief.problems.map(line => line.who)).toEqual(names.slice(0, 40))
    expect(brief.moreProblems).toBe(3)
  })

  test('a problem about an agent the tracker does not hold is skipped', () => {
    const problems = [
      problem('stalled', ['ghost'], 'quiet for 7m with no tool running'),
      problem('clashing', ['api', 'ghost'], 'both edited src/app.ts within 2m'),
      problem('looping', [], 'ran npm test 5 times with the same input'),
      problem('stalled', ['api'], 'quiet for 9m with no tool running'),
    ]
    const brief = build({ agents: [named('api')], problems })

    expect(brief.problems).toEqual([{ who: 'api', text: 'stalled, quiet for 9m with no tool running' }])
    expect(brief.moreProblems).toBe(0)
  })
})

describe('since you last looked', () => {
  test('the title says how long ago the person looked', () => {
    const agents = [finished('scout', 3)]

    expect(build({ agents }).sinceTitle).toBe('Since you last looked (8m ago)')
    expect(
      build({ agents: [finished('scout', 3)], memo: memo({ since: NOW - 125 * MINUTE }) }).sinceTitle,
    ).toBe('Since you last looked (2h 5m ago)')
  })

  test('there is no title while nothing finished, so the brief does not change with the clock', () => {
    expect(build().sinceTitle).toBe('')
    expect(build({ now: NOW + 30 * MINUTE })).toEqual(build())
  })

  test('with no written part each finished agent gets the first line of its answer', () => {
    const agents = [
      finished('scout', 3, { answer: '\n**Found** two unused packages.\n\nDetails follow.' }),
      finished('silent', 2),
      finished('blank', 1, { answer: ' \n\n' }),
    ]
    const brief = build({ agents })

    expect(brief.since).toEqual([
      { who: 'blank', text: 'finished' },
      { who: 'silent', text: 'finished' },
      expect.objectContaining({ who: 'scout', text: 'Found two unused packages.' }),
    ])
    expect(brief.moreSince).toBe(0)
  })

  test('the newest comes first, whether a finding or an answer speaks for it', () => {
    const agents = [finished('last', 1), finished('first', 6), finished('middle', 4)]
    const findings = [finding(['middle'], 'The cache is never cleared.')]

    expect(build({ agents }).since.map(line => line.who)).toEqual(['last', 'middle', 'first'])
    expect(build({ agents, memo: written(findings) }).since.map(line => line.who)).toEqual([
      'last',
      'middle',
      'first',
    ])
  })

  test('a finding about several agents stands where the last of them finished', () => {
    const agents = [finished('early', 7), finished('between', 4), finished('late', 1)]
    const findings = [finding(['early', 'late'], 'The auth token check is skipped.')]

    expect(build({ agents, memo: written(findings) }).since.map(line => line.who)).toEqual([
      'early + late',
      'between',
    ])
  })

  test('two agents that found the same thing share one line', () => {
    const agents = [finished('api', 5, { answer: 'The token check is skipped.' }), finished('web', 3)]
    const findings = [finding(['api', 'web'], 'Both found the auth token check\nis skipped.')]

    expect(build({ agents, memo: written(findings) }).since).toEqual([
      expect.objectContaining({ who: 'api + web', text: 'Both found the auth token check is skipped.' }),
    ])
  })

  test('an agent the findings do not cover falls back to its own line', () => {
    const agents = [
      finished('api', 5),
      finished('web', 4),
      finished('docs', 3, { answer: 'Rewrote the install guide.' }),
    ]
    const findings = [finding(['web', 'api'], 'The auth token check is skipped.')]

    expect(build({ agents, memo: written(findings) }).since).toEqual([
      { who: 'docs', text: 'Rewrote the install guide.' },
      { who: 'web + api', text: 'The auth token check is skipped.' },
    ])
  })

  test('an agent appears once, and a finding left with nobody is skipped', () => {
    const agents = [finished('api', 5), finished('web', 4), named('busy')]
    const findings = [
      finding(['api', 'api'], 'The auth token check is skipped.'),
      finding(['api', 'web'], 'The session cookie is not renewed.'),
      finding(['api', 'busy', 'ghost'], 'Nobody here has finished.'),
    ]

    expect(build({ agents, memo: written(findings) }).since).toEqual([
      { who: 'web', text: 'The session cookie is not renewed.' },
      { who: 'api', text: 'The auth token check is skipped.' },
    ])
  })

  test('"unclear" does not hide what an agent did answer', () => {
    const agents = [finished('api', 5, { answer: 'Found 3 issues in src/api.ts.' }), finished('nap', 4)]
    const findings = [finding(['api'], 'unclear'), finding(['nap'], 'Unclear.')]

    // The one with no words of its own keeps the model's.
    expect(build({ agents, memo: written(findings) }).since).toEqual([
      { who: 'nap', text: 'Unclear.' },
      { who: 'api', text: 'Found 3 issues in src/api.ts.' },
    ])
  })

  test('a finding about an earlier answer gives way to the newer answer', () => {
    const before = finished('dep-scan', 5, { answer: 'Only lodash is outdated.' })
    const after = finished('dep-scan', 1, { answer: 'Upgrade to lodash 4.17.21.' })
    // What the model knows is the first answer.
    const known = told(written([finding(['dep-scan'], 'Only lodash is behind.')]), [before])

    expect(build({ agents: [before], memo: known }).since).toEqual([
      { who: 'dep-scan', text: 'Only lodash is behind.', full: 'Only lodash is behind.\nOnly lodash is outdated.' },
    ])
    expect(findingFor(before, known)).toBe('Only lodash is behind.')

    // Asked a follow-up, it answered again, and the model has not been told yet.
    expect(build({ agents: [after], memo: known }).since).toEqual([
      { who: 'dep-scan', text: 'Upgrade to lodash 4.17.21.' },
    ])
    expect(findingFor(after, known)).toBeNull()
  })

  test("a teammate's finished turn is listed while it rests, and not once it is back at work", () => {
    const resting = named('mate', { state: 'idle', turnEndedAt: NOW - MINUTE, answer: 'The parser is ported.' })

    expect(build({ agents: [resting] }).since).toEqual([{ who: 'mate', text: 'The parser is ported.' }])
    expect(build({ agents: [{ ...resting, state: 'running' }] }).since).toEqual([])
    expect(build({ agents: [{ ...resting, turnEndedAt: SINCE - 1 }] }).since).toEqual([])
  })

  test('a finding with no words covers nobody', () => {
    const agents = [finished('api', 5, { answer: 'Fixed the retry loop.' })]
    const findings = [finding(['api'], ' \n ')]

    expect(build({ agents, memo: written(findings) }).since).toEqual([
      { who: 'api', text: 'Fixed the retry loop.' },
    ])
  })

  test('an agent that finished before the person looked is left out', () => {
    const agents = [
      named('before', { state: 'completed', endedAt: SINCE - 1 }),
      named('at', { state: 'completed', endedAt: SINCE }),
      // With no end time on record, the last thing it was seen doing stands in.
      named('no-end', { state: 'completed', lastActivityAt: SINCE - 1 }),
    ]
    const findings = [finding(['before'], 'Old news.')]

    expect(build({ agents, memo: written(findings) }).since).toEqual([{ who: 'at', text: 'finished' }])
  })

  test('an agent of an older swarm that finished since is still listed', () => {
    const agents = [
      finished('old-swarm', 2, { swarm: 1, answer: 'Late result.' }),
      named('newcomer', { swarm: 2 }),
    ]
    const brief = build({ agents, swarm: 2 })

    expect(brief.since).toEqual([{ who: 'old-swarm', text: 'Late result.' }])
    expect(brief.counts).toBe('1 agent: 0 done, 1 working, 0 need you')
  })

  test('failed and stopped agents are not listed as finished', () => {
    const agents = [
      named('broke', { state: 'failed', endedAt: NOW - MINUTE, answer: 'Could not finish.' }),
      named('cut', { state: 'killed', endedAt: NOW - MINUTE }),
      named('busy'),
    ]
    const findings = [finding(['broke', 'cut', 'busy'], 'Nothing finished.')]

    expect(build({ agents, memo: written(findings) }).since).toEqual([])
  })

  test('every one is listed, and only a huge swarm is counted on', () => {
    const agents = (count: number) => several(count, i => finished(`done-${i}`, 7))
    const findings = [finding(['done-4', 'done-5'], 'The cache is never cleared.')]
    const brief = build({ agents: agents(12), memo: written(findings) })

    expect(brief.since).toHaveLength(11)
    expect(brief.moreSince).toBe(0)
    expect(build({ agents: agents(45) }).since).toHaveLength(40)
    expect(build({ agents: agents(45) }).moreSince).toBe(5)
  })
})

describe('what an opened line says', () => {
  const full = (lines: readonly { full?: string }[]) => lines.map(line => line.full)

  test('a finished agent says its whole answer, and only when that is more', () => {
    const agents = [
      finished('long', 1, { answer: '# Prices\n\nA gateway is $0.045 per hour.\n- Data is $0.045 per GB' }),
      finished('short', 2, { answer: 'All good.' }),
    ]

    expect(full(build({ agents }).since)).toEqual([
      'Prices\nA gateway is $0.045 per hour.\n- Data is $0.045 per GB',
      undefined,
    ])
  })

  test('a name that had to be cut is there in full, and one that fits is not repeated', () => {
    const long = 'Get Aurora and RDS durability quotes'
    const other = 'Check AWS quotes on durability claims'
    const agents = [named(long), named('docs'), finished(other, 1), finished('b', 1), finished('c', 1)]
    const memo = written([finding([other, 'b', 'c'], 'All quotes are exact.')])
    const brief = build({ agents, memo, problems: [problem('clashing', ['docs', long], 'both edited a.ts')] })

    expect(brief.problems[0]).toMatchObject({
      who: 'Get Aurora and RDS durabili\u2026 + docs',
      fullWho: `${long} + docs`,
    })
    expect(brief.since[0]).toMatchObject({ fullWho: `${other} + b + c`, text: 'All quotes are exact.' })
    expect(build({ agents: [named(long)] }).working[0]?.fullWho).toBe(long)
    expect(build({ agents: [named('docs')] }).working[0]?.fullWho).toBeUndefined()
  })

  test('a finding stands above the answer it sums up', () => {
    const agents = [finished('a', 1, { answer: '# Quotes\n- One is exact.\n- Two is exact.' }), finished('b', 2, { answer: 'OK' })]
    const memo = written([finding(['a'], 'Both quotes are exact.'), finding(['b'], 'It works.')])

    expect(full(build({ agents, memo }).since)).toEqual([
      'Both quotes are exact.\nQuotes\n- One is exact.\n- Two is exact.',
      undefined,
    ])
  })

  test('a finding about several agents opens to what each of them said', () => {
    const agents = [finished('a', 1, { answer: 'One.\nTwo.' }), finished('b', 1, { answer: 'Three.\nFour.' })]
    const memo = written([finding(['a', 'b'], 'Both agree.')])

    expect(build({ agents, memo }).since).toEqual([
      { who: 'a + b', text: 'Both agree.', full: 'Both agree.\n- a: One.\n- b: Three.' },
    ])
  })

  test('an agent at work says its whole command, and an ask its whole question', () => {
    const long = `Check ${'every single target '.repeat(10)}`.trim()
    const agents = [
      named('busy', { doing: { what: long, at: NOW - 1000 } }),
      asking('asker', 'wants to run git push', 2, {
        asks: [{ id: 'c1', what: 'wants to run git pu\u2026', full: `wants to run ${long}`, since: NOW - 2 * MINUTE }],
      }),
    ]
    const brief = build({ agents })

    expect(brief.working[0]?.text.length).toBe(110)
    expect(full(brief.working)).toEqual([long])
    expect(full(brief.needs)).toEqual([`wants to run ${long} (2m)`])
    // The printed brief keeps to the short lines.
    expect(briefText(brief)).not.toContain(long)
  })
})

describe('working on', () => {
  const call = (summary: string, minutes: number) => ({
    id: `call-${summary}`,
    tool: 'Bash',
    sig: summary,
    summary,
    startedAt: NOW - minutes * MINUTE,
  })

  test('says what each agent at work is doing, in the order they started', () => {
    const agents = [
      named('prices', { startedAt: 3, doing: { what: 'searching "nat gateway price"', at: NOW - 1000 } }),
      named('docdb', { startedAt: 1, doing: { what: 'reading docs.aws.amazon.com/documentdb', at: NOW - 4 * MINUTE } }),
      named('go-drivers', { startedAt: 2, running: [call('go test ./...', 3)] }),
      named('fresh', { startedAt: 4, prompt: 'Check the account limits.\nReport two sentences.' }),
      named('lead', { startedAt: 5, state: 'waiting' }),
    ]

    expect(build({ agents }).working).toEqual([
      { who: 'docdb', text: 'reading docs.aws.amazon.com/documentdb (4m ago)' },
      { who: 'go-drivers', text: 'go test ./... (for 3m)' },
      { who: 'prices', text: 'searching "nat gateway price"' },
      // Nothing seen of it yet: its task says the most.
      { who: 'fresh', text: 'Check the account limits.' },
      { who: 'lead', text: 'waiting on its own background work' },
    ])
  })

  test('leaves out who is done, needs the person or looks wrong: those have a line already', () => {
    const agents = [finished('scout', 1), asking('deployer', 'wants to run git push', 1), named('auth-tests'), named('busy')]
    const problems = [problem('looping', ['auth-tests'], '`npm test` failed 4 times in a row')]

    expect(build({ agents, problems }).working.map(line => line.who)).toEqual(['busy'])
  })

  test('every one is listed, and only a huge swarm is counted on', () => {
    const busy = (count: number) => several(count, i => named(`busy-${i}`, { startedAt: i }))

    expect(build({ agents: busy(24) }).working).toHaveLength(24)
    expect(build({ agents: busy(24) }).moreWorking).toBe(0)
    expect(build({ agents: busy(45) }).moreWorking).toBe(5)
  })
})

describe('names', () => {
  test('no raw agent id reaches the brief when agents have no names', () => {
    const id = {
      asker: 'a1b2c3d4e5f60718',
      broken: 'b2c3d4e5f6071829',
      stuck: 'c3d4e5f607182930',
      done: 'd4e5f60718293041',
      twin: 'e5f6071829304152',
    } as const
    const agents = [
      agent({
        id: id.asker,
        description: 'Scan the dependencies',
        asks: [{ id: 'call-1', what: 'wants to run git push', since: NOW - 2 * MINUTE }],
      }),
      agent({ id: id.broken, description: 'Fix the login test', state: 'failed', endedAt: NOW - MINUTE }),
      agent({ id: id.stuck, name: id.stuck, description: 'Port the parser' }),
      agent({ id: id.done, name: 'agent-0f3a9c21bb', state: 'completed', endedAt: NOW - MINUTE }),
      agent({ id: id.twin, description: '', state: 'completed', endedAt: NOW - 2 * MINUTE }),
    ]
    const problems: Problem[] = [
      { key: 'failed:1', kind: 'failed', agentIds: [id.broken], evidence: 'ended on an error' },
      {
        key: 'clashing:1',
        kind: 'clashing',
        agentIds: [id.asker, id.stuck],
        evidence: 'both edited src/app.ts',
      },
    ]
    const findings = [{ agentIds: [id.done, id.twin], text: 'Both found nothing to change.' }]
    const brief = build({ agents, problems, memo: written(findings) })
    const shown = `${JSON.stringify(brief)}\n${briefText(brief)}`

    expect(brief.needs.map(line => line.who)).toEqual(['Scan the dependencies'])
    expect(brief.problems.map(line => line.who)).toEqual([
      'Fix the login test',
      'Port the parser + Scan the dependencies',
    ])
    expect(brief.since.map(line => line.who)).toEqual(['Scan the dependencies #2 + general-purpose agent'])

    for (const raw of [...Object.values(id), 'agent-0f3a9c21bb']) {
      expect(shown).not.toContain(raw)
    }
  })

  test('a long list of names is cut short, so the finding itself still shows', () => {
    const agents = several(9, i => finished(`summarize-package-${i}`, 5))
    const findings = [{ agentIds: agents.map(one => one.id), text: 'Every package lacks a license.' }]

    expect(build({ agents, memo: written(findings) }).since).toEqual([
      expect.objectContaining({ who: 'summarize-package-0 + summarize-package-1 + 7 more', text: 'Every package lacks a license.' }),
    ])
  })

  test('a clash always names two agents, however long their names are', () => {
    const one = named('rewrite the settings screen', { state: 'running' })
    const other = named('rewrite the profile screens', { state: 'running' })
    const third = named('rewrite the search results', { state: 'running' })
    const ids = [one.id, other.id, third.id]
    const clash = (agentIds: string[], file: string): Problem => ({
      key: `clashing:${file}`,
      kind: 'clashing',
      agentIds,
      evidence: `both edited ${file}`,
    })

    expect(build({ agents: [one, other, third], problems: [clash(ids.slice(0, 2), 'a.ts')] }).problems).toEqual([
      {
        who: 'rewrite the profile screens + rewrite the settings screen',
        text: 'clashing, both edited a.ts',
      },
    ])
    expect(build({ agents: [one, other, third], problems: [clash(ids, 'a.ts')] }).problems[0]?.who).toBe(
      'rewrite the profile screens + rewrite the search results + 1 more',
    )
  })

  test('two clashes are only joined into one line when the same agents are in both', () => {
    const names = ['refactor the first module', 'refactor the other module', 'refactor the third module', 'zz-last']
    const agents = names.map(name => named(name))
    const [a, b, c, z] = agents.map(one => one.id)
    const problems: Problem[] = [
      { key: 'c1', kind: 'clashing', agentIds: [a, b, c].map(String), evidence: '3 agents edited src/a.ts' },
      // Shown with the same words, "+ 1 more", but another agent.
      { key: 'c2', kind: 'clashing', agentIds: [a, b, z].map(String), evidence: '3 agents edited src/b.ts' },
    ]
    const lines = build({ agents, problems }).problems

    expect(lines).toHaveLength(2)
    expect(lines[0]?.who).toBe(lines[1]?.who)
    expect(lines.map(line => line.text)).toEqual([
      'clashing, 3 agents edited src/a.ts',
      'clashing, 3 agents edited src/b.ts',
    ])
  })
})

describe('read, stale note and footer', () => {
  test('all three are absent when there is nothing to say', () => {
    const brief = build({ agents: [named('one')] })

    expect(brief.read).toBeNull()
    expect(brief.stale).toBeNull()
    expect(brief.footer).toBeNull()
  })

  test('the read is the written one, on one line', () => {
    const tidy = written([], '  On track:\n  two of three checks are done.  ')

    expect(build({ memo: tidy }).read).toBe('On track: two of three checks are done.')
    expect(build({ memo: written([], ' \n ') }).read).toBeNull()
    expect(build({ memo: written([], 'x'.repeat(400)) }).read).toHaveLength(160)
  })

  test('a read the swarm has moved past says how old it is', () => {
    const old = memo({ written: { at: NOW - 2 * MINUTE, read: 'On track: all agents are working.', findings: [] } })

    expect(build({ memo: old, isWrittenCurrent: false }).read).toBe(
      'On track: all agents are working. (written 2m ago)',
    )
    // Current, or not said: the read stands as written.
    expect(build({ memo: old, isWrittenCurrent: true }).read).toBe('On track: all agents are working.')
    expect(build({ memo: old }).read).toBe('On track: all agents are working.')
    expect(build({ isWrittenCurrent: false }).read).toBeNull()
  })

  test('a read that says "on track" gives way while something needs the person or looks wrong', () => {
    const agents = [asking('deployer', 'wants to run git push', 1), named('auth-tests'), named('busy')]
    const problems = [problem('looping', ['auth-tests'], '`npm test` failed 4 times in a row')]
    const fine = written([], 'On track: no agent needs you and none look wrong.')

    expect(build({ agents, problems, memo: fine, isWrittenCurrent: false }).read).toBe(
      'Off track: 1 thing needs you and 1 thing looks wrong.',
    )
    expect(build({ agents, memo: fine, isWrittenCurrent: false }).read).toBe('Off track: 1 thing needs you.')
    // Even a current one: a small model can slip, and the sections above it say otherwise.
    expect(build({ agents: agents.slice(1), problems, memo: fine }).read).toBe('Off track: 1 thing looks wrong.')
  })

  test('an old read that says "off track" gives way once nothing is wrong any more', () => {
    const agents = [named('auth-tests')]
    const bad = written([], 'Off track: auth-tests is looping.')
    const problems = [problem('looping', ['auth-tests'], '`npm test` failed 4 times in a row')]

    expect(build({ agents, memo: bad, isWrittenCurrent: false }).read).toBe(
      'On track: nothing needs you or looks wrong.',
    )
    // While it is still wrong the model's words stand, with their age.
    expect(build({ agents, problems, memo: bad, isWrittenCurrent: false }).read).toBe(
      'Off track: auth-tests is looping. (written 1m ago)',
    )
    // A current one may speak of a failure the person has already looked past.
    expect(build({ agents, memo: bad }).read).toBe('Off track: auth-tests is looping.')
  })

  test('a read that opens in another way is left as the model wrote it', () => {
    const agents = [asking('deployer', 'wants to run git push', 1)]

    expect(build({ agents, memo: written([], 'Mostly fine, one agent waits.') }).read).toBe(
      'Mostly fine, one agent waits.',
    )
  })

  test('the stale note says how old the written part is, and why', () => {
    const writeError = { at: NOW - MINUTE, why: 'timed out after 45s' }
    const old = memo({ written: { at: NOW - 5 * MINUTE, read: 'On track.', findings: [] }, writeError })

    expect(build({ memo: old }).stale).toBe(
      'Written part is 5m old (last call failed: timed out after 45s)',
    )
    expect(build({ memo: old }).read).toBe('On track.')
  })

  test('the stale note says so when nothing was ever written', () => {
    const never = memo({ writeError: { at: NOW - MINUTE, why: 'timed out\nafter 45s' } })
    const silent = memo({ writeError: { at: NOW - MINUTE, why: '' } })

    expect(build({ memo: never }).stale).toBe(
      'No written part yet (last call failed: timed out after 45s)',
    )
    expect(build({ memo: silent }).stale).toBe('No written part yet (last call failed)')
  })

  test('the footer adds up the calls and tokens of the brief itself', () => {
    const once = memo({ tokens: { calls: 1, input: 950, output: 120 } })
    const often = memo({ tokens: { calls: 3, input: 4100, output: 950 } })

    expect(build({ memo: once }).footer).toBe('brief: 1 call, 950 in / 120 out tokens')
    expect(build({ memo: often }).footer).toBe('brief: 3 calls, 4.1k in / 950 out tokens')
  })
})

describe('briefText', () => {
  test('an empty tracker has one line', () => {
    expect(briefText(build())).toBe('No subagents yet.')
  })

  test('empty sections are left out whole', () => {
    const text = briefText(build({ agents: [named('busy')] }))

    expect(text).toBe('1 agent: 0 done, 1 working, 0 need you\nWorking on:\n  busy: Scan the dependencies')
  })

  test('it holds every line the brief shows', () => {
    const agents = [
      ...several(4, i => asking(`asker-${i}`, 'wants to run git push', 9 - i)),
      named('stuck'),
      finished('api', 5),
      finished('web', 4),
      finished('docs', 3, { answer: 'Rewrote the install guide.' }),
    ]
    const problems = [problem('stalled', ['stuck'], 'quiet for 7m with no tool running')]
    const findings = [finding(['api', 'web'], 'The auth token check is skipped.')]
    const full = memo({
      tokens: { calls: 2, input: 5200, output: 640 },
      written: { at: NOW - 3 * MINUTE, read: 'Mostly on track: one agent is stuck.', findings },
      writeError: { at: NOW - MINUTE, why: 'rate limited' },
    })

    expect(briefText(build({ agents, problems, memo: full }))).toBe(
      [
        '8 agents: 3 done, 1 working, 4 need you',
        'Needs you:',
        '  asker-0: wants to run git push (9m)',
        '  asker-1: wants to run git push (8m)',
        '  asker-2: wants to run git push (7m)',
        '  asker-3: wants to run git push (6m)',
        'Looks wrong:',
        '  stuck: stalled, quiet for 7m with no tool running',
        'Since you last looked (8m ago):',
        '  docs: Rewrote the install guide.',
        '  api + web: The auth token check is skipped.',
        'Mostly on track: one agent is stuck.',
        'Written part is 3m old (last call failed: rate limited)',
        'brief: 2 calls, 5.2k in / 640 out tokens',
      ].join('\n'),
    )
  })
})
