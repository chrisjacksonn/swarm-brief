import { describe, expect, test } from 'claude-code/testing'

import type { Brief, Limits, Part } from '../types'

import { buildBrief, stepDetail } from '../hooks/brief'
import type { BriefInput } from '../hooks/brief'
import { DEMO_SECONDS, DEMO_SPEED, demoAt } from '../hooks/demo'

const LIMITS: Limits = {
  stallMinutes: 5,
  loopSameCalls: 4,
  loopFailStreak: 3,
  needsYouAfterSeconds: 10,
  popupSeconds: 15,
  alertMinutes: 5,
  autoOpenAgents: 4,
  newSwarmAfterIdleMinutes: 30,
  tickSeconds: 5,
  model: 'haiku',
  writeEverySeconds: 60,
  maxAgentsPerWrite: 12,
  trimTask: 200,
  trimMessage: 400,
  trimResult: 1200,
  maxOutputTokens: 700,
  modelTimeoutSeconds: 45,
}

const START = 1_700_000_000_000
const PARTS = ['catalog', 'checkout', 'search', 'emails', 'login', 'deploy']
// Every quarter of a second, and on past the end.
const WALK = Array.from({ length: (DEMO_SECONDS + 15) * 4 + 1 }, (_, index) => index / 4)

/** What the pane is given at that second of the demo. */
function given(seconds: number, limits: Limits = LIMITS): BriefInput {
  return { ...demoAt(seconds, START, limits), swarm: 1, limits, now: START + seconds * 1000 * DEMO_SPEED }
}

const known = new Map<number, Brief>()

/** What the pane shows at that second. Made once for each, since several tests walk the whole demo. */
function briefAt(seconds: number): Brief {
  const brief = known.get(seconds) ?? buildBrief(given(seconds))

  known.set(seconds, brief)

  return brief
}

const allParts = (brief: Brief): Part[] => [...brief.look, ...brief.progress, ...brief.settled]
const names = (parts: readonly Part[]) => parts.map(part => part.name)
const groups = (brief: Brief) => [names(brief.look), names(brief.progress), names(brief.settled)]
const textOf = (parts: readonly Part[], name: string) => parts.find(part => part.name === name)?.text ?? ''

/** The number in front of a word of the counts: 7 for `done` in `7 done, 3 working`. */
const counted = (brief: Brief, word: RegExp) =>
  Number(new RegExp(`(\\d+) (?:${word.source})`).exec(brief.counts)?.[1] ?? 0)

/** Everything a person could read at that second, with every row opened. */
function readable(seconds: number): string[] {
  const input = given(seconds)
  const brief = buildBrief(input)

  return [
    brief.title,
    brief.counts,
    brief.summary,
    brief.healthy,
    ...allParts(brief).flatMap(part => [
      part.name,
      part.fullName ?? '',
      part.text,
      ...part.steps.flatMap(step => [step.who, step.text]),
    ]),
    ...input.agents.map(agent => stepDetail(agent, input)),
  ]
}

