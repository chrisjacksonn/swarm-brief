import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Brief, Finding, Limits, Memo, Part, Problem } from '../types'

import { briefText, buildBrief, chatDraft, findingFor, headOf, partNotes, settledNote, stepDetail, stoppedNote, swarmMark } from '../hooks/brief'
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
function finding(who: string[], text: string, over: Partial<Finding> = {}): Finding {
  return { agentIds: who.map(idOf), text, isOpen: false, isFix: false, ...over }
}

const MEMO: Memo = {
  since: SINCE,
  lookedAt: SINCE,
  notified: [],
  tokens: { calls: 0, input: 0, output: 0 },
  written: null,
  writtenFor: null,
  writeError: null,
  told: {},
  finalFor: null,
}

/** What the brief is made from. Unless a test says otherwise, the model was told of these agents as they are now. */
function given(agents: Agent[], findings: Finding[] = [], over: Partial<BriefInput> = {}): BriefInput {
  const memo: Memo = {
    ...MEMO,
    told: Object.fromEntries(agents.map(one => [one.id, fingerprint(one, '')])),
    written: { at: NOW - MINUTE, read: 'Nearly there.', findings, counts: '' },
  }

  return { agents, swarm: 1, problems: [], memo, limits: LIMITS, now: NOW, ...over }
}

/** The same, with some of the memo changed. */
function remembering(input: BriefInput, memo: Partial<Memo>): BriefInput {
  return { ...input, memo: { ...input.memo, ...memo } }
}

const build = (agents: Agent[], findings: Finding[] = [], over: Partial<BriefInput> = {}): Brief =>
  buildBrief(given(agents, findings, over))

const rows = (parts: readonly Part[]) => parts.map(part => `${part.name}: ${part.text}`)
const namesOf = (parts: readonly Part[]) => parts.map(part => part.name)

/** Where each part went: `{ look: [...], progress: [...], settled: [...] }`. */
function groups(brief: Brief) {
  return { look: namesOf(brief.look), progress: namesOf(brief.progress), settled: namesOf(brief.settled) }
}

describe('title and counts', () => {
  test('agents that share a part are counted on it', () => {
    const brief = build([
      finished('build checkout', 5),
      finished('attack checkout', 3),
      named('fix checkout', { startedAt: 3000 }),
      named('build search', { startedAt: 4000 }),
    ])

    expect(brief.title).toBe('4 agents on 2 parts')
    expect(brief.counts).toBe('2 done, 2 working')
  })

  test('with nothing shared it is the agents alone', () => {
    expect(build([named('alpha'), named('bravo')]).title).toBe('2 agents')
    expect(build([named('alpha')]).title).toBe('1 agent')
  })

  test('stuck and clashing agents are not counted as working, and each agent counts once', () => {
    const agents = [named('alpha'), named('bravo'), named('charlie'), named('delta'), asking('echo', 'wants to run git push', 2)]
    const problems = [
      problem('looping', ['alpha'], 'made the same call 4 times'),
      problem('stalled', ['alpha', 'echo'], 'quiet for 7m'),
      problem('clashing', ['alpha', 'bravo', 'charlie'], 'both edited src/app.ts'),
    ]

    expect(build(agents, [], { problems }).counts).toBe('0 done, 1 working, 1 stuck, 2 clashing, 1 needs you')
    expect(build([named('alpha')], [], { problems: problems.slice(0, 1) }).counts).toBe('0 done, 1 stuck')
    // The problem of one that is not in this swarm counts for nothing.
    expect(build([named('delta')], [], { problems }).counts).toBe('0 done, 1 working')
  })

  test('who needs you, failed and stopped are named only when there are some', () => {
    const brief = build([
      asking('alpha', 'wants to run git push', 2),
      asking('bravo', 'asks "Which one?"', 2),
      finished('charlie', 1, { state: 'failed' }),
      finished('delta', 1, { state: 'killed' }),
      finished('echo', 1),
    ])

    expect(brief.counts).toBe('1 done, 2 need you, 1 failed, 1 stopped')
    expect(build([asking('alpha', 'wants to run git push', 2)]).counts).toBe('0 done, 1 needs you')
  })

  test('an agent that rests after its turn has done its work, unless the turn broke off', () => {
    const rest = { state: 'idle' as const, turnEndedAt: NOW - MINUTE }

    expect(build([named('alpha', { ...rest, endReason: 'answer' }), named('bravo', { ...rest, endReason: 'error' })]).counts).toBe(
      '2 agents \u00b7 1 done \u00b7 1 failed',
    )
  })

  test('agents of an older swarm are not counted, and a swarm with none left says so', () => {
    expect(build([named('alpha'), finished('bravo', 60, { swarm: 0 })]).title).toBe('1 agent')
    expect(build([finished('bravo', 60, { swarm: 0 })])).toMatchObject({ title: 'No agents running', counts: '' })
  })

  test('a tracker with no agents says so', () => {
    expect(build([]).hasAgents).toBe(false)
    expect(briefText(build([]))).toBe('No subagents yet.')
  })
})

