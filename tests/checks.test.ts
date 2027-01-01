import { describe, expect, test } from 'claude-code/testing'

import type { Agent, Call, Limits } from '../types'

import { clashing, ended, findProblems, looping, stalled } from '../hooks/checks'
import { hash, resolvePath } from '../hooks/text'
import { type CallAnswer, createTracker, noteCallEnd, noteCallStart, noteSpawn } from '../hooks/tracker'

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
// Any fixed moment will do: the checks never read a clock.
const NOW = 1000 * MINUTE
const ID = 'a1b2c3d4e5f60718'

/** A healthy agent: running, and active just now. */
function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: ID,
    description: 'Scan the dependencies',
    type: 'general-purpose',
    isListed: true,
    isWorkflow: false,
    state: 'running',
    // Long enough ago that every activity time below falls after it.
    startedAt: NOW - 120 * MINUTE,
    lastActivityAt: NOW,
    tokenCount: 0,
    running: [],
    recent: [],
    edited: {},
    asks: [],
    swarm: 1,
    ...over,
  }
}

/** A finished call that worked: `npm test auth.spec` unless told otherwise, with the same result each time. */
function call(over: Partial<Call> = {}): Call {
  const tool = over.tool ?? 'Bash'
  const summary = over.summary ?? 'npm test auth.spec'

  return {
    id: 'call-1',
    tool,
    // Stands in for the tool plus its whole input: equal means the same call.
    sig: `${tool} ${summary}`,
    summary,
    startedAt: NOW - 2 * MINUTE,
    endedAt: NOW - MINUTE,
    failed: false,
    result: 'as before',
    ...over,
  }
}

/** The same call while it is still in flight: no end and no result yet. */
function inFlight(over: Partial<Call> = {}): Call {
  const made = call(over)

  delete made.endedAt
  delete made.failed
  delete made.result

  return made
}

/** The same call with a result nobody could read. */
function unread(made: Call): Call {
  const { result: _, ...rest } = made

  return rest
}

/**
 * A call history as the tracker holds it: the calls in the order given, ten
 * seconds apart, the finished ones in `recent` and the rest in `running`.
 */
function history(...made: Call[]): Pick<Agent, 'recent' | 'running'> {
  const timed = made.map((one, index) => {
    const startedAt = NOW - 20 * MINUTE + index * 10_000
    const placed: Call = { ...one, id: `call-${index + 1}`, startedAt }

    if (one.endedAt !== undefined) {
      placed.endedAt = startedAt + 5000
    }

    return placed
  })

  return {
    recent: timed.filter(one => one.endedAt !== undefined),
    running: timed.filter(one => one.endedAt === undefined),
  }
}

describe('stalled', () => {
  test('triggers at exactly the limit', () => {
    const quiet = agent({ lastActivityAt: NOW - 5 * MINUTE })

    expect(stalled(quiet, LIMITS, NOW)).toEqual({
      key: `stalled:${ID}:${NOW - 5 * MINUTE}`,
      kind: 'stalled',
      agentIds: [ID],
      evidence: 'quiet for 5m with no tool running',
    })
  })

  test('does not trigger one second before the limit', () => {
    const quiet = agent({ lastActivityAt: NOW - 5 * MINUTE + 1000 })

    expect(stalled(quiet, LIMITS, NOW)).toBeNull()
  })

  test('a long test run is not stalled: `npm test` 12 minutes in flight', () => {
    const began = NOW - 12 * MINUTE
    const testing = agent({
      lastActivityAt: began,
      running: [inFlight({ summary: 'npm test', startedAt: began })],
    })

    expect(stalled(testing, LIMITS, NOW)).toBeNull()

    // The call in flight is all that sets it apart from a stalled agent.
    expect(stalled({ ...testing, running: [] }, LIMITS, NOW)?.evidence).toBe('quiet for 12m with no tool running')
  })

  test('only a running agent can be stalled: not a waiting, idle, pending or ended one', () => {
    const lastActivityAt = NOW - 30 * MINUTE

    for (const state of ['waiting', 'idle', 'pending', 'completed', 'failed', 'killed'] as const) {
      expect(stalled(agent({ state, lastActivityAt }), LIMITS, NOW)).toBeNull()
    }

    expect(stalled(agent({ state: 'running', lastActivityAt }), LIMITS, NOW)?.kind).toBe('stalled')
  })

  test('an agent with an open ask is waiting on the person, not stalled', () => {
    const lastActivityAt = NOW - 20 * MINUTE
    const asks = [{ id: 'call-9', what: 'wants to run git push', since: lastActivityAt }]

    expect(stalled(agent({ lastActivityAt, asks }), LIMITS, NOW)).toBeNull()
    expect(stalled(agent({ lastActivityAt }), LIMITS, NOW)?.kind).toBe('stalled')
  })

  test('an agent heard from its spawn is judged even if it never did anything', () => {
    // Spawned an hour ago, and its first request was never answered.
    const startedAt = NOW - 60 * MINUTE

    expect(stalled(agent({ startedAt, lastActivityAt: startedAt }), LIMITS, NOW)?.evidence).toBe(
      'quiet for 1h with no tool running',
    )
  })

  test('an agent met in the middle of its run is judged only once it was seen at work', () => {
    const metAt = NOW - 30 * MINUTE

    // It may be deep in a call that began before the mod was watching.
    expect(stalled(agent({ metAt, lastActivityAt: metAt }), LIMITS, NOW)).toBeNull()
    expect(stalled(agent({ metAt, lastActivityAt: metAt - MINUTE }), LIMITS, NOW)).toBeNull()
    // Seen at work since, and quiet after that: now its silence means something.
    expect(stalled(agent({ metAt, lastActivityAt: metAt + 1 }), LIMITS, NOW)?.kind).toBe('stalled')
  })

  test('an agent whose loop the mod cannot hear is not judged', () => {
    const lastActivityAt = NOW - 30 * MINUTE

    expect(stalled(agent({ isUnseen: true, lastActivityAt }), LIMITS, NOW)).toBeNull()
  })

  test('two stalls of one agent are two problems, and one stall stays the same problem', () => {
    const first = agent({ lastActivityAt: NOW - 7 * MINUTE })
    const later = agent({ lastActivityAt: NOW + 20 * MINUTE })

    expect(stalled(first, LIMITS, NOW)?.key).toBe(stalled(first, LIMITS, NOW + 3 * MINUTE)?.key)
    expect(stalled(later, LIMITS, NOW + 30 * MINUTE)?.key).not.toBe(stalled(first, LIMITS, NOW)?.key)
  })

  test('the evidence says how many minutes it has been quiet', () => {
    const quiet = agent({ lastActivityAt: NOW - 7 * MINUTE - 30_000 })

    expect(stalled(quiet, LIMITS, NOW)?.evidence).toBe('quiet for 7m with no tool running')
  })

  test('an unlisted agent carries the workflow note', () => {
    const quiet = agent({ isListed: false, isWorkflow: true, lastActivityAt: NOW - 7 * MINUTE })

    expect(stalled(quiet, LIMITS, NOW)?.evidence).toBe(
      'quiet for 7m with no tool running (a workflow agent: its end may go unreported)',
    )
  })

  test('a different stallMinutes is respected', () => {
    const twoMinutes = agent({ lastActivityAt: NOW - 2 * MINUTE })
    const sevenMinutes = agent({ lastActivityAt: NOW - 7 * MINUTE })

    expect(stalled(twoMinutes, LIMITS, NOW)).toBeNull()
    expect(stalled(twoMinutes, { ...LIMITS, stallMinutes: 2 }, NOW)?.evidence).toBe('quiet for 2m with no tool running')

    expect(stalled(sevenMinutes, LIMITS, NOW)?.kind).toBe('stalled')
    expect(stalled(sevenMinutes, { ...LIMITS, stallMinutes: 10 }, NOW)).toBeNull()
  })
})