describe('the story, beat by beat', () => {
  test('agents start a few at a time, each at something a person can picture', () => {
    expect(groups(briefAt(0))).toEqual([[], ['catalog', 'checkout'], []])
    expect(groups(briefAt(3))).toEqual([[], ['catalog', 'checkout', 'search', 'emails'], []])
    expect(groups(briefAt(6))).toEqual([[], ['catalog', 'checkout', 'search', 'emails', 'login'], []])
    expect(textOf(briefAt(3).progress, 'checkout')).toContain('writing the cart total')
    expect(textOf(briefAt(6).progress, 'checkout')).toContain('adding the payment form')
  })

  test('the first ones finish and their parts settle, the newest first', () => {
    // The part of the first one to finish stays in progress: a test takes over.
    expect(briefAt(8).strip.done).toBe(1)
    expect(textOf(briefAt(8).progress, 'catalog')).toContain('opening every product page')
    expect(groups(briefAt(10))).toEqual([[], ['checkout', 'search', 'login', 'catalog'], ['emails']])
    expect(textOf(briefAt(10).settled, 'emails')).toContain('Receipts go out once per order')
    expect(names(briefAt(14).settled)).toEqual(['catalog', 'emails'])
    expect(names(briefAt(25).settled)).toEqual(['search', 'emails', 'catalog'])
  })

  test('an attack finds a problem, a fix takes it over and settles it', () => {
    expect(names(briefAt(17).progress)).toContain('checkout')

    const found = briefAt(18)

    expect(names(found.look)).toEqual(['checkout'])
    expect(found.look[0]).toMatchObject({ mark: 'needs' })
    expect(found.look[0]?.text).toContain('Two coupons push the total below zero')

    const taken = briefAt(21)

    expect(names(taken.look)).toEqual([])
    expect(textOf(taken.progress, 'checkout')).toContain('fix')

    const fixed = briefAt(28)

    expect(names(fixed.settled)[0]).toBe('checkout')
    expect(textOf(fixed.settled, 'checkout')).toContain('The total now stops at zero')
  })

  test('one waits on a permission for a while and is answered', () => {
    expect(names(briefAt(28).progress)).toContain('deploy')

    for (const second of [29, 31, 33, 34.75]) {
      const brief = briefAt(second)

      expect(brief.look[0]).toMatchObject({ name: 'deploy', mark: 'needs' })
      expect(brief.look[0]?.text).toContain('wants to run git push origin staging')
      expect(counted(brief, /needs you/)).toBe(1)
    }

    expect(names(briefAt(35).progress)).toEqual(['deploy'])
    expect(textOf(briefAt(39).settled, 'deploy')).toContain('The shop is live on staging')
  })

  test('one loops on a failing test, below the one that waits', () => {
    expect(names(briefAt(30.75).look)).toEqual(['deploy'])
    expect(names(briefAt(31).look)).toEqual(['deploy', 'login'])

    for (const second of [31, 35, 41.75]) {
      const login = briefAt(second).look.find(part => part.name === 'login')

      expect(login).toMatchObject({ mark: 'wrong' })
      expect(login?.text).toContain('looping')
      expect(login?.text).toContain('npm test login')
    }
  })

  test('it ends with one part left for the person and the rest settled', () => {
    for (const second of [42, DEMO_SECONDS, DEMO_SECONDS + 15, 10_000]) {
      const brief = briefAt(second)

      expect(brief.isOver).toBe(true)
      expect(names(brief.look)).toEqual(['login'])
      expect(brief.look[0]).toMatchObject({ mark: 'wrong' })
      expect(brief.look[0]?.text).toContain('no test database is running')
      expect(brief.progress).toEqual([])
      expect(names(brief.settled)).toEqual(['deploy', 'checkout', 'search', 'emails', 'catalog'])
      expect(brief.settled.every(part => part.mark === 'done' && part.isNew)).toBe(true)
      expect(brief.strip).toEqual({ done: 11, needs: 0, wrong: 1, working: 0, stopped: 0 })
      expect(brief.title).toContain('14m')
      expect(brief.counts).toContain('12 agents on 6 parts')
      expect(brief.counts).toContain('24 files edited')
    }
  })
})

describe('at every moment', () => {
  test('the title, the counts, the strip and the groups add up', () => {
    let before = 0

    for (const second of WALK) {
      const brief = briefAt(second)
      const agents = demoAt(second, START, LIMITS).agents
      const { done, needs, wrong, working } = brief.strip
      const shown = allParts(brief)
      const head = brief.isOver ? brief.counts : brief.title
      const parts = new Set(names(shown)).size
      const drawn = shown.flatMap(part => part.steps.map(step => step.id))

      expect(brief.isOver).toBe(second >= 42)
      expect(agents.length).toBeGreaterThanOrEqual(before)
      expect(head).toContain(`${agents.length} agents${agents.length === parts ? '' : ` on ${parts} parts`}`)
      expect(done + needs + wrong + working).toBe(agents.length)
      expect(
        [/done/, /working/, /stuck/, /needs? you/, /failed/].reduce((sum, what) => sum + counted(brief, what), 0),
      ).toBe(agents.length)
      // Every agent is in one group, once, and no part is in two.
      expect(shown.length).toBe(parts)
      expect(drawn.sort()).toEqual(agents.map(agent => agent.id).sort())
      expect(names(shown).every(name => PARTS.includes(name))).toBe(true)
      before = agents.length
    }

    expect(before).toBe(12)
  })

  test('nothing looks wrong but what the story tells of', () => {
    for (const second of WALK) {
      const kinds = demoAt(second, START, LIMITS).problems.map(problem => problem.kind)

      expect(kinds).toEqual(second >= 42 ? ['failed'] : second >= 31 ? ['looping'] : [])
    }
  })

  test('an agent at work is always seen doing something', () => {
    for (const second of WALK) {
      for (const agent of demoAt(second, START, LIMITS).agents) {
        expect(agent.running.length).toBe(agent.state === 'running' ? 1 : 0)
      }
    }
  })

  test('no id is ever shown, and every text is short and plain', () => {
    // Half seconds are enough here: nothing in the story happens between them.
    for (const second of WALK.filter(at => at % 0.5 === 0)) {
      expect(readable(second).filter(text => /demo-|\u2014/.test(text))).toEqual([])
      expect(allParts(briefAt(second)).filter(part => part.text.length > 60)).toEqual([])
    }
  })

  test('it is told apart from real agents and costs nothing', () => {
    const { agents, memo } = demoAt(DEMO_SECONDS, START, LIMITS)

    expect(agents.every(agent => /^demo-\d+$/.test(agent.id) && !agent.isWorkflow && agent.tokenCount === 0)).toBe(true)
    expect(memo.tokens).toEqual({ calls: 0, input: 0, output: 0 })
    expect(briefAt(DEMO_SECONDS).footer).toBeNull()
  })
})

