// Things that happen at an awkward moment: while the machine sleeps, while the
// engine's list is on its way, or in the few seconds between two looks.

import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  MATE,
  MINUTE,
  SECOND,
  T0,
  answer,
  bash,
  change,
  changedIn,
  drawn,
  edit,
  idOf,
  listed,
  pressCaughtUp,
  spawn,
  start,
  swarm,
  world,
} from './kit'

describe('the machine sleeps', () => {
  test('after an hour nobody is called stalled or stopped, and a real stall still is', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'api-docs')
    await spawn($, w, 'lint-fixer')
    // Its silence would have it given up on after a quarter of an hour.
    await spawn($, w, 'count:docs', { isWorkflow: true })
    await w.clock.advance(5 * SECOND)

    // Each has just finished a tool call and waits on the model.
    for (const name of ['api-docs', 'lint-fixer', 'count:docs']) {
      await bash($, name, `echo ${name}`)
    }

    await w.clock.advance(5 * SECOND)
    w.jump(60 * MINUTE)
    await w.clock.advance(5 * SECOND)

    expect(await drawn($)).toMatch(/3 agents:?\s0 done, 3 working/)
    expect(await drawn($)).not.toMatch(/NEEDS A LOOK/)

    await w.clock.advance(4 * MINUTE)

    expect(w.notified).toEqual([])

    // Awake, and silent for longer than the limit all the same.
    await w.clock.advance(2 * MINUTE)

    expect(await drawn($)).toMatch(/api-docs:?\sstalled, quiet for \d+m with no tool running/)
    expect(w.notified).toHaveLength(1)
  })

  test('an agent met in the middle of a long call is still not judged after it', async ($, on) => {
    const lastRequest = { at: T0 - MINUTE, model: 'test-model' }
    const w = world(on, {
      agents: [listed('test-runner', { startTime: T0 - 20 * MINUTE, tokenCount: 9000, lastRequest })],
    })

    await start($)
    await w.clock.advance(2 * MINUTE)
    w.jump(10 * MINUTE)
    await w.clock.advance(10 * MINUTE)

    expect(w.notified).toEqual([])
  })

  test('an agent that was stalled before is not announced again', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'api-docs')
    await w.clock.advance(7 * MINUTE)

    expect(w.notified).toHaveLength(1)

    w.jump(60 * MINUTE)
    await w.clock.advance(10 * MINUTE)

    expect(w.notified).toHaveLength(1)
  })
})

describe('the list is on its way', () => {
  test('an agent woken meanwhile is not taken as ended by it, nor announced twice', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'a')
    await spawn($, w, 'busy')
    await w.clock.advance(5 * SECOND)
    await answer($, 'a', 'API error', 'error')
    change(w, 'a', { status: 'failed' })
    await w.clock.advance(MINUTE)
    // The list as it was a moment ago arrives after the agent was woken.
    w.listTakes = 200
    await w.clock.advance(5 * SECOND + 50)
    await spawn($, w, 'a', { isResume: true })
    change(w, 'a', { status: 'running' })
    await w.clock.advance(MINUTE)

    expect(w.notified.map(one => one.text)).toEqual(['a: failed, API error'])
    expect(await drawn($)).toMatch(/2 agents:?\s0 done, 2 working/)
  })
})