describe('looping', () => {
  // `npm test auth.spec` passing and failing: the same call with two outcomes.
  const pass = call()
  const fail = call({ failed: true })
  const status = call({ summary: 'git status' })
  const lintFail = call({ summary: 'npm run lint', failed: true })
  const read = call({ tool: 'Read', summary: 'read src/auth.ts' })
  const edit = call({ tool: 'Edit', summary: 'edit src/auth.ts', edits: '/repo/src/auth.ts' })

  // Each rule on its own, with the other one out of reach.
  const FAILS_ONLY: Limits = { ...LIMITS, loopSameCalls: 1000 }
  const REPEATS_ONLY: Limits = { ...LIMITS, loopFailStreak: 1000 }

  test('the same call 4 times is a loop', () => {
    const found = looping(agent(history(pass, pass, pass, pass)), LIMITS)

    expect(found).toEqual({
      key: `looping:${ID}:0:${hash(pass.sig)}`,
      kind: 'looping',
      agentIds: [ID],
      evidence: 'made the same call 4 times: `npm test auth.spec`',
    })
  })

  test('an agent that rests, or has ended, loops no more', () => {
    for (const state of ['idle', 'completed', 'failed'] as const) {
      expect(looping(agent({ ...history(fail, fail, fail), state }), LIMITS)).toBeNull()
    }
  })

  test('the same loop after a wake for new work is a second problem', () => {
    const first = looping(agent(history(fail, fail, fail)), LIMITS)
    const second = looping(agent({ ...history(fail, fail, fail), turn: 1 }), LIMITS)

    expect(second?.evidence).toBe(first?.evidence)
    expect(second?.key).not.toBe(first?.key)
  })

  test('the same call 3 times is not', () => {
    expect(looping(agent(history(pass, pass, pass)), LIMITS)).toBeNull()
  })

  test('a call still running is not counted yet: its result may be new', () => {
    expect(looping(agent(history(pass, pass, pass, inFlight())), LIMITS)).toBeNull()
    expect(looping(agent(history(pass, pass, pass, pass, inFlight())), LIMITS)?.evidence).toBe(
      'made the same call 4 times: `npm test auth.spec`',
    )
  })

  test('test, test, edit, test, test is normal work, not a loop', () => {
    expect(looping(agent(history(pass, pass, edit, pass, pass)), LIMITS)).toBeNull()
  })

  test('a failed edit in between changed nothing, so it is still a loop', () => {
    const editFail = call({ ...edit, failed: true })
    const found = looping(agent(history(pass, pass, editFail, pass, pass)), LIMITS)

    expect(found?.evidence).toBe('made the same call 4 times: `npm test auth.spec`')
  })

  test('an edit still in flight has changed nothing yet either', () => {
    const found = looping(agent(history(pass, pass, inFlight(edit), pass, pass)), LIMITS)

    expect(found?.evidence).toBe('made the same call 4 times: `npm test auth.spec`')
  })

  test('the same edit made 4 times is itself a loop', () => {
    const found = looping(agent(history(edit, edit, edit, edit)), LIMITS)

    expect(found?.evidence).toBe('made the same call 4 times: `edit src/auth.ts`')
  })

  test('the same tool with 4 different inputs is not a loop', () => {
    const made = history(
      call({ summary: 'npm test auth.spec' }),
      call({ summary: 'npm test api.spec' }),
      call({ summary: 'npm test db.spec' }),
      call({ summary: 'npm test ui.spec' }),
    )

    expect(looping(agent(made), LIMITS)).toBeNull()
  })

  test('the same call failing 3 times in a row is a loop, and the evidence says so', () => {
    const found = looping(agent(history(fail, fail, fail)), LIMITS)

    expect(found).toEqual({
      key: `looping:${ID}:0:${hash(fail.sig)}`,
      kind: 'looping',
      agentIds: [ID],
      evidence: '`npm test auth.spec` failed 3 times in a row',
    })
  })

  test('fail, fail, success, fail is not 3 in a row, nor the same result 4 times', () => {
    expect(looping(agent(history(fail, fail, pass, fail)), LIMITS)).toBeNull()
  })

  test('three different commands each failing once is not a loop', () => {
    const buildFail = call({ summary: 'npm run build', failed: true })

    expect(looping(agent(history(fail, lintFail, buildFail)), LIMITS)).toBeNull()
  })

  test('failures of one call are still in a row with other calls between them', () => {
    const found = looping(agent(history(fail, read, fail, status, fail)), LIMITS)

    expect(found?.evidence).toBe('`npm test auth.spec` failed 3 times in a row')
  })

  test('an edit between the failures is a try at mending it: that takes twice as many failures', () => {
    const tries = [1, 2, 3, 4, 5].flatMap(nr => [fail, { ...edit, sig: `Edit ${nr}` }])

    expect(looping(agent(history(...tries)), LIMITS)).toBeNull()
    // Five edits, and it still fails in exactly the same way.
    expect(looping(agent(history(...tries, fail)), LIMITS)?.evidence).toBe('`npm test auth.spec` failed 6 times in a row')
  })

  test('an edit after three failures ends the loop, and three more failures after it are one again', () => {
    expect(looping(agent(history(fail, fail, fail, edit)), LIMITS)).toBeNull()
    expect(looping(agent(history(fail, fail, edit, fail, fail)), LIMITS)).toBeNull()
    expect(looping(agent(history(fail, fail, edit, fail, fail, fail)), LIMITS)?.evidence).toBe(
      '`npm test auth.spec` failed 5 times in a row',
    )
  })

  test('failing in another way after each edit is progress, however long it goes on', () => {
    const made = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].flatMap(result => [{ ...fail, result }, edit])

    expect(looping(agent(history(...made)), LIMITS)).toBeNull()
  })

  test('failing in another way with nothing done about it takes twice as many failures', () => {
    const made = ['a', 'b', 'c', 'd', 'e', 'f'].map(result => ({ ...fail, result }))

    expect(looping(agent(history(...made.slice(0, 5))), LIMITS)).toBeNull()
    expect(looping(agent(history(...made)), LIMITS)?.evidence).toBe('`npm test auth.spec` failed 6 times in a row')
  })

  test('a call still running is not counted as a failure', () => {
    expect(looping(agent(history(fail, fail, inFlight())), LIMITS)).toBeNull()
  })

  test('a call still running does not end a streak of failures either', () => {
    const found = looping(agent(history(fail, fail, fail, inFlight())), FAILS_ONLY)

    expect(found?.evidence).toBe('`npm test auth.spec` failed 3 times in a row')
  })

  test('a finished call with no failure on record is one that worked', () => {
    const ran = { ...inFlight(), endedAt: NOW - MINUTE }
    const editRan = { ...inFlight(edit), endedAt: NOW - MINUTE }

    expect(looping(agent(history(ran, ran, ran)), LIMITS)).toBeNull()
    expect(looping(agent(history(ran, ran, editRan, ran, ran)), LIMITS)).toBeNull()
    expect(looping(agent(history(ran, ran, ran, ran)), LIMITS)?.kind).toBe('looping')
  })

  test('an ended agent does not loop', () => {
    const made = history(fail, fail, fail, fail)

    for (const state of ['completed', 'failed', 'killed'] as const) {
      expect(looping(agent({ state, ...made }), LIMITS)).toBeNull()
    }

    expect(looping(agent({ state: 'running', ...made }), LIMITS)?.kind).toBe('looping')
  })

  test('the fail streak wins when both rules fire', () => {
    const oneCall = looping(agent(history(fail, fail, fail, fail)), LIMITS)

    expect(oneCall?.evidence).toBe('`npm test auth.spec` failed 4 times in a row')

    // Two calls now: one repeated 4 times, another failing 3 times in a row.
    const made = history(status, status, status, status, fail, fail, fail)
    const twoCalls = looping(agent(made), LIMITS)

    expect(looping(agent(made), REPEATS_ONLY)?.evidence).toBe('made the same call 4 times: `git status`')
    expect(twoCalls?.evidence).toBe('`npm test auth.spec` failed 3 times in a row')
    expect(twoCalls?.key).toBe(`looping:${ID}:0:${hash(fail.sig)}`)
  })

  test('of two repeated calls the one made more often is reported, then the one made last', () => {
    const more = looping(agent(history(status, pass, pass, status, pass, status, pass, status, pass)), LIMITS)
    const level = looping(agent(history(pass, status, pass, status, pass, status, pass, status)), LIMITS)

    expect(more?.evidence).toBe('made the same call 5 times: `npm test auth.spec`')
    expect(level?.evidence).toBe('made the same call 4 times: `git status`')
  })

  test('of two failing calls the longer streak is reported, then the one that failed last', () => {
    const longer = looping(agent(history(fail, fail, fail, fail, lintFail, lintFail, lintFail)), FAILS_ONLY)
    const level = looping(agent(history(fail, lintFail, fail, lintFail, fail, lintFail)), FAILS_ONLY)

    expect(longer?.evidence).toBe('`npm test auth.spec` failed 4 times in a row')
    expect(level?.evidence).toBe('`npm run lint` failed 3 times in a row')
  })

  test('calls are judged in the order they started, whatever order the lists hold them in', () => {
    // The passing run started first but is listed last, as if it finished last.
    const recent = [
      call({ id: 'call-2', failed: true, startedAt: NOW - 8 * MINUTE }),
      call({ id: 'call-3', failed: true, startedAt: NOW - 7 * MINUTE }),
      call({ id: 'call-4', failed: true, startedAt: NOW - 6 * MINUTE }),
      call({ id: 'call-1', startedAt: NOW - 9 * MINUTE }),
    ]

    expect(looping(agent({ recent }), LIMITS)?.evidence).toBe('`npm test auth.spec` failed 3 times in a row')
  })

  test('calls that started together keep the order the tracker lists them in', () => {
    const together = NOW - 5 * MINUTE
    const recent = [
      call({ id: 'call-1', failed: true, startedAt: together }),
      call({ id: 'call-2', failed: true, startedAt: together }),
      call({ id: 'call-3', startedAt: together }),
      call({ id: 'call-4', failed: true, startedAt: together }),
    ]

    expect(looping(agent({ recent }), FAILS_ONLY)).toBeNull()
  })

  test('loopSameCalls: 2 is respected', () => {
    const twice = agent(history(pass, pass))

    expect(looping(twice, LIMITS)).toBeNull()
    expect(looping(twice, { ...LIMITS, loopSameCalls: 2 })?.evidence).toBe(
      'made the same call 2 times: `npm test auth.spec`',
    )
  })

  test('loopFailStreak: 2 is respected', () => {
    const twice = agent(history(fail, fail))

    expect(looping(twice, LIMITS)).toBeNull()
    expect(looping(twice, { ...LIMITS, loopFailStreak: 2 })?.evidence).toBe(
      '`npm test auth.spec` failed 2 times in a row',
    )
  })

  test('the key is stable for one loop and differs for a different call', () => {
    const first = looping(agent(history(pass, pass, pass, pass)), LIMITS)
    const again = looping(agent(history(pass, pass, pass, pass)), LIMITS)
    const goesOn = looping(agent(history(pass, pass, pass, pass, pass)), LIMITS)
    const nowFailing = looping(agent(history(pass, pass, pass, pass, fail, fail, fail)), LIMITS)
    const otherCall = looping(agent(history(status, status, status, status)), LIMITS)
    const otherAgent = looping(agent({ id: 'b2c3d4e5f6071829', ...history(pass, pass, pass, pass) }), LIMITS)

    expect(first?.key).toBe(`looping:${ID}:0:${hash(pass.sig)}`)
    expect(again?.key).toBe(first?.key)

    // The loop going on, or turning into failures, is still the one problem.
    expect(goesOn?.evidence).toBe('made the same call 5 times: `npm test auth.spec`')
    expect(goesOn?.key).toBe(first?.key)
    expect(nowFailing?.evidence).toBe('`npm test auth.spec` failed 3 times in a row')
    expect(nowFailing?.key).toBe(first?.key)

    expect(otherCall?.key).toBe(`looping:${ID}:0:${hash(status.sig)}`)
    expect(otherCall?.key).not.toBe(first?.key)
    expect(otherAgent?.key).toBe(`looping:b2c3d4e5f6071829:0:${hash(pass.sig)}`)
  })
})