describe('needs a look', () => {
  test('an ask comes first, then what looks wrong, a bad end and an open problem', () => {
    const agents = [
      finished('alpha', 2),
      finished('bravo', 1, { state: 'failed' }),
      named('charlie'),
      asking('delta', 'wants to run git push', 1),
      asking('echo', 'asks "Drop the table?"', 3),
    ]
    const brief = build(agents, [finding(['alpha'], 'Totals are wrong above ten items', { isOpen: true })], {
      problems: [problem('stalled', ['charlie'], 'quiet for 7m'), problem('failed', ['bravo'], 'ended with an error')],
    })

    expect(rows(brief.look)).toEqual([
      'echo: asks "Drop the table?" (3m)',
      'delta: wants to run git push (1m)',
      'charlie: stalled, quiet for 7m',
      'bravo: failed, ended with an error\u2026',
      'alpha: Totals are wrong above ten items\u2026',
    ])
    expect(brief.progress).toEqual([])
    expect(brief.settled).toEqual([])
  })

  test('an ask younger than the limit, or of an agent that ended, is nothing to look at', () => {
    const fresh = named('alpha', { asks: [{ id: 'call', what: 'wants to run ls', since: NOW - 2000 }] })
    const ended = finished('bravo', 1, { asks: [{ id: 'call', what: 'wants to run ls', since: NOW - 5 * MINUTE }] })

    expect(groups(build([fresh, ended]))).toEqual({ look: [], progress: ['alpha'], settled: ['bravo'] })
  })

  test('a part is there once, whatever else its agents do, and says how many of them it is about', () => {
    const brief = build(
      [
        finished('build checkout', 6),
        named('attack checkout (1)', { startedAt: 2000 }),
        asking('attack checkout (2)', 'wants to run npm test', 2, { startedAt: 3000 }),
      ],
      [],
      { problems: [problem('stalled', ['attack checkout (1)'], 'quiet for 7m')] },
    )

    expect(groups(brief)).toEqual({ look: ['checkout'], progress: [], settled: [] })
    expect(brief.look[0]?.text).toBe('attack 2: wants to run npm test (2m) (+1 more)')
    expect(brief.look[0]?.steps.map(step => step.who)).toEqual(['build', 'attack 1', 'attack 2'])
  })

  test('a clash shows on every part it is about, each with the other name', () => {
    const brief = build([named('alpha'), named('bravo')], [], {
      problems: [problem('clashing', ['alpha', 'bravo'], 'both edited src/app.ts')],
    })

    expect(rows(brief.look)).toEqual([
      'alpha: clashing with bravo, both edited src/app.ts\u2026',
      'bravo: clashing with alpha, both edited src/app.ts\u2026',
    ])
  })

  test('a problem about an agent nobody holds any more is skipped', () => {
    expect(build([named('alpha')], [], { problems: [problem('stalled', ['gone'], 'quiet for 7m')] }).look).toEqual([])
  })
})

describe('a bad end', () => {
  // It fell silent, and nobody stopped it.
  const gone = { state: 'killed', endSeenAt: NOW - 6 * MINUTE } as const
  const stopped = finished('attack search', 6, { ...gone, startedAt: NOW - 20 * MINUTE })
  const problems = [problem('stopped', ['attack search'], 'stopped before it answered')]

  test('needs a look while nobody took over', () => {
    // Alone on its part, it goes by its own name.
    expect(groups(build([stopped], [], { problems })).look).toEqual(['attack search'])
  })

  test('does not once another agent of the part began after it, at work or done', () => {
    const next = { startedAt: NOW - 5 * MINUTE }

    expect(groups(build([stopped, named('attack search (2)', next)], [], { problems }))).toMatchObject({
      look: [],
      progress: ['search'],
    })
    expect(groups(build([stopped, finished('attack search (2)', 1, next)], [], { problems }))).toMatchObject({
      look: [],
      settled: ['search'],
    })
  })

  test('still does when the other one was there all along, or ended badly too', () => {
    const beside = finished('build search', 2, { startedAt: NOW - 20 * MINUTE })
    const alsoStopped = finished('attack search (2)', 1, { state: 'killed', startedAt: NOW - 5 * MINUTE })

    expect(groups(build([stopped, beside], [], { problems })).look).toEqual(['search'])
    expect(groups(build([stopped, alsoStopped], [], { problems })).look).toEqual(['search'])
  })
})

describe('an agent that somebody stopped', () => {
  const fixing = { state: 'killed', startedAt: NOW - 5 * MINUTE } as const
  const calledOff = finished('fix checkout', 3, fixing)

  test('leaves its part on a line of its own, not under what needs a look', () => {
    const brief = build([finished('build checkout', 6, { startedAt: NOW - 20 * MINUTE }), calledOff])

    expect(groups(brief)).toEqual({ look: [], progress: [], settled: [] })
    expect(namesOf(brief.stopped)).toEqual(['checkout'])
    expect(brief.stopped[0]).toMatchObject({ mark: 'stopped', text: 'fix: stopped on purpose after 2m' })
    expect(brief.stopped[0]?.steps[1]).toMatchObject({ mark: 'stopped', text: 'stopped on purpose after 2m' })
    expect(brief.counts).toContain('1 stopped')
    expect(brief.summary).toBe('All finished. Nothing needs a look.')
    expect(briefText(brief)).toContain('Stopped on purpose: checkout')
  })

  test('does not hide the problem it was to fix', () => {
    const attack = finished('attack checkout', 6, { startedAt: NOW - 20 * MINUTE })
    const brief = build([attack, calledOff], [finding(['attack checkout'], 'Totals are wrong above ten items', { isOpen: true })])

    expect(rows(brief.look)).toEqual(['checkout: Totals are wrong above ten items\u2026'])
    expect(brief.stopped).toEqual([])
  })

  test('is no matter once another one took over, or the person has caught up', () => {
    const next = finished('fix checkout (2)', 1, { startedAt: NOW - 2 * MINUTE })
    const input = given([calledOff])

    expect(groups(build([calledOff, next])).settled).toEqual(['checkout'])
    expect(buildBrief(input).stopped).toHaveLength(1)
    expect(buildBrief(remembering(input, { caughtUpAt: NOW - MINUTE })).stopped).toEqual([])
  })

  test('many of them are named in one short line', () => {
    const parts = (count: number) => build(several(count, i => finished(`area${i}`, i + 1, fixing))).stopped

    expect(stoppedNote(parts(1))).toBe('stopped on purpose: area0')
    expect(stoppedNote(parts(3))).toBe('stopped on purpose: area0, area1, area2')
    expect(stoppedNote(parts(11))).toBe('stopped on purpose: area0, area1 and 9 more')
  })
})

