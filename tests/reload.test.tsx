// A reload of the mod in the middle of a session: the module starts over, and
// only what it stored and what the engine lists is left. Each `describe` is
// one story in two loads: the first test sets it up and keeps the store, and
// every "after" test loads the mod again over a copy of it.

import { describe, expect, test } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'

import {
  MATE,
  MINUTE,
  SECOND,
  T0,
  answer,
  ask,
  bash,
  change,
  changedIn,
  copyStore,
  drawn,
  idOf,
  spawn,
  start,
  world,
} from './kit'
import type { Store, World } from './kit'

let kept: Store = new Map()
let agents: AgentInfo[] = []
let at = T0

/** Ends the first load here: what it stored, what the engine lists, and the time. */
function keep(w: World): void {
  kept = copyStore(w.store)
  agents = w.agents
  at = w.now()
}

/** What the second load finds, a second later. */
function again() {
  return { store: copyStore(kept), now: at + SECOND, agents }
}

describe('agents that had ended', () => {
  test('before: one is done, one failed, one works', async ($, on) => {
    const w = world(on)

    await start($)

    for (const name of ['dep-scan', 'bundle-audit', 'api-docs']) {
      await spawn($, w, name)
    }

    await answer($, 'dep-scan', 'Only lodash is outdated.')
    change(w, 'dep-scan', { status: 'completed' })
    await answer($, 'bundle-audit', 'Cannot find module x', 'error')
    change(w, 'bundle-audit', { status: 'failed' })
    await w.clock.advance(5 * SECOND)
    keep(w)

    expect(w.notified).toHaveLength(1)
  })

  test('after: they are still counted and listed, though the engine lists them no more', async ($, on) => {
    const w = world(on, { ...again(), agents: agents.filter(agent => agent.name === 'api-docs') })

    await start($)
    await w.clock.advance(MINUTE)

    const pane = await drawn($)

    expect(pane).toMatch(/3 agents:?\s1 done, 1 working, 1 failed/)
    expect(pane).toMatch(/dep-scan:?\sOnly lodash is outdated\./)
    // And the failure is not announced a second time.
    expect(w.notified).toEqual([])
  })
})

describe('results the model was never told of', () => {
  test('before: three finish while the pane is closed', async ($, on) => {
    const w = world(on)

    await start($)

    for (const name of ['a', 'b', 'c', 'busy']) {
      await spawn($, w, name)
    }

    await w.clock.advance(5 * SECOND)
    w.pane = 'closed'

    for (const name of ['a', 'b', 'c']) {
      await answer($, name, `Result of ${name}.`)
      change(w, name, { status: 'completed' })
    }

    await w.clock.advance(MINUTE)
    keep(w)

    expect(w.prompts).toEqual([])
  })

  test('after: it is told of all of them', async ($, on) => {
    const w = world(on, { ...again(), pane: 'drawn' })

    await start($)
    await w.clock.advance(MINUTE)
    await answer($, 'busy', 'Busy is done.')
    change(w, 'busy', { status: 'completed' })
    await w.clock.advance(5 * MINUTE)

    expect([...new Set(w.prompts.flatMap(one => changedIn(one.prompt)))].sort()).toEqual(['a', 'b', 'busy', 'c'])
  })
})

describe('results the model was told of', () => {
  test('before: it wrote a finding about the one that finished', async ($, on) => {
    const w = world(on, { pane: 'drawn' })

    w.reply = JSON.stringify({ findings: [{ agents: ['a'], text: 'lodash alone is behind', open: false, fixes: false }], summary: 'Fine.' })
    await start($)

    for (const name of ['a', 'b', 'c']) {
      await spawn($, w, name)
    }

    await w.clock.advance(5 * SECOND)
    await answer($, 'a', 'Only lodash is outdated.')
    change(w, 'a', { status: 'completed' })
    await w.clock.advance(6 * SECOND)
    keep(w)

    expect(w.prompts).toHaveLength(1)
  })

  test('after: the finding stands, and the next call waits out the minute and does not repeat it', async ($, on) => {
    const w = world(on, { ...again(), pane: 'drawn' })

    await start($)
    await answer($, 'b', 'B done.')
    change(w, 'b', { status: 'completed' })
    await w.clock.advance(20 * SECOND)

    expect(w.prompts).toEqual([])
    expect(await drawn($)).toMatch(/a:?\slodash alone is behind/)

    await w.clock.advance(MINUTE)

    expect(w.prompts).toHaveLength(1)
    expect(changedIn(w.prompts[0]?.prompt ?? '')).not.toContain('a')
    expect(await drawn($)).toMatch(/a:?\slodash alone is behind/)
  })
})