describe('looping: only a call that brings nothing new', () => {
  const look = call({ summary: 'gh api runs/7' })
  const status = call({ summary: 'git status' })
  const lint = call({ summary: 'npm run lint' })
  const editOf = (name: string): Call =>
    call({ tool: 'Edit', summary: `edit src/${name}`, edits: `/repo/src/${name}`, result: `updated ${name}` })
  const giving = (made: Call, ...results: string[]): Call[] => results.map(result => ({ ...made, result }))
  const evidenceOf = (...made: Call[]): string | undefined => looping(agent(history(...made)), LIMITS)?.evidence

  test('looking at something that changes is not a loop, and is one once it stops changing', () => {
    const looks = giving(look, '10%', '25%', '40%', '55%', '70%', '85%', '100%')

    expect(evidenceOf(...looks)).toBeUndefined()
    // The last look gave 100% once already.
    expect(evidenceOf(...looks, ...giving(look, '100%', '100%'))).toBeUndefined()
    expect(evidenceOf(...looks, ...giving(look, '100%', '100%', '100%'))).toBe(
      'made the same call 4 times: `gh api runs/7`',
    )
  })

  test('something that goes back and forth changes each time', () => {
    expect(evidenceOf(...giving(look, 'on', 'off', 'on', 'off', 'on', 'off', 'on', 'off', 'on'))).toBeUndefined()
  })

  test('`git status` between edits is normal work, also when it says the same each time', () => {
    const made = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].flatMap(name => [editOf(name), status])

    expect(evidenceOf(...made)).toBeUndefined()
  })

  test('a check between pieces of other new work is not a loop', () => {
    const reads = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map(name =>
      call({ tool: 'Read', summary: `read src/${name}`, result: name }),
    )

    expect(evidenceOf(...reads.flatMap(read => [read, status]))).toBeUndefined()
  })

  test('reading a file again after it changed is not a loop, reading it unchanged is', () => {
    const read = call({ tool: 'Read', summary: 'read src/a.ts' })

    expect(evidenceOf(...giving(read, 'v1', 'v2', 'v3', 'v4', 'v5'))).toBeUndefined()
    expect(evidenceOf(...giving(read, 'v1', 'v1', 'v2', 'v2', 'v3', 'v3'))).toBeUndefined()
    expect(evidenceOf(...giving(read, 'v1', 'v1', 'v1', 'v1'))).toBe('made the same call 4 times: `read src/a.ts`')
  })

  test('two calls taking turns are a loop when neither says anything new', () => {
    const turns = [status, lint, status, lint, status, lint]

    expect(evidenceOf(...turns)).toBeUndefined()
    expect(evidenceOf(...turns, status, lint)).toBe('made the same call 4 times: `npm run lint`')
  })

  test('two calls taking turns are none while one of them makes progress', () => {
    const made = ['9 errors', '7 errors', '4 errors', '3 errors', '2 errors', 'clean'].flatMap(result => [
      { ...lint, result },
      status,
    ])

    expect(evidenceOf(...made)).toBeUndefined()
  })

  test('two edits that undo each other over and over are a loop', () => {
    const undo = { ...editOf('a.ts'), sig: 'Edit back', summary: 'edit src/a.ts' }
    const made = [editOf('a.ts'), undo, editOf('a.ts'), undo, editOf('a.ts'), undo, editOf('a.ts'), undo]

    expect(evidenceOf(...made)).toBe('made the same call 4 times: `edit src/a.ts`')
  })

  test('the same edit made once more is still a reason to run the tests again', () => {
    const made = [status, status, editOf('a.ts'), status, status, editOf('a.ts'), status, status]

    expect(evidenceOf(...made)).toBeUndefined()
  })

  test('a call that waits is never a loop, whether it works or fails', () => {
    const wait = call({ summary: 'sleep 30 && gh pr checks', effect: 'waits' })

    expect(evidenceOf(wait, wait, wait, wait, wait, wait, wait, wait)).toBeUndefined()
    expect(evidenceOf(...Array.from({ length: 8 }, () => ({ ...wait, failed: true })))).toBeUndefined()
  })

  test('a check made after each wait is no loop either', () => {
    const wait = call({ summary: 'sleep 30', effect: 'waits' })
    const made = Array.from({ length: 6 }, () => [wait, look]).flat()

    expect(evidenceOf(...made)).toBeUndefined()
  })

  test('one that keeps failing after each wait is given twice as many tries', () => {
    const wait = call({ summary: 'sleep 5', effect: 'waits' })
    const refused = call({ summary: 'curl localhost:3000', failed: true })
    const made = Array.from({ length: 6 }, () => [wait, refused]).flat()

    expect(evidenceOf(...made.slice(0, 10))).toBeUndefined()
    expect(evidenceOf(...made)).toBe('`curl localhost:3000` failed 6 times in a row')
  })

  test('a command that did something between the failures counts like an edit', () => {
    const fail = call({ failed: true })
    const patch = (nr: number): Call => call({ summary: `python3 patch-${nr}.py`, effect: 'acts' })

    expect(evidenceOf(fail, patch(1), fail, patch(2), fail)).toBeUndefined()
    expect(evidenceOf(fail, patch(1), fail, patch(2), fail, fail, fail)).toBe(
      '`npm test auth.spec` failed 5 times in a row',
    )
  })

  test('while others edit, looking again makes sense: that takes twice as many calls', () => {
    const seen = { ...status, effect: 'outdated' as const }

    expect(evidenceOf(seen, seen, seen, seen, seen, seen, seen)).toBeUndefined()
    expect(evidenceOf(seen, seen, seen, seen, seen, seen, seen, seen)).toBe('made the same call 8 times: `git status`')
    // Four in a row since the last edit of another agent.
    expect(evidenceOf(status, seen, status, status, status)).toBeUndefined()
    expect(evidenceOf(status, seen, status, status, status, status)).toBe('made the same call 6 times: `git status`')
  })

  test('an edit by another agent does not end a loop, only the agent itself can', () => {
    const fail = call({ failed: true })
    const lastFail: Call = { ...fail, effect: 'outdated' }

    expect(evidenceOf(status, status, status, { ...status, effect: 'outdated' })).toBe(
      'made the same call 4 times: `git status`',
    )
    expect(evidenceOf(fail, fail, lastFail)).toBe('`npm test auth.spec` failed 3 times in a row')
    expect(evidenceOf(fail, fail, lastFail, editOf('a.ts'))).toBeUndefined()
    expect(evidenceOf(status, status, status, status, editOf('a.ts'))).toBeUndefined()
  })

  test('failures while others edit take twice as many too', () => {
    const fail = call({ failed: true, effect: 'outdated' })

    expect(evidenceOf(fail, fail, fail, fail, fail)).toBeUndefined()
    expect(evidenceOf(fail, fail, fail, fail, fail, fail)).toBe('`npm test auth.spec` failed 6 times in a row')
  })

  test('with results nobody could read, only calls made back to back are a loop', () => {
    const blind = unread(status)
    const other = unread(lint)

    expect(evidenceOf(blind, blind, blind, blind)).toBe('made the same call 4 times: `git status`')
    expect(evidenceOf(blind, other, blind, other, blind, other, blind, other, blind, other)).toBeUndefined()
    expect(evidenceOf(blind, blind, other, blind, blind)).toBeUndefined()
  })

  test('with results nobody could read, any edit starts the failures over', () => {
    const blind = unread(call({ failed: true }))
    const made = Array.from({ length: 8 }, () => [blind, editOf('a.ts')]).flat()

    expect(evidenceOf(...made)).toBeUndefined()
    expect(evidenceOf(blind, blind, blind)).toBe('`npm test auth.spec` failed 3 times in a row')
  })

  test('a limit of 0 turns its rule off, and the other one stays', () => {
    const fail = call({ failed: true })
    const failing = agent(history(fail, fail, fail, fail, fail, fail, fail, fail))
    const same = agent(history(status, status, status, status, status, status, status, status))

    expect(looping(failing, { ...LIMITS, loopFailStreak: 0 })?.evidence).toBe(
      'made the same call 8 times: `npm test auth.spec`',
    )
    expect(looping(same, { ...LIMITS, loopSameCalls: 0 })).toBeNull()
    expect(looping(failing, { ...LIMITS, loopFailStreak: 0, loopSameCalls: 0 })).toBeNull()
  })

  test('four failures are the same call 4 times where only that rule is on', () => {
    const fail = call({ failed: true })

    expect(looping(agent(history(fail, fail, fail, fail)), { ...LIMITS, loopFailStreak: 0 })?.evidence).toBe(
      'made the same call 4 times: `npm test auth.spec`',
    )
  })
})