describe('a problem an agent reported', () => {
  const attack = finished('attack checkout', 6, { startedAt: NOW - 20 * MINUTE })
  const found = finding(['attack checkout'], 'Totals are wrong above ten items', { isOpen: true })

  test('is open until an agent of the same part that finished later fixed it', () => {
    const fix = finished('fix checkout', 1, { startedAt: NOW - 5 * MINUTE })

    expect(groups(build([attack], [found])).look).toEqual(['attack checkout'])
    expect(groups(build([attack, fix], [found, finding(['fix checkout'], 'Totals add up now', { isFix: true })]))).toEqual({
      look: [],
      progress: [],
      settled: ['checkout'],
    })
  })

  test('stays open when the later one found nothing, fixed another part, or finished before it', () => {
    const later = finished('attack checkout (2)', 1, { startedAt: NOW - 5 * MINUTE })
    const elsewhere = finished('fix search', 1, { startedAt: NOW - 5 * MINUTE })
    const alone = ['attack checkout']
    const before = finished('fix checkout', 9, { startedAt: NOW - 20 * MINUTE })
    const look = (other: Agent, said: Finding) => groups(build([attack, other], [found, said])).look

    expect(look(later, finding(['attack checkout (2)'], 'Nothing new'))).toEqual(['checkout'])
    expect(look(elsewhere, finding(['fix search'], 'Search is quick now', { isFix: true }))).toEqual(alone)
    expect(look(before, finding(['fix checkout'], 'Rounding is right now', { isFix: true }))).toEqual(['checkout'])
  })

  test('a partial fix settles the first one and leaves its own', () => {
    const fix = finished('fix checkout', 1, { startedAt: NOW - 5 * MINUTE })
    const brief = build([attack, fix], [found, finding(['fix checkout'], 'Totals fixed, tax still off', { isOpen: true, isFix: true })])

    expect(rows(brief.look)).toEqual(['checkout: Totals fixed, tax still off\u2026'])
  })

  test('is in progress while somebody who started after it is on it, and needs a look otherwise', () => {
    const fixing = named('fix checkout', { startedAt: NOW - 5 * MINUTE })
    const beside = named('attack checkout (2)', { startedAt: NOW - 20 * MINUTE })

    expect(groups(build([attack, fixing], [found]))).toMatchObject({ look: [], progress: ['checkout'] })
    expect(groups(build([attack, beside], [found]))).toMatchObject({ look: ['checkout'], progress: [] })
  })

  test('two agents with one finding do not settle each other', () => {
    const agents = [attack, finished('attack checkout (2)', 6)]
    const both = finding(['attack checkout', 'attack checkout (2)'], 'Half fixed', { isOpen: true, isFix: true })

    expect(groups(build(agents, [both])).look).toEqual(['checkout'])
  })

  test('says nothing any more once the agent answered again', () => {
    const input = given([attack], [found])

    expect(buildBrief(remembering(input, { told: { [attack.id]: 'an older answer' } })).look).toEqual([])
  })
})

describe('the strip and the marks', () => {
  test('one block per agent of the swarm, by how it is doing', () => {
    const brief = build(
      [
        finished('alpha', 1),
        finished('bravo', 1),
        finished('charlie', 1, { state: 'failed' }),
        named('delta'),
        named('echo'),
        asking('foxtrot', 'wants to run git push', 2),
        finished('golf', 1, { state: 'killed' }),
        finished('older', 60, { swarm: 0 }),
      ],
      [],
      { problems: [problem('looping', ['delta'], 'made the same call 4 times')] },
    )

    expect(brief.strip).toEqual({ done: 2, needs: 1, wrong: 2, working: 1, stopped: 1 })
  })

  test('a row is marked by its most pressing trouble, and so is each agent in it', () => {
    const agents = [
      finished('attack checkout', 6, { startedAt: NOW - 20 * MINUTE }),
      named('alpha'),
      asking('bravo', 'wants to run git push', 2),
      finished('charlie', 1),
      named('delta'),
    ]
    const brief = build(agents, [finding(['attack checkout'], 'Totals are wrong', { isOpen: true })], {
      problems: [problem('stalled', ['alpha'], 'quiet for 7m')],
    })

    expect(brief.look.map(part => [part.name, part.mark])).toEqual([
      ['bravo', 'needs'],
      ['alpha', 'wrong'],
      ['attack checkout', 'needs'],
    ])
    expect(brief.progress.map(part => part.mark)).toEqual(['working'])
    expect(brief.settled.map(part => part.mark)).toEqual(['done'])
    expect(brief.look.flatMap(part => part.steps.map(step => step.mark))).toEqual(['needs', 'wrong', 'needs'])
  })
})

