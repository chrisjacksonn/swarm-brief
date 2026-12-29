// The row above the prompt: what it tells of, for how long, and where a click goes.

import { describe, expect, test } from 'claude-code/testing'

import type { Alert } from '../types'

import { keepAlerts } from '../hooks/alerts'
import { MINUTE, PANE, SECOND, answer, ask, change, drawn, idOf, spawn, start, world } from './kit'

const BAND = {
  plugin: 'swarm-brief',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isFocused: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

type Engine = Parameters<typeof start>[0]

/** What the row says, one text or button after the other. */
async function band($: Engine, props: Partial<{ bodyColumns: number; view: { agentId?: string }; hasSurvey: boolean }> = {}) {
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, ...props } })
  const buttons = (await ui.findAll({ type: 'Button' })).map(button => button.text)

  await ui.unmount()

  return buttons
}

async function press($: Engine, key: string, view: { agentId?: string } = {}): Promise<void> {
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, view } })

  await ui.press({ key })
  await ui.unmount()
}

const alert = (key: string, until: number | null): Alert => ({
  key,
  agentId: 'a',
  who: 'a',
  text: 'needs you',
  isAsk: until === null,
  isWorkflow: false,
  until,
})

describe('keepAlerts', () => {
  test('an ask stands until it is over, a problem until its time is up as well', () => {
    const held = [alert('ask', null), alert('stall', 100)]

    expect(keepAlerts(held, [], new Set(['ask', 'stall']), 99).map(one => one.key)).toEqual(['ask', 'stall'])
    expect(keepAlerts(held, [], new Set(['ask', 'stall']), 100).map(one => one.key)).toEqual(['ask'])
    expect(keepAlerts(held, [], new Set(['stall']), 99).map(one => one.key)).toEqual(['stall'])
  })

  test('a new one goes last, once, and the list stays short', () => {
    expect(keepAlerts([alert('a', null)], [alert('a', null), alert('b', null)], new Set(['a', 'b']), 0)).toHaveLength(2)

    const many = Array.from({ length: 50 }, (_, i) => alert(`k${i}`, null))

    expect(keepAlerts([], many, new Set(), 0)).toHaveLength(20)
  })
})