describe('looping, as the session tells of it', () => {
  type Step = [tool: string, input: Record<string, unknown>, answer: CallAnswer | string, hasFailed?: boolean]

  const run = (command: string, answer: CallAnswer | string, hasFailed = false): Step => [
    'Bash',
    { command },
    answer,
    hasFailed,
  ]
  const read = (path: string, text: string): Step => ['Read', { file_path: path }, text]
  const edit = (path: string, to: string): Step => [
    'Edit',
    { file_path: path, old_string: 'before', new_string: to },
    `The file ${path} has been updated.`,
  ]

  /** What the check says of the first agent, after these calls of the two of them. */
  function told(...made: Array<Step | { byAnother: Step }>): string | null {
    const t = createTracker()
    const spawn = { description: '', type: '', prompt: '', cwd: '/repo', isWorkflow: false, isResume: false }

    noteSpawn(t, { ...spawn, agentId: 'one' }, LIMITS, NOW)
    noteSpawn(t, { ...spawn, agentId: 'two' }, LIMITS, NOW)

    made.forEach((step, at) => {
      const agentId = 'byAnother' in step ? 'two' : 'one'
      const [tool, input, answer, hasFailed] = 'byAnother' in step ? step.byAnother : step
      const id = `call-${at}`

      noteCallStart(t, agentId, { id, tool, input }, NOW + at * 10_000)
      noteCallEnd(
        t,
        agentId,
        id,
        hasFailed === true,
        NOW + at * 10_000 + 5000,
        typeof answer === 'string' ? { text: answer } : answer,
      )
    })

    const one = t.agents.get('one')

    return one === undefined ? null : (looping(one, LIMITS)?.evidence ?? null)
  }

  test('a build watched with sleep, in every way that is written', () => {
    for (const command of [
      'sleep 30 && gh run view 7',
      'sleep 60; tail -5 build.log',
      'until curl -sf localhost:3000; do sleep 2; done',
      'cd /repo && sleep 20 && cat status.json',
      'gh run watch 7',
      'gh pr checks 12',
      'kubectl get pods',
      'tail -20 /tmp/build.log',
      'cat /tmp/tasks/b7.output',
    ]) {
      const same = run(command, 'in progress')
      const failing = run(command, 'in progress', true)

      expect([command, told(same, same, same, same, same, same, same)]).toEqual([command, null])
      expect([command, told(failing, failing, failing, failing, failing, failing)]).toEqual([command, null])
    }
  })

  test('test runs that differ only by how long they took are the same', () => {
    const passed = (took: string, at: string): Step => run('npm test', `12 passed\nStart at ${at}\nDuration ${took} (setup 35ms)`)

    expect(
      told(passed('1.24s', '15:20:33'), passed('980ms', '15:21:07'), passed('2.1s', '15:21:40'), passed('11s', '15:22:02')),
    ).toBe('made the same call 4 times: `npm test`')
  })

  test('test runs that fail in the same way three times are a loop, whatever is read in between', () => {
    const failed = (took: string): Step => run('npm test', `1 failed, 11 passed in ${took}`, true)

    expect(told(failed('1.2s'), read('/repo/a.ts', 'a'), failed('1.3s'), read('/repo/b.ts', 'b'), failed('1.4s'))).toBe(
      '`npm test` failed 3 times in a row',
    )
  })

  test('test, edit, test with fewer failures each time is progress', () => {
    const made = [6, 5, 4, 3, 2, 1].flatMap(left => [run('npm test', `${left} failed`, true), edit('/repo/a.ts', `${left}`)])

    expect(told(...made)).toBeNull()
  })

  test('a file another agent keeps changing may be read again and again', () => {
    const made = [1, 2, 3, 4, 5].flatMap(nr => [
      { byAnother: edit('/repo/notes.md', `v${nr}`) },
      read('/repo/notes.md', `version ${nr}`),
    ])

    expect(told(...made)).toBeNull()
  })

  test('tests that fail until another agent is done are given time', () => {
    const failed = run('npm test', '1 failed', true)
    const made = [1, 2, 3, 4].flatMap(nr => [failed, { byAnother: edit(`/repo/${nr}.ts`, 'x') }])

    expect(told(...made)).toBeNull()
    expect(told(failed, failed, failed)).toBe('`npm test` failed 3 times in a row')
  })

  test('files changed by a command count as work between two failures', () => {
    const failed = run('npm test', '1 failed', true)

    expect(told(failed, run("sed -i '' s/a/b/ a.ts", ''), failed, run('npm install left-pad', 'added 1'), failed)).toBeNull()
    // One that only looks does not.
    expect(told(failed, run('ls', { text: 'a.ts', isReadOnly: true }), failed, failed)).toBe(
      '`npm test` failed 3 times in a row',
    )
  })

  test('a long wait for a server that a command starts itself is no wait: the same failure is a loop', () => {
    const tried = run('npm start & sleep 3; curl localhost:3000', 'connection refused', true)

    expect(told(tried, tried, tried)).toMatch(/failed 3 times in a row$/)
  })

  test('clicks and key presses answer the same each time and are no loop', () => {
    const press: Step = ['mcp__claude-in-chrome__computer', { action: 'key', text: 'Tab' }, 'Pressed key: Tab']

    expect(told(press, press, press, press, press, press)).toBeNull()
  })

  test('the same search with the same matches, over and over, is a loop', () => {
    const search: Step = ['Grep', { pattern: 'TODO', path: 'src' }, 'src/a.ts:4: TODO']

    expect(told(search, search, search, search)).toBe('made the same call 4 times: `Grep TODO`')
  })
})