describe('when the swarm is over', () => {
  const start = { startedAt: NOW - 15 * MINUTE }
  const over = [
    finished('build checkout', 6, { ...start, edited: { '/repo/a.ts': 1, '/repo/b.ts': 1 } }),
    finished('fix checkout', 1, { startedAt: NOW - 5 * MINUTE, edited: { '/repo/b.ts': 2, '/repo/c.ts': 2 } }),
    finished('alpha', 3, { ...start, state: 'failed' }),
  ]
  const problems = [problem('failed', ['alpha'], 'no test database')]

  test('it says how long it took, how it came out and what is left', () => {
    const brief = build(over, [], { problems })

    expect(brief).toMatchObject({
      isOver: true,
      title: 'Swarm finished in 14m',
      counts: '3 agents on 2 parts \u00b7 2 done \u00b7 1 failed \u00b7 3 files edited',
    })
    expect(rows(brief.look)).toEqual(['alpha: failed, no test database\u2026'])
    expect(briefText(brief)).toMatch(/Left for you:\n {2}alpha: failed/)
  })

  test('files are only counted when every edit was heard', () => {
    expect(build(over, [], { problems, isRejoined: true }).counts).toBe('3 agents on 2 parts \u00b7 2 done \u00b7 1 failed')
  })

  test('it is not over while anybody works or waits', () => {
    expect(build([...over, named('bravo')]).isOver).toBe(false)
    expect(build([...over, asking('bravo', 'wants to run ls', 2)]).isOver).toBe(false)
  })

  test('a swarm that was stopped did not finish', () => {
    expect(build([finished('alpha', 1, { startedAt: NOW - 90_000, state: 'killed' })]).title).toBe('Swarm stopped after less than a minute')
  })
})

describe('Caught up', () => {
  const agents = [
    finished('alpha', 4),
    finished('bravo', 4, { state: 'failed' }),
    asking('charlie', 'wants to run git push', 6),
    named('delta'),
  ]
  const problems = [problem('failed', ['bravo'], 'ended with an error'), problem('stalled', ['delta'], 'quiet for 7m')]
  const input = given(agents, [finding(['alpha'], 'Totals are wrong', { isOpen: true })], { problems })

  test('settles what had ended by then, and keeps what still waits or is stuck', () => {
    expect(groups(buildBrief(input)).look).toEqual(['charlie', 'delta', 'bravo', 'alpha'])
    expect(groups(buildBrief(remembering(input, { caughtUpAt: NOW - 2 * MINUTE })))).toEqual({
      look: ['charlie', 'delta'],
      progress: [],
      settled: ['alpha', 'bravo'],
    })
  })

  test('does not settle what ended after it', () => {
    expect(groups(buildBrief(remembering(input, { caughtUpAt: NOW - 5 * MINUTE }))).look).toHaveLength(4)
  })
})

describe('in progress', () => {
  const at = (minutes: number) => ({ startedAt: NOW - minutes * MINUTE })

  test('a few parts say what each is doing, the longest at it first', () => {
    const brief = build([
      named('build checkout', { ...at(4), doing: { what: 'reading the TLS tests', at: NOW } }),
      named('build search', { ...at(12), doing: { what: 'running npm test', at: NOW } }),
      named('alpha', { ...at(1), doing: { what: 'reading docs/a.md', at: NOW } }),
    ])

    expect(rows(brief.progress)).toEqual([
      'search: running npm test (build, 12m)',
      'checkout: reading the TLS tests (build, 4m)',
      'alpha: reading docs/a.md (1m)',
    ])
  })

  test('one line stands for all of them: how many, and who has been at it the longest', () => {
    const brief = build([
      named('build checkout', at(4)),
      named('attack checkout', at(3)),
      named('build search', at(12)),
      // Waits on the person, so it is not among the ones that are fine.
      asking('alpha', 'wants to run git push', 2, at(30)),
    ])

    expect(brief.healthy).toBe('3 working fine  longest: search, 12m')
    expect(build([finished('alpha', 1)]).healthy).toBe('')
  })

  test('several at work on one part are one row', () => {
    const brief = build([named('attack checkout (1)', at(9)), named('attack checkout (2)', at(3))])

    expect(brief.progress[0]?.text).toMatch(/\(attack 1, 9m, \+1 more\)$/)
  })

  test('an agent that waits on its own background work says so', () => {
    expect(build([named('alpha', { ...at(2), state: 'waiting' })]).progress[0]?.text).toBe(
      'waiting on its own background work (2m)',
    )
  })
})