describe('between two looks', () => {
  /** The mod reads the time since a look from the real clock, so a few real milliseconds have to pass. */
  async function aMoment($: Engine): Promise<void> {
    for (let i = 0; i < 8; i += 1) {
      await drawn($)
    }
  }

  test('Caught up does not clear a result that was not on show yet', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'mate-a', MATE)
    await spawn($, w, 'other')
    await w.clock.advance(7 * SECOND)
    await aMoment($)
    await answer($, 'mate-a', 'The parser is ported.')
    change(w, 'mate-a', { status: 'idle' })
    await w.clock.advance(SECOND)
    await pressCaughtUp($)
    await w.clock.advance(MINUTE)

    expect(await drawn($)).toMatch(/mate-a:?\sThe parser is ported\./)
    expect(await drawn($)).toMatch(/1 part, 1 new/)

    // Pressed again now that it was: no longer new.
    await pressCaughtUp($)

    expect(await drawn($)).toMatch(/SETTLED {2}1 part$/m)
  })

  test("Caught up does not swallow the failure of a workflow's agent", async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'other')
    await spawn($, w, 'wf-a', { isWorkflow: true })
    await w.clock.advance(7 * SECOND)
    await aMoment($)
    await answer($, 'wf-a', 'API died', 'error')
    await w.clock.advance(SECOND)
    await pressCaughtUp($)
    await w.clock.advance(MINUTE)

    expect(w.notified.map(one => one.text)).toEqual(['wf-a: failed, API died'])
  })

  test('a teammate that answers in one quick turn gets a final brief of its own', async ($, on) => {
    const w = world(on, { pane: 'drawn' })

    await start($)
    await spawn($, w, 'mate-a', MATE)
    await w.clock.advance(5 * SECOND)
    await answer($, 'mate-a', 'The parser is ported.')
    change(w, 'mate-a', { status: 'idle' })
    await w.clock.advance(3 * MINUTE + SECOND)

    expect(w.prompts).toHaveLength(1)

    // Three seconds of work that no look ever sees.
    change(w, 'mate-a', { status: 'running' })
    await w.clock.advance(3 * SECOND)
    await answer($, 'mate-a', 'Two tests still fail: lexer and unicode.')
    change(w, 'mate-a', { status: 'idle' })
    await w.clock.advance(10 * MINUTE)

    expect(w.prompts).toHaveLength(2)
    expect(changedIn(w.prompts[1]?.prompt ?? '')).toEqual(['mate-a'])
  })
})

describe('an agent that rests, or is woken for new work', () => {
  test('one that has handed a file over does not clash with the one that works on it', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'mate-a', MATE)
    await spawn($, w, 'mate-b', MATE)
    await w.clock.advance(5 * SECOND)
    await edit($, 'mate-a', '/repo/src/app.ts')
    await answer($, 'mate-a', 'My half is done, over to mate-b.')
    change(w, 'mate-a', { status: 'idle' })
    await w.clock.advance(4 * MINUTE)
    await edit($, 'mate-b', '/repo/src/app.ts')
    await w.clock.advance(10 * SECOND)

    expect(w.notified).toEqual([])

    // Woken for something else it is no clash either, until it edits that file again.
    change(w, 'mate-a', { status: 'running' })
    await w.clock.advance(10 * SECOND)

    expect(w.notified).toEqual([])

    await edit($, 'mate-a', '/repo/src/app.ts')
    await w.clock.advance(10 * SECOND)

    expect(w.notified.map(one => one.text)).toEqual(['mate-a + mate-b: clashing, both edited src/app.ts'])
  })

  test('one that runs into the same loop again has a new problem', async ($, on) => {
    const w = world(on)

    w.failing = ['npm test']
    await start($)
    await spawn($, w, 'fixer')

    for (let i = 0; i < 3; i += 1) {
      await bash($, 'fixer', 'npm test')
    }

    await w.clock.advance(10 * SECOND)
    await answer($, 'fixer', 'I cannot fix it.')
    change(w, 'fixer', { status: 'completed' })
    await w.clock.advance(60 * MINUTE)
    await spawn($, w, 'fixer', { isResume: true })
    change(w, 'fixer', { status: 'running' })

    for (let i = 0; i < 4; i += 1) {
      await bash($, 'fixer', 'npm test')
      await w.clock.advance(MINUTE)
    }

    expect(w.notified.filter(one => one.text.includes('looping'))).toHaveLength(2)
  })

  test('one asked to run the same check once a turn is not looping', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'mate-a', MATE)

    for (let turn = 0; turn < 6; turn += 1) {
      change(w, 'mate-a', { status: 'running' })
      await w.clock.advance(5 * SECOND)
      await bash($, 'mate-a', 'npm test')
      await answer($, 'mate-a', 'All green.')
      change(w, 'mate-a', { status: 'idle' })
      await w.clock.advance(MINUTE)
    }

    expect(w.notified).toEqual([])
  })
})