describe('clashing', () => {
  const file = '/repo/src/auth.ts'
  const editFile = { tool: 'Edit', summary: 'edit src/auth.ts', edits: file }

  const authFix = agent({ id: 'aaa111', name: 'auth-fix', cwd: '/repo', edited: { [file]: NOW - 2 * MINUTE } })
  const apiDocs = agent({ id: 'bbb222', name: 'api-docs', cwd: '/repo', edited: { [file]: NOW - MINUTE } })
  const cleanup = agent({ id: 'ccc333', name: 'cleanup', cwd: '/repo', edited: { [file]: NOW } })

  test('two running agents that edited the same file give one problem naming both', () => {
    expect(clashing([authFix, apiDocs])).toEqual([
      {
        key: `clashing:${hash(file)}`,
        kind: 'clashing',
        agentIds: ['aaa111', 'bbb222'],
        evidence: 'both edited src/auth.ts',
      },
    ])
  })

  test('the same file in two worktrees does not clash', () => {
    const one = '/repo/.claude/worktrees/auth-fix'
    const two = '/repo/.claude/worktrees/api-docs'
    const inOne = agent({ id: 'aaa111', cwd: one, edited: { [resolvePath('src/auth.ts', one)]: NOW } })
    const inTwo = agent({ id: 'bbb222', cwd: two, edited: { [resolvePath('src/auth.ts', two)]: NOW } })
    const alsoInOne = agent({ id: 'bbb222', cwd: one, edited: { [resolvePath('src/auth.ts', one)]: NOW } })

    expect(clashing([inOne, inTwo])).toEqual([])

    // The checkout is all that differs: side by side in one worktree they do clash.
    expect(clashing([inOne, alsoInOne])).toHaveLength(1)
  })

  test('an edit in flight in another worktree does not clash either', () => {
    const elsewhere = '/repo/.claude/worktrees/api-docs'
    const editing = agent({
      id: 'bbb222',
      cwd: elsewhere,
      running: [inFlight({ ...editFile, edits: resolvePath('src/auth.ts', elsewhere) })],
    })

    expect(clashing([authFix, editing])).toEqual([])
  })

  test('an agent that has ended does not clash', () => {
    for (const state of ['completed', 'failed', 'killed'] as const) {
      expect(clashing([authFix, { ...apiDocs, state }])).toEqual([])
    }
  })

  test('an agent that waits on its helpers still holds what it edited; one at rest has handed it over', () => {
    for (const state of ['waiting', 'pending'] as const) {
      expect(clashing([authFix, { ...apiDocs, state }])).toHaveLength(1)
    }

    expect(clashing([authFix, { ...apiDocs, state: 'idle' }])).toEqual([])
  })

  describe('an agent and a helper it started', () => {
    const START = NOW - 10 * MINUTE
    const parent = (editedAt: number, over: Partial<Agent> = {}) =>
      agent({ id: 'ppp111', cwd: '/repo', edited: { [file]: editedAt }, ...over })
    const helper = (over: Partial<Agent> = {}) =>
      agent({ id: 'hhh222', cwd: '/repo', parentId: 'ppp111', startedAt: START, edited: { [file]: NOW }, ...over })

    test('a file edited before the helper started was handed over', () => {
      expect(clashing([parent(START - MINUTE), helper()])).toEqual([])
      expect(clashing([helper(), parent(START)])).toEqual([])
    })

    test('editing it again while the helper works is a clash', () => {
      expect(clashing([parent(START + MINUTE), helper()])).toHaveLength(1)
      expect(clashing([parent(START - MINUTE, { running: [inFlight(editFile)] }), helper()])).toHaveLength(1)
    })

    test('a helper of the helper counts as well, even once the one between them has ended', () => {
      const between = agent({ id: 'mmm333', parentId: 'ppp111', startedAt: START - MINUTE, state: 'completed' })
      const below = helper({ parentId: 'mmm333' })

      expect(clashing([parent(START - 2 * MINUTE), between, below])).toEqual([])
    })

    test('two helpers on the same file clash, and the one that started them is left out', () => {
      const other = helper({ id: 'iii444' })

      expect(clashing([parent(START - MINUTE), helper(), other]).map(one => one.agentIds)).toEqual([['hhh222', 'iii444']])
    })

    test('an agent nobody here started is no helper: an earlier edit still clashes', () => {
      expect(clashing([parent(START - MINUTE), helper({ parentId: undefined })])).toHaveLength(1)
      expect(clashing([parent(START - MINUTE), helper({ parentId: 'zzz999' })])).toHaveLength(1)
    })

    test('two agents that name each other as parent do not hang the check', () => {
      const one = agent({ id: 'xxx111', parentId: 'yyy222', edited: { [file]: NOW } })
      const two = agent({ id: 'yyy222', parentId: 'xxx111', edited: { [file]: NOW } })

      expect(clashing([one, two])).toHaveLength(1)
    })

    test('the same holds for what the tracker heard', () => {
      const t = createTracker()
      const spawn = { description: 'Fix checkout', type: 'general-purpose', prompt: '', cwd: '/repo', isWorkflow: false, isResume: false }
      const edit = (who: string, id: string, at: number) => {
        noteCallStart(t, who, { id, tool: 'Edit', input: { file_path: file, old_string: id, new_string: 'x' } }, at)
        noteCallEnd(t, who, id, false, at + 1000)
      }

      noteSpawn(t, { ...spawn, agentId: 'ppp111' }, LIMITS, START - 5 * MINUTE)
      edit('ppp111', 'e1', START - 4 * MINUTE)
      noteSpawn(t, { ...spawn, agentId: 'hhh222', parentId: 'ppp111' }, LIMITS, START)
      edit('hhh222', 'e2', START + MINUTE)
      expect(clashing([...t.agents.values()])).toEqual([])

      edit('ppp111', 'e3', START + 2 * MINUTE)
      expect(clashing([...t.agents.values()])).toHaveLength(1)
    })
  })

  test('two agents that only read the file do not clash', () => {
    const read = { tool: 'Read', summary: 'read src/auth.ts' }
    const reader = agent({ id: 'aaa111', cwd: '/repo', recent: [call(read)] })
    const reading = agent({ id: 'bbb222', cwd: '/repo', recent: [call(read)], running: [inFlight(read)] })

    expect(clashing([reader, reading])).toEqual([])
    expect(clashing([authFix, reading])).toEqual([])
  })

  test('an edit that failed holds nothing', () => {
    const tried = agent({ id: 'bbb222', cwd: '/repo', recent: [call({ ...editFile, failed: true })] })

    expect(clashing([authFix, tried])).toEqual([])
  })

  test('a running edit on a file another agent already edited is a clash', () => {
    const editing = agent({ id: 'bbb222', cwd: '/repo', running: [inFlight(editFile)] })

    expect(clashing([authFix, editing])).toEqual([
      {
        key: `clashing:${hash(file)}`,
        kind: 'clashing',
        agentIds: ['aaa111', 'bbb222'],
        evidence: 'both edited src/auth.ts',
      },
    ])
  })

  test('one agent editing a file again does not clash with itself', () => {
    const again = agent({ ...authFix, running: [inFlight(editFile)] })

    expect(clashing([again])).toEqual([])
    expect(clashing([again, apiDocs])[0]?.agentIds).toEqual(['aaa111', 'bbb222'])
  })

  test('three agents on one file give one problem with three sorted ids', () => {
    expect(clashing([cleanup, authFix, apiDocs])).toEqual([
      {
        key: `clashing:${hash(file)}`,
        kind: 'clashing',
        agentIds: ['aaa111', 'bbb222', 'ccc333'],
        evidence: '3 agents edited src/auth.ts',
      },
    ])
  })

  test('two clashing files give two problems, ordered by path', () => {
    const other = '/repo/src/api.ts'
    const first = agent({ id: 'aaa111', cwd: '/repo', edited: { [file]: NOW, [other]: NOW } })
    const second = agent({ id: 'bbb222', cwd: '/repo', edited: { [file]: NOW, [other]: NOW } })

    expect(clashing([first, second]).map(problem => problem.evidence)).toEqual([
      'both edited src/api.ts',
      'both edited src/auth.ts',
    ])
    expect(clashing([first, second]).map(problem => problem.key)).toEqual([
      `clashing:${hash(other)}`,
      `clashing:${hash(file)}`,
    ])
  })

  test('only the shared file is reported, and only for the agents that share it', () => {
    const own = '/repo/src/session.ts'
    const busy = agent({ ...authFix, edited: { [file]: NOW, [own]: NOW } })
    const apart = agent({ id: 'ccc333', cwd: '/repo', edited: { '/repo/docs/api.md': NOW } })

    expect(clashing([busy, apiDocs, apart]).map(problem => problem.agentIds)).toEqual([['aaa111', 'bbb222']])
  })

  test('the problem is the same whatever order the agents come in', () => {
    expect(clashing([apiDocs, authFix])).toEqual(clashing([authFix, apiDocs]))
    expect(clashing([apiDocs, authFix])[0]?.key).toBe(`clashing:${hash(file)}`)
  })

  test('the file is shown from the folder of the first agent by id, else by its last parts', () => {
    const inPackage = '/repo/packages/web/src/app.ts'
    const web = agent({ id: 'aaa111', cwd: '/repo/packages/web', edited: { [inPackage]: NOW } })
    const root = agent({ id: 'bbb222', cwd: '/repo', edited: { [inPackage]: NOW } })

    expect(clashing([root, web])[0]?.evidence).toBe('both edited src/app.ts')

    const outside = '/etc/shared/config/settings.json'
    const one = agent({ id: 'aaa111', cwd: '/repo', edited: { [outside]: NOW } })
    const two = agent({ id: 'bbb222', cwd: '/repo', edited: { [outside]: NOW } })

    expect(clashing([one, two])[0]?.evidence).toBe('both edited .../shared/config/settings.json')
  })
})