describe('settled', () => {
  test('says the latest that came out of each part, the newest first', () => {
    const brief = build(
      [
        finished('build checkout', 7, { answer: 'Built it.' }),
        finished('fix checkout', 3, { answer: 'Long story.' }),
        finished('alpha', 1, { answer: '## Four packages are behind' }),
        finished('bravo', 2),
      ],
      [finding(['fix checkout'], 'Totals add up now', { isFix: true })],
    )

    expect(rows(brief.settled)).toEqual([
      'alpha: Four packages are behind',
      'bravo: finished',
      'checkout: Totals add up now\u2026',
    ])
  })

  test('what finished since the person last looked is new', () => {
    const brief = build([finished('alpha', 1), finished('bravo', 60), finished('charlie', 2)])

    expect(brief.settled.map(part => part.isNew)).toEqual([true, true, false])
    expect(settledNote(brief.settled)).toBe('3 parts, 2 new')
    expect(settledNote(brief.settled.slice(2))).toBe('1 part')
  })

  test('"unclear" does not hide what an agent did answer', () => {
    const agents = [finished('alpha', 1, { answer: 'Four packages are behind' }), finished('bravo', 2)]

    expect(rows(build(agents, [finding(['alpha', 'bravo'], 'unclear')]).settled)).toEqual([
      'alpha: Four packages are behind',
      'bravo: unclear',
    ])
  })

  test('an agent of an older swarm is only there while it is at work', () => {
    const old = { swarm: 0 }

    expect(groups(build([named('alpha'), finished('bravo', 60, old), finished('charlie', 1, old), named('delta', old)]))).toEqual({
      look: [],
      progress: ['alpha', 'delta'],
      settled: [],
    })
  })

  describe('a problem of an older swarm', () => {
    const old = { swarm: 0 }
    const failed = (name: string, over: Partial<Agent> = {}) => finished(name, 60, { ...old, state: 'failed', ...over })
    const why = (...who: string[]) => ({ problems: who.map(name => problem('failed', [name], 'on an API error')) })

    const left = (brief: Brief) => namesOf(brief.earlier ?? [])

    test('a failed agent stays, apart from the new swarm and out of its counts and summary', () => {
      const brief = build([named('alpha'), failed('bravo')], [], why('bravo'))

      expect(groups(brief)).toEqual({ look: [], progress: ['alpha'], settled: [] })
      expect(rows(brief.earlier ?? [])).toEqual(['bravo: failed, on an API error\u2026'])
      expect([brief.title, brief.counts]).toEqual(['1 agent', '0 done, 1 working'])
      expect(brief.summary).not.toMatch(/bravo/)
      expect(briefText(brief)).toMatch(/^1 problem left from earlier tasks: bravo$/m)
    })

    test('with nothing wrong there is no such line', () => {
      const brief = build([named('alpha'), finished('bravo', 1, old)])

      expect(brief.earlier).toBeUndefined()
      expect(briefText(brief)).not.toMatch(/bravo|earlier/)
    })

    test('a part with a problem in both swarms is in each, with its own agents', () => {
      const agents = [failed('attack checkout'), finished('fix checkout', 1, { state: 'failed', startedAt: NOW - 90 * MINUTE })]
      const brief = build(agents, [], why('attack checkout', 'fix checkout'))

      expect(brief.look.map(part => part.steps.map(step => step.id))).toEqual([[idOf('fix checkout')]])
      expect(brief.earlier?.map(part => part.steps.map(step => step.id))).toEqual([[idOf('attack checkout')]])
      expect(brief.earlier?.[0]?.key).not.toBe(brief.look[0]?.key)
    })

    test('a summary the model wrote for the swarm before is not shown for this one', () => {
      const input = given([named('alpha'), finished('bravo', 60, old)])
      const counts = buildBrief(input).counts
      const memo = (of: BriefInput) => ({ written: { at: NOW - MINUTE, read: 'Bravo is done.', findings: [], counts, mark: swarmMark(of) } })

      expect(buildBrief(remembering(input, memo(input))).summary).toBe('Bravo is done.')
      expect(buildBrief(remembering(input, memo({ ...input, swarm: 0 }))).summary).not.toMatch(/Bravo/)
    })

    test('so does an open problem one reported', () => {
      const agents = [named('alpha'), finished('bravo', 60, old), finished('charlie', 60, old)]
      const findings = [finding(['bravo'], 'The build is broken', { isOpen: true }), finding(['charlie'], 'All good')]

      expect(left(build(agents, findings))).toEqual(['bravo'])
    })

    test('Caught up takes it away, and closing the pane does not', () => {
      const input = given([named('alpha'), failed('bravo')], [], why('bravo'))
      const look = (memo: Partial<Memo>) => left(buildBrief(remembering(input, memo)))

      expect(look({ clearedAt: NOW - MINUTE })).toEqual(['bravo'])
      expect(look({ caughtUpAt: NOW - MINUTE })).toEqual([])
    })

    test('one that a later agent took over or fixed does not come back', () => {
      const start = NOW - 50 * MINUTE
      const redone = finished('fix checkout', 40, { ...old, startedAt: start })
      const broken = failed('build checkout')

      expect(left(build([named('alpha'), broken, redone], [], why('build checkout')))).toEqual([])

      const reported = finished('build checkout', 60, old)
      const findings = [
        finding(['build checkout'], 'The build is broken', { isOpen: true }),
        finding(['fix checkout'], 'The build works', { isFix: true }),
      ]

      expect(left(build([named('alpha'), reported, redone], findings))).toEqual([])
    })

    test('one somebody stopped is no problem, so it goes', () => {
      const brief = build([named('alpha'), finished('bravo', 60, { ...old, state: 'killed' })])

      expect([left(brief), brief.stopped]).toEqual([[], []])
    })

    test('a part is not called stopped for an agent that is no longer on show', () => {
      const brief = build([
        finished('build checkout', 60, { ...old, state: 'killed', startedAt: NOW - 90 * MINUTE }),
        finished('attack checkout', 1, { startedAt: NOW - 80 * MINUTE }),
        named('alpha'),
      ])

      expect([brief.stopped, namesOf(brief.settled)]).toEqual([[], ['checkout']])
    })
  })
})