describe('the row above the prompt', () => {
  test('is not there while nobody needs the person', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')
    await w.clock.advance(MINUTE)

    expect(await band($)).toEqual([])
  })

  test('stays until the question is answered, and a click puts the agent on screen', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')
    await ask($, w, 'scan', 'git push', 'call-1')
    await w.clock.advance(15 * SECOND)

    const row = ['scan needs you: wants to run git push', 'Go to agent', 'Dismiss']

    expect(await band($)).toEqual(row)

    // Far longer than any popup.
    await w.clock.advance(20 * MINUTE)
    expect(await band($)).toEqual(row)

    // The words and the button both lead there.
    await press($, `go:ask:${idOf('scan')}:call-1`)
    await press($, `open:ask:${idOf('scan')}:call-1`)
    expect(w.views).toEqual([idOf('scan'), idOf('scan')])

    // On screen, the agent speaks for itself. What is left is the way back.
    expect(await band($, { view: { agentId: idOf('scan') } })).toEqual(['Back to main'])
    await press($, 'back', { agentId: idOf('scan') })
    expect(w.views).toEqual([idOf('scan'), idOf('scan'), undefined])

    // Still waiting, so still there. Answered, it goes.
    expect(await band($)).toEqual(row)
    await $.tool.call({ tool: 'Bash', command: 'git push', tool_use_id: 'call-1', agentId: idOf('scan') })
    await w.clock.advance(5 * SECOND)
    expect(await band($)).toEqual([])
  })

  test('the popup of a question says that it is answered below', async ($, on) => {
    const w = world(on)

    w.hasNoChannel = true
    await start($)
    await spawn($, w, 'scan')
    await ask($, w, 'scan', 'git push', 'call-1')
    await w.clock.advance(15 * SECOND)

    expect(w.toasts).toEqual(['scan needs you: wants to run git push. Answer below.'])
  })

  test('a dismissed one does not come back', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')
    await ask($, w, 'scan', 'git push', 'call-1')
    await w.clock.advance(15 * SECOND)
    await press($, `dismiss:ask:${idOf('scan')}:call-1`)
    expect(await band($)).toEqual([])
    await w.clock.advance(3 * MINUTE)
    expect(await band($)).toEqual([])
    // It still needs the person, and the pane still says so.
    expect(await drawn($)).toMatch(/NEEDS A LOOK/)
  })

  test('a problem is shown for a while and goes once it was opened', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')
    await spawn($, w, 'docs')
    await answer($, 'scan', 'Cannot find module')
    await answer($, 'docs', 'Rate limited')
    change(w, 'scan', { status: 'failed', taskStatus: 'failed' })
    change(w, 'docs', { status: 'failed', taskStatus: 'failed' })
    await w.clock.advance(5 * SECOND)

    const shown = await band($)

    expect(shown).toHaveLength(6)
    expect(shown.join(' ')).toMatch(/scan: failed, Cannot find module/)

    const ui = await $.ui.mount(BAND)
    const key = (await ui.findAll({ type: 'Button', text: 'Go to agent' }))[0]?.key ?? ''

    await ui.press({ key })
    await ui.unmount()
    expect(w.views).toHaveLength(1)
    expect(await band($)).toHaveLength(3)

    await w.clock.advance(5 * MINUTE)
    expect(await band($)).toEqual([])
  })

  test('an agent that cannot be put on screen is opened in the pane instead', async ($, on) => {
    const w = world(on)

    w.unviewable.push(idOf('scan'))
    await start($)
    await spawn($, w, 'scan')
    await ask($, w, 'scan', `git push origin ${'feature '.repeat(30)}`.trim(), 'call-1')
    await w.clock.advance(15 * SECOND)
    expect(w.opened).toEqual([])
    await press($, `go:ask:${idOf('scan')}:call-1`)

    expect(w.opened).toEqual(['swarm-brief'])
    // Opened to all of it, not to its first words.
    expect(await drawn($)).toContain('feature '.repeat(30).trim())
  })

  test('a narrow row puts its buttons under the words, and gives way to a survey', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')
    await ask($, w, 'scan', 'git push', 'call-1')
    await w.clock.advance(15 * SECOND)

    const layout = async (bodyColumns: number) => {
      const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns } })
      const boxes = (await ui.findAll({ type: 'Box' })).map(box => box.props.flexDirection)

      await ui.unmount()

      return boxes
    }

    expect(await layout(120)).toEqual(['column', 'row', 'row'])
    expect(await layout(50)).toEqual(['column', 'column', 'row'])
    expect(await band($, { hasSurvey: true })).toEqual([])
  })

  test('says how many more there are than it has room for', async ($, on) => {
    const w = world(on)

    await start($)

    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      await spawn($, w, name)
      await ask($, w, name, 'git push', `call-${name}`)
    }

    await w.clock.advance(15 * SECOND)

    const ui = await $.ui.mount(BAND)

    expect(await ui.findAll({ type: 'Button', text: 'Go to agent' })).toHaveLength(3)
    expect(await ui.find({ type: 'Text', text: '+2 more in /swarm-brief' })).toBeDefined()
    await ui.unmount()
  })
})