describe('ended', () => {
  test('a failed agent gives the first line of its answer', () => {
    const failed = agent({
      state: 'failed',
      endReason: 'answer',
      endedAt: NOW,
      answer: '\n## Could not reach the registry\n\nTried three mirrors.',
    })

    expect(ended(failed)).toEqual({
      key: `failed:${ID}:${NOW}`,
      kind: 'failed',
      agentIds: [ID],
      evidence: 'Could not reach the registry',
    })
  })

  test('a long first line is cut to 100 characters', () => {
    const failed = agent({ state: 'failed', answer: 'x'.repeat(300) })

    expect(Array.from(ended(failed)?.evidence ?? '')).toHaveLength(100)
  })

  test('a failed agent with no answer says what ended it', () => {
    expect(ended(agent({ state: 'failed', endReason: 'error' }))?.evidence).toBe('on an API error')
    expect(ended(agent({ state: 'failed', endReason: 'refusal' }))?.evidence).toBe('the model refused')
    expect(ended(agent({ state: 'failed', endReason: 'aborted' }))?.evidence).toBe('with no message')
    expect(ended(agent({ state: 'failed' }))?.evidence).toBe('with no message')

    // An answer that says nothing is no answer.
    expect(ended(agent({ state: 'failed', endReason: 'error', answer: ' \n\n' }))?.evidence).toBe('on an API error')
  })

  test('one that somebody stopped is no problem: that was meant', () => {
    expect(ended(agent({ state: 'killed', startedAt: NOW - 12 * MINUTE, endedAt: NOW }))).toBeNull()
    expect(ended(agent({ state: 'killed', endReason: 'aborted', endedAt: NOW }))).toBeNull()
    expect(ended(agent({ state: 'killed' }))).toBeNull()
  })

  test('an agent that was given up on says how long nothing was heard of it', () => {
    const silent = agent({
      state: 'killed',
      startedAt: NOW - 20 * MINUTE,
      endedAt: NOW - 15 * MINUTE,
      endSeenAt: NOW,
    })

    expect(ended(silent)).toMatchObject({
      kind: 'stopped',
      agentIds: [ID],
      evidence: 'after 5m (not heard from for 15m, so taken as stopped)',
    })
    // It was announced as stalled already, and it is the same silence.
    expect(ended(silent)?.key).toBe(stalled(agent({ lastActivityAt: NOW - 15 * MINUTE }), LIMITS, NOW)?.key)
  })

  test('an agent that is woken and fails again is a second problem', () => {
    const first = ended(agent({ state: 'failed', endedAt: NOW }))
    const second = ended(agent({ state: 'failed', endedAt: NOW + 10 * MINUTE }))

    expect(second?.key).not.toBe(first?.key)
  })

  test('completed and running agents are no problem, nor are waiting or pending ones', () => {
    for (const state of ['completed', 'running', 'waiting', 'pending'] as const) {
      expect(ended(agent({ state, endReason: 'error', answer: 'It broke.' }))).toBeNull()
    }
  })

  test('an agent at rest has failed when its turn broke off on an error, and is fine otherwise', () => {
    const broken = agent({ state: 'idle', endReason: 'error', turnEndedAt: NOW - MINUTE })

    expect(ended(broken)).toEqual({
      key: `failed:${ID}:${NOW - MINUTE}`,
      kind: 'failed',
      agentIds: [ID],
      evidence: 'on an API error',
    })
    // Dismissed later, it is the same failure.
    expect(ended({ ...broken, state: 'failed', endedAt: NOW - MINUTE })?.key).toBe(ended(broken)?.key)
    expect(ended(agent({ state: 'idle', endReason: 'answer', turnEndedAt: NOW - MINUTE }))).toBeNull()
  })
})