describe('the summary', () => {
  test('the written one is always the one shown, holds no digits and changes a few times', () => {
    const seen: string[] = []

    for (const second of WALK) {
      const { written } = demoAt(second, START, LIMITS).memo
      const { summary } = briefAt(second)

      expect(summary).toBe(written?.read ?? 'none')
      expect(/\d/.test(summary)).toBe(false)

      if (seen.at(-1) !== summary) {
        seen.push(summary)
      }
    }

    expect(seen.length).toBe(5)
    expect(new Set(seen).size).toBe(5)
  })

  test('it tells of every part that needs a look, and calls none of them fine', () => {
    for (const second of WALK) {
      const { look, summary } = briefAt(second)
      const good = summary
        .toLowerCase()
        .split(/[.,]? but |, and |[.]/)
        .filter(clause => /\b(?:fine|well|fixed|live|done|settled)\b/.test(clause))

      for (const name of names(look)) {
        expect(summary.toLowerCase()).toContain(name)
        expect(good.filter(clause => clause.includes(name))).toEqual([])
      }
    }
  })

  test('what it says has happened by then', () => {
    for (const second of WALK) {
      const { agents } = demoAt(second, START, LIMITS)
      const { look, summary } = briefAt(second)
      const agent = (name: string) => agents.find(one => one.name === name)
      const failures = agent('test login')?.recent.filter(call => call.failed === true).length ?? 0

      if (summary.includes('Nothing needs you')) {
        expect(look).toEqual([])
      }

      if (summary.includes('coupon bug')) {
        expect(agent('attack checkout (1)')?.state).toBe('completed')
      }

      if (summary.includes('Checkout is fixed')) {
        expect(agent('fix checkout')?.state).toBe('completed')
      }

      expect(summary.includes('waits for your go-ahead')).toBe(names(look).includes('deploy'))

      if (summary.includes('yet to pass its tests') || summary.includes('keep failing')) {
        expect(failures).toBeGreaterThanOrEqual(2)
        expect(agent('test login')?.state).toBe('running')
      }

      if (summary.includes('live on staging')) {
        expect(agent('deploy')?.state).toBe('completed')
      }
    }
  })
})

describe('any second, in any order', () => {
  test('the same second gives the same swarm, however it was reached', () => {
    const forward = WALK.map(second => JSON.stringify(demoAt(second, START, LIMITS)))
    const backward = [...WALK].reverse().map(second => JSON.stringify(demoAt(second, START, LIMITS)))

    expect(backward.reverse()).toEqual(forward)
  })

  test('past the end it stays as it ended', () => {
    const end = demoAt(DEMO_SECONDS, START, LIMITS)

    for (const second of [DEMO_SECONDS + 0.1, DEMO_SECONDS * 2, 1e9, Infinity]) {
      expect(demoAt(second, START, LIMITS)).toEqual(end)
    }
  })

  test('a second before it began, or none at all, is an empty swarm', () => {
    for (const second of [-1, NaN]) {
      expect(demoAt(second, START, LIMITS).agents).toEqual([])
      expect(briefAt(second).hasAgents).toBe(false)
    }
  })

  test('with other limits, or the checks turned off, the summary still holds', () => {
    const others: Partial<Limits>[] = [
      { stallMinutes: 1 },
      { stallMinutes: 0, loopSameCalls: 0, loopFailStreak: 0 },
      { loopSameCalls: 2, loopFailStreak: 2 },
      { needsYouAfterSeconds: 0 },
      { needsYouAfterSeconds: 3600 },
    ]

    for (const over of others) {
      for (const second of WALK.filter(at => at % 1 === 0)) {
        const { look, summary } = buildBrief(given(second, { ...LIMITS, ...over }))

        if (summary.includes('Nothing needs you')) {
          expect(look).toEqual([])
        }
      }
    }
  })
})