describe('the button under an opened row', () => {
  /** An agent that failed, or that waits on the person: its row opened and that button pressed. Answers what it said. */
  async function go($: Engine, w: ReturnType<typeof world>, isAsking = false): Promise<string> {
    await start($)
    await spawn($, w, 'scan')

    if (isAsking) {
      await ask($, w, 'scan', 'git push origin main', 'call-1')
      await w.clock.advance(15 * SECOND)
    } else {
      await answer($, 'scan', 'Cannot find module', 'error')
      change(w, 'scan', { status: 'failed', taskStatus: 'failed' })
      await w.clock.advance(5 * SECOND)
    }

    let ui = await $.ui.mount(PANE)

    await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(found => found.key?.startsWith('part:'))?.key ?? '' })
    await ui.unmount()
    // Drawn anew, as the screen does after a press.
    ui = await $.ui.mount(PANE)

    const button = (await ui.findAll({ type: 'Button' })).find(found => found.key === `go:${idOf('scan')}`)

    await ui.press({ key: `go:${idOf('scan')}` })
    await ui.unmount()

    return button?.text ?? ''
  }

  test('puts an agent that still runs on screen, where the person can talk to it', async ($, on) => {
    const w = world(on)

    expect(await go($, w, true)).toBe('Go to agent')
    expect(w.views).toEqual([idOf('scan')])
    expect(w.draft).toBe('')
  })

  test('where Claude Code will not show it after all, it is taken up in the main chat', async ($, on) => {
    const w = world(on)

    w.unviewable.push(idOf('scan'))
    await go($, w, true)

    expect(w.draft).toMatch(/^The agent "scan" needs a look: wants to run git push origin main/)
  })

  test('one that ended is taken up in the main chat, and nothing is sent', async ($, on) => {
    const w = world(on)

    expect(await go($, w)).toBe('Ask in chat')
    expect(w.views).toEqual([undefined])
    expect(w.draft).toBe('The agent "scan" ended early: failed, Cannot find module. Can you look into it?')
    expect(w.toasts[w.toasts.length - 1]).toMatch(/^Added to your prompt/)
    expect(w.submitted).toEqual([])
    expect(w.messages).toEqual([])
  })

  test('what the person had typed stays', async ($, on) => {
    const w = world(on)

    w.draft = 'also look at'
    await go($, w)

    expect(w.draft).toMatch(/^also look at\nThe agent "scan" ended early/)
  })

  test('a prompt that takes no text now is said', async ($, on) => {
    const w = world(on)

    w.isPromptBusy = true
    await go($, w)

    expect(w.draft).toBe('')
    expect(w.toasts[w.toasts.length - 1]).toMatch(/busy/)
  })
})

describe("auto mode's own check", () => {
  /** An agent whose call auto mode is checking. The check goes on until its time is up. */
  async function checking($: Engine, w: ReturnType<typeof world>): Promise<{ check: Promise<unknown> }> {
    const input = { command: 'git push origin main' }

    w.hasNoChannel = true
    w.checkTakes = MINUTE
    await start($)
    await spawn($, w, 'scan')

    w.verdict = 'ask'
    await $.tool.check({ tool: 'Bash', input, tool_use_id: 'call-1', agentId: idOf('scan'), approver: 'person' })

    const check = $.tool.judge({ tool: 'Bash', input, tool_use_id: 'call-1', agentId: idOf('scan'), approver: 'person' })

    return { check }
  }

  test('is nobody waiting on the person, however long it takes', async ($, on) => {
    const w = world(on)
    const { check } = await checking($, w)

    await w.clock.advance(55 * SECOND)
    expect(w.toasts).toEqual([])
    expect(await band($)).toEqual([])
    expect(await drawn($)).not.toMatch(/NEEDS A LOOK|1 needs you/)

    // Allowed: the call runs, and nothing was ever said.
    await w.clock.advance(5 * SECOND)
    await check
    await $.tool.call({ tool: 'Bash', command: 'git push origin main', tool_use_id: 'call-1', agentId: idOf('scan') })
    await w.clock.advance(MINUTE)
    expect(w.toasts).toEqual([])
  })

  test('hands the question to the person: then it does need them', async ($, on) => {
    const w = world(on)

    w.autoVerdict = 'ask'

    const { check } = await checking($, w)

    await w.clock.advance(MINUTE)
    await check
    await w.clock.advance(5 * SECOND)
    expect(w.toasts).toEqual([])

    await w.clock.advance(10 * SECOND)
    expect(w.toasts).toEqual(['scan needs you: wants to run git push origin main. Answer below.'])
  })

  test('its verdict goes up as it came', async ($, on) => {
    const w = world(on)

    await start($)
    await spawn($, w, 'scan')

    for (const verdict of ['allow', 'deny', 'ask'] as const) {
      w.autoVerdict = verdict
      expect(
        await $.tool.judge({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: `call-${verdict}`, agentId: idOf('scan') }),
      ).toEqual({ decision: verdict })
    }
  })
})