describe('findProblems', () => {
  const file = '/repo/src/auth.ts'
  const fail = call({ failed: true })

  // Not in the order the problems are listed in, on purpose.
  const swarm = [
    agent({ id: 'id-loop', name: 'auth-fix', ...history(fail, fail, fail) }),
    agent({ id: 'id-quiet', name: 'api-docs', lastActivityAt: NOW - 7 * MINUTE }),
    agent({
      id: 'id-gone',
      name: 'old-scan',
      state: 'killed',
      startedAt: NOW - 40 * MINUTE,
      endedAt: NOW - 28 * MINUTE,
      endSeenAt: NOW - 13 * MINUTE,
    }),
    agent({ id: 'id-called-off', name: 'spare', state: 'killed', endReason: 'aborted', endedAt: NOW - 8 * MINUTE }),
    agent({ id: 'id-failed', name: 'dep-scan', state: 'failed', endReason: 'error', endedAt: NOW - MINUTE }),
    agent({ id: 'id-edit-2', name: 'ui-pass', cwd: '/repo', edited: { [file]: NOW } }),
    agent({ id: 'id-edit-1', name: 'css-pass', cwd: '/repo', edited: { [file]: NOW } }),
    agent({ id: 'id-fine', name: 'reader', ...history(call({ tool: 'Read', summary: 'read src/auth.ts' })) }),
    agent({ id: 'id-done', name: 'changelog', state: 'completed', endReason: 'answer', answer: 'All written.' }),
  ]

  test('a mixed swarm gives each problem once: what goes wrong now, then what is already over', () => {
    expect(findProblems(swarm, LIMITS, NOW)).toEqual([
      {
        key: `clashing:${hash(file)}`,
        kind: 'clashing',
        agentIds: ['id-edit-1', 'id-edit-2'],
        evidence: 'both edited src/auth.ts',
      },
      {
        key: `looping:id-loop:0:${hash(fail.sig)}`,
        kind: 'looping',
        agentIds: ['id-loop'],
        evidence: '`npm test auth.spec` failed 3 times in a row',
      },
      {
        key: `stalled:id-quiet:${NOW - 7 * MINUTE}`,
        kind: 'stalled',
        agentIds: ['id-quiet'],
        evidence: 'quiet for 7m with no tool running',
      },
      {
        key: `failed:id-failed:${NOW - MINUTE}`,
        kind: 'failed',
        agentIds: ['id-failed'],
        evidence: 'on an API error',
      },
      {
        key: `stalled:id-gone:${NOW - 28 * MINUTE}`,
        kind: 'stopped',
        agentIds: ['id-gone'],
        evidence: 'after 12m (not heard from for 15m, so taken as stopped)',
      },
    ])
  })

  test('every key is unique, and the same swarm gives the same keys again', () => {
    const keys = findProblems(swarm, LIMITS, NOW).map(problem => problem.key)

    expect(keys).toHaveLength(5)
    expect(Array.from(new Set(keys))).toHaveLength(5)
    expect(findProblems(swarm, LIMITS, NOW).map(problem => problem.key)).toEqual(keys)
  })

  test('a problem keeps its key while its evidence moves on', () => {
    const later = findProblems(swarm, LIMITS, NOW + 3 * MINUTE)

    expect(later.map(problem => problem.key)).toEqual(findProblems(swarm, LIMITS, NOW).map(problem => problem.key))
    expect(later[2]?.evidence).toBe('quiet for 10m with no tool running')
  })

  test('no evidence holds the id or the name of an agent', () => {
    const evidence = findProblems(swarm, LIMITS, NOW).map(problem => problem.evidence)

    expect(evidence).toHaveLength(5)

    for (const told of evidence) {
      for (const one of swarm) {
        expect(told).not.toContain(one.id)
        expect(told).not.toContain(one.name ?? one.id)
      }
    }
  })

  test('within a kind the problems keep the order the agents came in', () => {
    const agents = [
      agent({ id: 'zzz', lastActivityAt: NOW - 9 * MINUTE }),
      agent({ id: 'mmm', state: 'failed' }),
      agent({ id: 'aaa', lastActivityAt: NOW - 6 * MINUTE }),
      agent({ id: 'bbb', state: 'failed' }),
    ]

    expect(findProblems(agents, LIMITS, NOW).map(problem => [problem.kind, ...problem.agentIds])).toEqual([
      ['stalled', 'zzz'],
      ['stalled', 'aaa'],
      ['failed', 'mmm'],
      ['failed', 'bbb'],
    ])
  })

  test('one agent can have two problems: it looped, then went quiet', () => {
    const pass = call()
    const stuck = agent({ ...history(pass, pass, pass, pass), lastActivityAt: NOW - 7 * MINUTE })

    expect(findProblems([stuck], LIMITS, NOW).map(problem => problem.kind)).toEqual(['looping', 'stalled'])
  })

  test('the limits it is given are the ones it checks against', () => {
    const pass = call()
    const agents = [
      agent({ id: 'id-quiet', lastActivityAt: NOW - 2 * MINUTE }),
      agent({ id: 'id-twice', ...history(pass, pass) }),
    ]
    const strict: Limits = { ...LIMITS, stallMinutes: 2, loopSameCalls: 2 }

    expect(findProblems(agents, LIMITS, NOW)).toEqual([])
    expect(findProblems(agents, strict, NOW).map(problem => problem.kind)).toEqual(['looping', 'stalled'])
  })

  test('a healthy swarm has no problems', () => {
    const one = '/repo/.claude/worktrees/one'
    const two = '/repo/.claude/worktrees/two'
    const pass = call()
    const fix = call({ tool: 'Edit', summary: 'edit src/auth.ts', edits: file })
    const secondFix = call({ tool: 'Edit', summary: 'edit src/session.ts', edits: '/repo/src/session.ts' })
    const longRun = inFlight({ summary: 'npm test', startedAt: NOW - 12 * MINUTE })
    const ask = { id: 'call-9', what: 'wants to run git push', since: NOW - 6 * MINUTE }

    const healthy = [
      // Six runs of one test, two of them failing, with the fixes in between.
      agent({ id: 'id-1', ...history(fail, fix, fail, secondFix, pass, pass, fix, pass, pass) }),
      agent({ id: 'id-2', lastActivityAt: NOW - 12 * MINUTE, running: [longRun] }),
      agent({ id: 'id-3', state: 'waiting', lastActivityAt: NOW - 6 * MINUTE, asks: [ask] }),
      agent({ id: 'id-4', state: 'idle', lastActivityAt: NOW - 40 * MINUTE }),
      agent({ id: 'id-5', state: 'completed', endedAt: NOW - MINUTE, answer: 'Done.', edited: { [file]: NOW } }),
      agent({ id: 'id-6', cwd: one, edited: { [resolvePath('src/auth.ts', one)]: NOW } }),
      agent({ id: 'id-7', cwd: two, edited: { [resolvePath('src/auth.ts', two)]: NOW } }),
    ]

    expect(findProblems(healthy, LIMITS, NOW)).toEqual([])
    expect(findProblems([], LIMITS, NOW)).toEqual([])
  })

  test('it reads the records without changing them', () => {
    // Listed out of order on purpose: sorting a record in place would move these.
    const late = call({ id: 'call-2', startedAt: NOW - MINUTE })
    const early = call({ id: 'call-1', startedAt: NOW - 2 * MINUTE })
    const agents = [
      agent({ id: 'bbb222', cwd: '/repo', recent: [late, early], edited: { [file]: NOW } }),
      agent({ id: 'aaa111', cwd: '/repo', edited: { [file]: NOW } }),
    ]
    const before = JSON.stringify(agents)

    expect(findProblems(agents, LIMITS, NOW)).toHaveLength(1)
    expect(JSON.stringify(agents)).toBe(before)
  })
})