describe('what an opened row says', () => {
  const detail = (agent: Agent, findings: Finding[] = [], over: Partial<BriefInput> = {}) =>
    stepDetail(agent, given([agent], findings, over))

  test('a finding stands above the whole answer, and is not said twice', () => {
    const agent = finished('alpha', 1, { answer: 'All 40 quotes match.\n\n- One.\n- Two.' })

    expect(detail(agent, [finding(['alpha'], 'Every quote checks out')])).toBe(
      'Every quote checks out\nAll 40 quotes match.\n- One.\n- Two.',
    )
    expect(detail(agent, [finding(['alpha'], 'All 40 quotes match')])).toBe('All 40 quotes match.\n- One.\n- Two.')
    expect(build([agent]).settled[0]?.steps[0]?.hasMore).toBe(true)
  })

  test('it is the few sentences the model gave, never the whole answer', () => {
    const agent = finished('alpha', 1, { answer: `findings: what: ${'if s != nil && s.Status == Pending. '.repeat(60)}` })
    const said = 'A power cut can count as valid although no power was cut. Ask again after the move.'

    expect(detail(agent, [finding(['alpha'], 'early move counts as valid', { isOpen: true, detail: said })])).toBe(
      `early move counts as valid\n${said}`,
    )
    // The model had no more to say: then neither has the row.
    expect(detail(agent, [finding(['alpha'], 'nothing found', { detail: '' })])).toBe('nothing found')
  })

  test('without the model it is the start of the answer, in whole sentences', () => {
    const said = detail(finished('alpha', 1, { answer: 'The totals are wrong above ten items. '.repeat(40) }))

    expect(said.length <= 240).toBe(true)
    expect(said).toMatch(/above ten items\.$/)
  })

  test('an agent there is something to do about always opens, and says where the person can go', () => {
    const steps = (agent: Agent) =>
      build([agent], [finding(['alpha'], 'Totals are wrong', { isOpen: true })]).look.flatMap(part => part.steps)

    expect(steps(asking('alpha', 'wants to run ls', 2))).toMatchObject([{ hasMore: true, go: 'agent' }])
    expect(steps({ ...asking('alpha', 'wants to run ls', 2), isWorkflow: true })).toMatchObject([{ go: 'chat' }])
    // One that ended is off Claude Code's own list, and cannot be shown any more.
    expect(steps(finished('alpha', 1, { answer: 'Totals are wrong' }))).toMatchObject([{ hasMore: true, go: 'chat' }])
    // Nothing to do about a healthy one.
    expect(build([finished('alpha', 1)]).settled[0]?.steps[0]?.go).toBeUndefined()
  })

  test('the message for the main chat names the agent and says what is wrong', () => {
    const open = finding(['alpha'], 'early move counts as valid', { isOpen: true, detail: 'Ask again after the move.' })
    const done = finished('alpha', 1)
    const failed = finished('alpha', 1, { state: 'failed', answer: '' })

    expect(chatDraft(done, given([done], [open]))).toBe(
      'The agent "alpha" left this open: early move counts as valid. Ask again after the move. Can you take care of it?',
    )
    expect(chatDraft(failed, given([failed], [], { problems: [problem('failed', ['alpha'], 'ended with an error')] }))).toBe(
      'The agent "alpha" ended early: failed, ended with an error. Can you look into it?',
    )
  })

  test('an ask says its whole question, then what the agent is doing', () => {
    const agent = named('alpha', {
      asks: [{ id: 'call', what: 'wants to run git\u2026', full: 'wants to run git push origin main', since: NOW - MINUTE }],
      doing: { what: 'pushing the branch', at: NOW },
    })

    // The command on a line of its own, which the pane keeps to two rows.
    expect(detail(agent)).toBe('wants to run git\u2026 (1m)\n$ git push origin main\npushing the branch')
  })

  test('an opened question is there in full, and what is asked for is said once', () => {
    const since = NOW - MINUTE
    const question = named('alpha', { asks: [{ id: 'call', what: 'asks "Drop\u2026"', full: 'asks "Drop the table, or keep it?"', since }] })
    const copy = named('bravo', {
      asks: [{ id: 'call', what: 'wants to copy the test files', full: 'wants to run cp -R a b', since }],
      doing: { what: 'Copy the test files', at: NOW - 2 * MINUTE },
    })

    expect(detail(question)).toMatch(/^asks "Drop the table, or keep it\?" \(1m\)/)
    expect(detail(copy)).toBe('wants to copy the test files (1m)\n$ cp -R a b')
    // In a message to Claude the plain words are enough.
    expect(chatDraft(copy, given([copy]))).toBe('The agent "bravo" needs a look: wants to copy the test files (1m). Can you check on it?')
  })

  test('a failure that quotes the last words does not say them twice', () => {
    const agent = finished('alpha', 1, { state: 'failed', answer: 'No test database is running.\nStart one first.' })
    const problems = [problem('failed', ['alpha'], 'No test database is running')]

    expect(detail(agent, [], { problems })).toBe('failed, No test database is running\nStart one first.')
  })

  test('a short answer has nothing more to say, so its row cannot be opened', () => {
    const part = build([finished('alpha', 1, { answer: 'Four packages are behind.' })]).settled[0]

    expect(part?.steps[0]).toMatchObject({ text: 'Four packages are behind.', hasMore: false })
    expect(part?.text).toBe('Four packages are behind.')
  })

  test('a long line is cut to a few words and ends in an ellipsis', () => {
    const agent = named('alpha', { doing: { what: 'Work out when each write was confirmed, lost or left unknown', at: NOW } })
    const step = build([agent]).progress[0]?.steps[0]

    expect(step?.text.split(' ').length).toBeLessThanOrEqual(8)
    expect(step?.text).toMatch(/\u2026$/)
  })
})