describe('silence', () => {
  test('an agent that thinks for half an hour is at work, and one the model went quiet on is stalled', async ($, on) => {
    const w = world(on)

    w.thoughts = 30
    await start($)
    await spawn($, w, 'wf-a', { isWorkflow: true })
    await bash($, 'wf-a', 'ls')

    const step = { turnId: 'turn-wf-a', index: 1, model: 'opus', messageCount: 3, agentId: idOf('wf-a') }
    const stream = $.turn.step(step)
    const heard: string[] = []

    for (let i = 0; i < 30; i += 1) {
      const { value } = await stream.next()

      heard.push(JSON.stringify(value))
      await w.clock.advance(MINUTE)
      expect(await drawn($)).not.toMatch(/stalled|stopped/)
    }

    expect(w.notified).toEqual([])
    // Every piece went on as it came, in its order.
    expect(heard.map(piece => /thought \d+/.exec(piece)?.[0])).toEqual(heard.map((_, i) => `thought ${i}`))

    await w.clock.advance(5 * MINUTE)
    expect(await drawn($)).toMatch(/wf-a:?\sstalled, quiet for \d+m/)

    // And so did the whole answer.
    expect(await stream.next()).toMatchObject({ done: true, value: { answer: 'thought through' } })
  })

  test("a workflow's agent that falls silent is announced once, first as stalled and then as stopped", async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'wf-a', { isWorkflow: true })
    await bash($, 'wf-a', 'ls')
    await w.clock.advance(7 * MINUTE)

    expect(await drawn($)).toMatch(/wf-a:?\sstalled, quiet for \d+m/)

    await w.clock.advance(10 * MINUTE)

    expect(await drawn($)).toMatch(/wf-a:?\sstopped early after <1m/)
    // It is the same silence all along.
    expect(w.notified).toHaveLength(1)
  })
})

describe('/swarm-brief as text', () => {
  test('says what the pane does, and drops a summary that is out of date', async ($, on) => {
    const w = world(on, { pane: 'drawn' })

    w.reply = JSON.stringify({ findings: [], summary: 'One is done, one works.' })
    await start($)
    await spawn($, w, 'a')
    await spawn($, w, 'b')
    await answer($, 'a', 'A done.')
    change(w, 'a', { status: 'completed' })
    await w.clock.advance(10 * SECOND)
    w.pane = 'closed'
    // A start alone is worth no call, but the summary did not count it in.
    await spawn($, w, 'c')
    await w.clock.advance(4 * MINUTE)
    w.isNarrow = true

    expect(await drawn($)).toMatch(/Summary: Going fine so far/)
    expect(await swarm($)).toMatch(/Summary: Going fine so far/)
    expect(await swarm($)).not.toMatch(/One is done/)
  })

  test('never says "on track" under something that looks wrong', async ($, on) => {
    const w = world(on, { pane: 'drawn' })

    w.reply = JSON.stringify({ findings: [], summary: 'None look wrong.' })
    w.failing = ['npm test']
    await start($)
    await spawn($, w, 'a')
    await spawn($, w, 'b')
    await answer($, 'a', 'A done.')
    change(w, 'a', { status: 'completed' })
    await w.clock.advance(10 * SECOND)

    for (let i = 0; i < 3; i += 1) {
      await bash($, 'b', 'npm test')
    }

    // Too soon for another call of the model: the checks speak for themselves.
    await w.clock.advance(10 * SECOND)

    expect(w.prompts).toHaveLength(1)
    expect(await drawn($)).toMatch(/Still going, but b needs a look\./)
    expect(await drawn($)).not.toMatch(/None look wrong/)
  })
})