describe('no verdict without something seen', () => {
  test('an agent the mod met mid-run is not stalled until it is seen doing something', () => {
    // Met ten minutes ago (a reload, say); the last thing known of it is older than that.
    // It may be deep in a test run that started before the mod was looking.
    const unseen = agent({ metAt: NOW - 10 * MINUTE, lastActivityAt: NOW - 25 * MINUTE })

    expect(stalled(unseen, LIMITS, NOW)).toBeNull()

    // Seen at work after it was met, and quiet since: now there is ground for a verdict.
    const seen = agent({ metAt: NOW - 10 * MINUTE, lastActivityAt: NOW - 6 * MINUTE })

    expect(stalled(seen, LIMITS, NOW)?.kind).toBe('stalled')
  })

  test('an agent that has shown nothing at all since it started is not judged either', () => {
    const fresh = agent({ startedAt: NOW - 20 * MINUTE, metAt: NOW - 20 * MINUTE, lastActivityAt: NOW - 20 * MINUTE })

    expect(stalled(fresh, LIMITS, NOW)).toBeNull()
  })
})

describe('one clash, one problem', () => {
  test('the key of a clash stays the same as agents join and leave it', () => {
    const file = '/repo/CHANGELOG.md'
    const editor = (id: string) => agent({ id, edited: { [file]: NOW - MINUTE } })
    const two = clashing([editor('aaa111'), editor('bbb222')])
    const three = clashing([editor('aaa111'), editor('bbb222'), editor('ccc333')])

    expect(two).toHaveLength(1)
    expect(three).toHaveLength(1)
    expect(three[0]?.key).toBe(two[0]?.key)
    expect(three[0]?.agentIds).toEqual(['aaa111', 'bbb222', 'ccc333'])
  })
})

describe('a limit of 0 turns a check off', () => {
  test('stallMinutes: 0 never reports a stall', () => {
    const quiet = agent({ lastActivityAt: NOW - 60 * MINUTE })

    expect(stalled(quiet, { ...LIMITS, stallMinutes: 0 }, NOW)).toBeNull()
    expect(stalled(quiet, LIMITS, NOW)).not.toBeNull()
  })

  test('loopFailStreak: 0 leaves the same-call rule alone', () => {
    const failing = call({ failed: true })
    const looper = agent(history(failing, failing, failing))

    expect(looping(looper, LIMITS)?.evidence).toMatch(/failed 3 times in a row/)
    expect(looping(looper, { ...LIMITS, loopFailStreak: 0 })).toBeNull()
    expect(looping(agent(history(failing, failing, failing, failing)), { ...LIMITS, loopFailStreak: 0 })?.evidence).toMatch(
      /made the same call 4 times/,
    )
  })

  test('both loop limits at 0 never report a loop', () => {
    const failing = call({ failed: true })
    const looper = agent(history(failing, failing, failing, failing, failing, failing))

    expect(looping(looper, { ...LIMITS, loopFailStreak: 0, loopSameCalls: 0 })).toBeNull()
  })
})