describe('the summary', () => {
  const agents = [named('alpha'), finished('bravo', 1)]
  /** The input as it is right after the model wrote its summary of it. */
  const justWritten = (input: BriefInput): BriefInput => {
    const { counts } = buildBrief(input)

    return {
      ...input,
      memo: { ...input.memo, written: { at: NOW - MINUTE, read: 'Nearly there.', findings: [], counts, mark: swarmMark(input) } },
    }
  }

  test('is the one the model wrote while the same parts need a look', () => {
    expect(buildBrief(justWritten(given(agents))).summary).toBe('Nearly there.')
  })

  test('gives way to a plain one as soon as that changes, or it is long out of date', () => {
    const written = justWritten(given(agents))
    const stuck = { ...written, problems: [problem('stalled', ['alpha'], 'quiet for 7m')] }

    expect(buildBrief(stuck).summary).toBe('Still going, but alpha needs a look.')
    expect(buildBrief({ ...written, isWrittenCurrent: false }).summary).toBe('Nearly there.')
    expect(buildBrief({ ...written, isWrittenCurrent: false, now: NOW + 5 * MINUTE }).summary).toBe(
      'Going fine so far. Nothing needs you or looks wrong.',
    )
    // New agents make it old as well.
    expect(buildBrief({ ...written, agents: [...agents, named('charlie')], now: NOW + 5 * MINUTE }).summary).toMatch(/^Going fine/)
    // Left alone it stays true, however old it is.
    expect(buildBrief({ ...written, now: NOW + 50 * MINUTE }).summary).toBe('Nearly there.')
  })

  test('a plain one is there before the model wrote any', () => {
    const plain = (some: Agent[], over: Partial<BriefInput> = {}) =>
      buildBrief(remembering(given(some, [], over), { written: null })).summary
    const failed = ['alpha', 'bravo', 'charlie', 'delta']

    expect(plain(agents)).toBe('Going fine so far. Nothing needs you or looks wrong.')
    expect(plain([finished('alpha', 1)])).toBe('All finished. Nothing needs a look.')
    expect(
      plain(
        failed.map(name => finished(name, 1, { state: 'failed' })),
        { problems: failed.map(name => problem('failed', [name], 'ended with an error')) },
      ),
    ).toBe('All finished, but alpha, bravo and 2 more need a look.')
  })

  test('one an earlier version left behind is not shown', () => {
    const old = remembering(given(agents), { written: { at: NOW, read: 'On track: all fine.', findings: [], counts: '' } })

    expect(buildBrief(old).summary).not.toMatch(/On track/)
  })
})

describe('what the model is told of each part', () => {
  test('one line per part, and a problem somebody is on is still called open', () => {
    const agents = [
      finished('attack checkout', 6, { startedAt: NOW - 20 * MINUTE }),
      named('fix checkout', { startedAt: NOW - 5 * MINUTE, doing: { what: 'editing cart.ts', at: NOW } }),
      asking('alpha', 'wants to run git push', 2),
      finished('bravo', 1, { answer: 'Four packages are behind' }),
    ]

    expect(partNotes(given(agents, [finding(['attack checkout'], 'Totals are wrong', { isOpen: true })]))).toEqual([
      { part: 'alpha', state: 'needs a look', text: 'wants to run git push (2m)' },
      {
        part: 'checkout',
        state: 'in progress',
        text: 'open problem from attack: Totals are wrong; now editing cart.ts (fix, 5m)',
      },
      { part: 'bravo', state: 'settled', text: 'Four packages are behind' },
    ])
  })
})

describe('names', () => {
  test('no raw agent id reaches what is drawn when agents have no names', () => {
    const ids = ['a1b2c3d4e5f60718', 'b1b2c3d4e5f60719', 'c1b2c3d4e5f60720']
    const brief = build([
      agent({ id: ids[0] ?? '' }),
      agent({ id: ids[1] ?? '', name: ids[1], state: 'completed', endedAt: NOW }),
      agent({ id: ids[2] ?? '', description: '', state: 'completed', endedAt: NOW }),
    ])
    // The keys are never drawn, and neither is the id a step is found by.
    const seen = [...brief.look, ...brief.progress, ...brief.settled].flatMap(part => [
      part.name,
      part.text,
      ...part.steps.flatMap(step => [step.who, step.text]),
    ])

    for (const id of ids) {
      expect(`${seen.join(' ')} ${briefText(brief)}`).not.toContain(id)
    }
  })
})