describe('a swarm that is over, its final brief made', () => {
  test('before: both are done and the brief is written', async ($, on) => {
    const w = world(on, { pane: 'drawn' })

    await start($)
    await spawn($, w, 'a')
    await spawn($, w, 'b')

    for (const name of ['a', 'b']) {
      await answer($, name, `Result of ${name}.`)
      change(w, name, { status: 'completed' })
    }

    await w.clock.advance(3 * MINUTE)
    keep(w)

    expect(w.prompts).toHaveLength(1)
  })

  test('after: it is not made again', async ($, on) => {
    const w = world(on, { ...again(), pane: 'drawn' })

    await start($)
    await w.clock.advance(5 * MINUTE)

    expect(w.prompts).toEqual([])
    expect(await drawn($)).toMatch(/2 agents.* \u00b7 2 done/)
  })
})

describe('an agent that waits on a permission', () => {
  test('before: it asks', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'deployer')
    await w.clock.advance(5 * SECOND)
    await ask($, w, 'deployer', 'git push origin main', 'call-7')
    await w.clock.advance(20 * SECOND)
    keep(w)

    expect(w.notified).toHaveLength(1)
  })

  test('after: it still needs the person, is not announced again, and is over with its next request', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/1 agent:?\s0 done, 1 needs you/)
    expect(await drawn($)).toMatch(/deployer:?\swants to run git push origin main/)
    expect(w.notified).toEqual([])

    // Allowed while nothing was watching that call.
    change(w, 'deployer', { lastRequest: { at: w.now(), model: 'test-model' } })
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/1 agent:?\s0 done, 1 working/)
  })
})

describe("a workflow's agent, which no list ever shows", () => {
  test('before: it asks for a permission', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'wf-push', { isWorkflow: true })
    await w.clock.advance(5 * SECOND)
    await ask($, w, 'wf-push', 'git push', 'call-1')
    await w.clock.advance(20 * SECOND)
    keep(w)

    expect(w.notified).toHaveLength(1)
  })

  test('after: while nobody answers it still needs the person, and is not taken as stopped', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(20 * MINUTE)

    expect(await drawn($)).toMatch(/1 needs you/)
    expect(w.notified).toEqual([])
  })

  test('after: once it makes another call, the ask it was waiting on is over', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(5 * SECOND)
    await bash($, 'wf-push', 'echo next')
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/1 agent:?\s0 done, 1 working/)

    // It is followed as before: its end is heard.
    await answer($, 'wf-push', '')
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/1 agent.* \u00b7 1 done/)
  })
})

describe("workflow agents that end just before the reload", () => {
  test('before: two end, and no look comes in between', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'busy')
    await spawn($, w, 'wf-1', { isWorkflow: true })
    await spawn($, w, 'wf-2', { isWorkflow: true })
    await w.clock.advance(7 * SECOND)
    await answer($, 'wf-1', '')
    await answer($, 'wf-2', '')
    await w.clock.advance(2 * SECOND)
    keep(w)
  })

  test('after: they are done, and nobody is said to have stopped early', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/3 agents:?\s2 done, 1 working/)

    for (let i = 0; i < 18; i += 1) {
      await bash($, 'busy', `ls ${i}`)
      await w.clock.advance(MINUTE)
    }

    expect(w.notified).toEqual([])
  })
})