describe('after the pane was closed', () => {
  /** As it opens again, when it was closed `minutes` ago. */
  const reopened = (minutes: number, agents: Agent[], findings: Finding[] = [], memo: Partial<Memo> = {}, problems: Problem[] = []) =>
    buildBrief(remembering(given(agents, findings, { problems }), { clearedAt: NOW - minutes * MINUTE, ...memo }))

  test('what had finished by then is gone, from the counts too', () => {
    const brief = reopened(3, [finished('scan', 5), named('docs')])

    expect(groups(brief)).toEqual({ look: [], progress: ['docs'], settled: [] })
    expect([brief.title, brief.counts, brief.strip.done]).toEqual(['1 agent', '0 done, 1 working', 0])
  })

  test('what finished since is there', () => {
    const brief = reopened(3, [finished('scan', 5), finished('docs', 1)])

    expect(namesOf(brief.settled)).toEqual(['docs'])
    expect([brief.title, brief.counts]).toEqual(['Nothing running', '1 agent \u00b7 1 done'])
  })

  test('with nothing left to show it says so in a line', () => {
    const brief = reopened(3, [finished('scan', 5), finished('docs', 4)])

    expect([brief.title, brief.counts, brief.summary]).toEqual(['Nothing running', 'Last swarm: 2 done', ''])
    expect(headOf(brief)).toBe('Nothing running. Last swarm: 2 done.')
    expect(briefText(brief)).not.toMatch(/Summary|scan|docs/)
  })

  test('a failed agent and an open problem stay until Caught up', () => {
    const agents = [finished('scan', 5, { state: 'failed' }), finished('docs', 5), finished('lint', 5)]
    const open = [finding(['docs'], 'The build is broken.', { isOpen: true })]
    const failed = [problem('failed', ['scan'], 'failed after 5m')]

    expect(groups(reopened(3, agents, open, {}, failed))).toEqual({ look: ['scan', 'docs'], progress: [], settled: [] })
    expect(groups(reopened(3, agents, open, { caughtUpAt: NOW - 4 * MINUTE }, failed))).toEqual({
      look: [],
      progress: [],
      settled: [],
    })
  })

  test('a summary made before it is not shown for what is left', () => {
    const agents = [finished('scan', 5), named('docs')]
    const written = { at: NOW - 4 * MINUTE, read: 'Scan is done.', findings: [], counts: '1 done, 1 working' }

    expect(reopened(3, agents, [], { written }).summary).not.toMatch(/Scan is done/)
  })

  test('nothing is left out while it was never closed', () => {
    expect(namesOf(build([finished('scan', 5), named('docs')]).settled)).toEqual(['scan'])
  })
})

describe('the small print', () => {
  test('is absent when there is nothing to say', () => {
    expect(build([named('alpha')])).toMatchObject({ stale: null, footer: null })
  })

  test('the stale note says how old the written part is, and why', () => {
    const input = given([named('alpha')])
    const writeError = { at: NOW, why: 'overloaded 529' }

    expect(buildBrief(remembering(input, { writeError })).stale).toBe(
      'Written part is 1m old (last call failed: overloaded 529)',
    )
    expect(buildBrief(remembering(input, { writeError, written: null })).stale).toBe(
      'No written part yet (last call failed: overloaded 529)',
    )
  })

  test('the footer adds up the calls and tokens of the brief itself', () => {
    expect(buildBrief(remembering(given([named('alpha')]), { tokens: { calls: 3, input: 4100, output: 950 } })).footer).toBe(
      'brief so far: 5k tokens, 3 calls',
    )
  })
})

describe('findingFor', () => {
  test('gives the finding while it still speaks for the agent', () => {
    const alpha = finished('alpha', 1, { answer: 'Four packages are behind' })
    const { memo } = given([alpha], [finding(['alpha'], 'lodash alone is behind')])

    expect(findingFor(alpha, memo)).toBe('lodash alone is behind')
    expect(findingFor({ ...alpha, answer: 'Checked again: none are' }, memo)).toBeNull()
    expect(findingFor(finished('bravo', 1), memo)).toBeNull()
  })
})

describe('as plain text', () => {
  test('it holds every group, and the settled parts by name once there are many', () => {
    const settled = ['bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf']
    const agents = [asking('alpha', 'wants to run git push', 2), named('hotel'), ...settled.map((name, i) => finished(name, i + 1))]
    const text = briefText(build(agents))

    expect(text.split('\n')).toEqual([
      '8 agents: 6 done, 1 working, 1 needs you',
      'Summary: Still going, but alpha needs a look.',
      'Needs a look:',
      '  alpha: wants to run git push (2m)',
      'In progress:',
      expect.stringMatching(/^  hotel: /),
      'Settled (6 parts, 6 new): bravo, charlie, delta, echo, foxtrot, golf',
    ])
  })
})

describe('a very large swarm', () => {
  test('five hundred agents take no longer than they should', () => {
    const steps = ['build', 'attack', 'fix', 'check', 'review']
    const agents = several(500, i =>
      finished(`${steps[i % 5]} area${Math.floor(i / 5)}`, 1 + (i % 7), { answer: `Result ${i}. ${'word '.repeat(700)}` }),
    )
    const brief = build(agents)

    expect(brief.counts).toMatch(/^500 agents on 100 parts/)
    // What is stored and compared every few seconds holds no whole answers.
    expect(JSON.stringify(brief).length).toBeLessThan(150_000)
  })
})