describe('a workflow run that ends just after the next one began', () => {
  test('before: the next run has the pane to itself', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'draft-1', { isWorkflow: true, run: 'wf_1' })
    await spawn($, w, 'draft-2', { isWorkflow: true, run: 'wf_1' })
    await answer($, 'draft-1', 'Drafted.')
    await w.clock.advance(5 * MINUTE)
    await spawn($, w, 'check-1', { isWorkflow: true, run: 'wf_2' })
    await spawn($, w, 'check-2', { isWorkflow: true, run: 'wf_2' })
    await w.clock.advance(SECOND)
    await answer($, 'draft-2', 'Drafted too.')
    await w.clock.advance(5 * SECOND)
    keep(w)

    expect(await drawn($)).toMatch(/^2 agents:?\s0 done, 2 working$/m)
    expect(await drawn($)).not.toMatch(/draft/)
  })

  test('after: it still has, and one more agent of that run joins it', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(10 * SECOND)
    expect(await drawn($)).toMatch(/^2 agents:?\s0 done, 2 working$/m)

    await answer($, 'check-1', 'Checked.')
    await answer($, 'check-2', 'Checked.')
    await w.clock.advance(5 * MINUTE)
    await spawn($, w, 'check-3', { isWorkflow: true, run: 'wf_2' })
    await w.clock.advance(5 * SECOND)
    expect(await drawn($)).toMatch(/^3 agents:?\s2 done, 1 working$/m)
  })
})

describe('a teammate of an earlier swarm, at rest', () => {
  test('before: two new agents make the next swarm', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'mate-a', MATE)
    await w.clock.advance(5 * SECOND)
    await answer($, 'mate-a', 'Ported.')
    change(w, 'mate-a', { status: 'idle' })
    await w.clock.advance(40 * MINUTE)
    await spawn($, w, 'x')
    await spawn($, w, 'y')
    await w.clock.advance(10 * SECOND)
    keep(w)

    expect(await drawn($)).toMatch(/^2 agents:?\s0 done, 2 working$/m)
  })

  test('after: the counts are the same', async ($, on) => {
    const w = world(on, again())

    await start($)
    await w.clock.advance(10 * SECOND)

    expect(await drawn($)).toMatch(/^2 agents:?\s0 done, 2 working$/m)
  })
})

describe('what an earlier version of the mod stored', () => {
  /** Its memo and its past, under the tags it stored them with. */
  function oldStore(): Store {
    const agent = (name: string, state: string, said: string, endReason: string) => ({
      id: idOf(name),
      name,
      description: `task of ${name}`,
      type: 'general-purpose',
      state,
      startedAt: T0,
      endedAt: T0 + 10 * SECOND,
      swarm: 1,
      isWorkflow: false,
      answer: said,
      endReason,
    })
    const memo = {
      since: T0,
      lookedAt: T0,
      notified: ['failed:id-b'],
      tokens: { calls: 1, input: 900, output: 120 },
      written: { at: T0 + 10 * SECOND, read: 'Off track: b failed.', findings: [] },
      writtenFor: '{"ended":["id-a:completed","id-b:failed"],"asks":[],"problems":["failed:id-b"]}',
      writeError: null,
    }
    const past = {
      swarm: 1,
      swarmEndedAt: T0 + 10 * SECOND,
      paneOpenedFor: 0,
      agents: [agent('a', 'completed', 'Race in auth.ts.', 'answer'), agent('b', 'failed', 'No module x', 'error')],
    }

    return new Map([
      ['memo', { value: { shape: 'memo-1', value: memo }, version: 3 }],
      ['past', { value: { shape: 'past-1', value: past }, version: 1 }],
    ])
  }

  test('is declined whole: nothing is announced again and the model is not called', async ($, on) => {
    const w = world(on, { pane: 'drawn', store: oldStore(), now: T0 + 10 * MINUTE })

    await start($)
    await w.clock.advance(5 * MINUTE)

    expect(w.notified).toEqual([])
    expect(w.prompts).toEqual([])
    expect(await drawn($)).toMatch(/No subagents yet/)
  })
})
