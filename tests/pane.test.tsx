// What the pane draws for a given brief, on every surface. The brief is handed
// to the mod's own pane hook as the stored value it reads while drawing.

import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Brief } from '../types'

import { drawPane, toggled } from '../hooks/pane'

const PANE = {
  plugin: 'swarm-brief',
  component: 'Pane',
  requestId: 'swarm-brief',
  props: {
    title: 'Swarm brief',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const EMPTY_TEXT = 'No subagents yet. The brief fills in when agents start.'

// Every part present, and every "+N more" above zero.
const SAMPLE: Brief = {
  hasAgents: true,
  counts: '24 agents: 15 done, 7 working, 2 need you',
  needs: [
    { who: 'dep-scan', text: 'wants to run git push (2m)' },
    { who: 'migrator', text: 'asks "Drop the old table?" (<1m)' },
  ],
  moreNeeds: 3,
  problems: [
    { who: 'api-tests', text: 'stalled, quiet for 7m with no tool running' },
    { who: 'lint-fix + formatter', text: 'clashing, both edited src/app.ts' },
  ],
  moreProblems: 1,
  sinceTitle: 'Since you last looked (8m ago)',
  since: [
    { who: 'auth-audit + session-audit', text: 'Both found the token check is skipped.' },
    { who: 'docs', text: 'Rewrote the install guide.' },
  ],
  moreSince: 4,
  working: [],
  moreWorking: 0,
  read: 'Off track: two agents wait on you and one has stalled.',
  stale: 'Written part is 3m old (last call failed: overloaded 529)',
  footer: 'brief: 3 calls, 4.1k in / 950 out tokens',
}

// The counts and one finished agent, and nothing else.
const QUIET: Brief = {
  hasAgents: true,
  counts: '3 agents: 1 done, 2 working, 0 need you',
  needs: [],
  moreNeeds: 0,
  problems: [],
  moreProblems: 0,
  sinceTitle: 'Since you last looked (2m ago)',
  since: [{ who: 'docs', text: 'Rewrote the install guide.' }],
  moreSince: 0,
  working: [],
  moreWorking: 0,
  read: null,
  stale: null,
  footer: null,
}

/** Stands for the engine's store: the brief the mod reads while it draws. */
function stored(on: On, brief: Brief, open?: string[]): void {
  on('state.get', (_, e, next) => {
    if (e.plugin === 'swarm-brief' && e.key === 'brief') {
      return { value: { value: { shape: 'brief-2', value: brief }, version: 1 } }
    }

    return e.plugin === 'swarm-brief' && e.key === 'open' && open !== undefined
      ? { value: { value: { shape: 'open-1', value: open }, version: 1 } }
      : next(e)
  })
}

for (const surface of SURFACES) {
  // The other two draw a button's label alone, so there a line is never cut.
  const canOpen = surface === 'terminal' || surface === 'desktop'

  describe(`the pane on ${surface}`, () => {
    test('says so when there are no subagents yet, and offers no button', async $ => {
      const ui = await $.ui.mount({ ...PANE, surface })
      const texts = await ui.findAll({ type: 'Text' })

      expect(texts.map(text => text.text)).toEqual([EMPTY_TEXT])
      expect(texts[0]?.props).toMatchObject({ dimColor: true })
      expect(await ui.find({ type: 'Button' })).toBeUndefined()
      await ui.unmount()
    })

    test('draws the same empty state when it is handed no brief at all', async ($, on) => {
      // The mod leaves a pane that is not its own to the engine, which this hook stands for.
      on('ui.render', ($, e) => drawPane($.ui.resolve(e), null, () => undefined, {
          surface,
          columns: 40,
          open: [],
          onToggle: () => undefined,
        }),
      )

      const ui = await $.ui.mount({ ...PANE, requestId: 'another-pane', surface })

      expect((await ui.findAll({ type: 'Text' })).map(text => text.text)).toEqual([EMPTY_TEXT])
      expect(await ui.find({ type: 'Button' })).toBeUndefined()
      await ui.unmount()
    })

    test('shows the counts, who needs you and the Caught up button', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      const counts = await ui.find({ type: 'Text', text: /^24 agents/ })
      const need = await ui.find({ type: 'Text', text: /^dep-scan: / })
      const button = await ui.find({ type: 'Button', key: 'caught-up' })

      expect(counts?.text).toBe('24 agents: 15 done, 7 working, 2 need you')
      expect(counts?.props).toMatchObject({ weight: 'bold' })
      expect(need?.text).toBe('dep-scan: wants to run git push (2m)')
      expect(need?.props.maxLines).toBe(canOpen ? 2 : undefined)
      expect(button?.key).toBe('caught-up')
      expect(button?.text).toBe('Caught up')
      await ui.unmount()
    })

    test('draws every part of a full brief, top to bottom', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      const texts = await ui.findAll({ type: 'Text' })

      // A line is one Text with the name as a bold Text inside it, so each name shows twice.
      expect(texts.map(text => text.text)).toEqual([
        '24 agents: 15 done, 7 working, 2 need you',
        'NEEDS YOU +3 more',
        'dep-scan: wants to run git push (2m)',
        'dep-scan',
        'migrator: asks "Drop the old table?" (<1m)',
        'migrator',
        'LOOKS WRONG +1 more',
        'api-tests: stalled, quiet for 7m with no tool running',
        'api-tests',
        'lint-fix + formatter: clashing, both edited src/app.ts',
        'lint-fix + formatter',
        'SINCE YOU LAST LOOKED (8M AGO) +4 more',
        'auth-audit + session-audit: Both found the token check is skipped.',
        'auth-audit + session-audit',
        'docs: Rewrote the install guide.',
        'docs',
        'Off track: two agents wait on you and one has stalled.',
        'Written part is 3m old (last call failed: overloaded 529)',
        'brief: 3 calls, 4.1k in / 950 out tokens',
      ])
      await ui.unmount()
    })

    test('marks each part the way it should read', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      // A surface may be handed more than the pane set (an older spelling of bold,
      // for one), so each check is on the props the pane chose.
      const propsOf = async (text: string | RegExp) =>
        (await ui.find({ type: 'Text', text }))?.props ?? { missing: text }
      const read = await propsOf('Off track')
      // The boxes that hold one line each are not parts of the layout.
      const boxes = (await ui.findAll({ type: 'Box' })).filter(box => !/^[a-z+ -]+: /.test(box.text))

      expect(await propsOf('NEEDS YOU')).toMatchObject({ weight: 'bold', color: 'warning' })
      expect(await propsOf('LOOKS WRONG')).toMatchObject({ weight: 'bold', color: 'error' })
      expect(await propsOf('SINCE YOU LAST LOOKED')).toMatchObject({ weight: 'bold', color: 'success' })
      expect(await propsOf(/^api-tests$/)).toMatchObject({ weight: 'bold' })
      expect((await propsOf(/^api-tests: /) as { maxLines?: number }).maxLines).toBe(canOpen ? 2 : undefined)
      expect(await propsOf('Written part is')).toMatchObject({ dimColor: true, color: 'warning' })
      // Small text at the bottom: dim, and a size step down where a surface has sizes.
      expect(await propsOf('brief: 3 calls')).toMatchObject({ dimColor: true, size: 'footnote' })
      // The read is plain text: not dim, not bold, no color of its own.
      expect(read).toEqual({})
      expect(boxes).toHaveLength(3)
      expect(boxes[0]?.props).toMatchObject({ flexDirection: 'column' })
      // The sections scroll. The counts above them and the last row stay in place.
      // (An app scrolls the whole pane by itself, so there the prop is left out.)
      expect(boxes[1]?.props.overflowY).toBe(surface === 'terminal' ? 'scroll' : undefined)
      expect(boxes[2]?.props).toMatchObject({ flexDirection: 'row' })
      await ui.unmount()
    })

    test('leaves out the headers of sections with nothing in them', async ($, on) => {
      stored(on, QUIET)

      const ui = await $.ui.mount({ ...PANE, surface })

      expect(await ui.find({ type: 'Text', text: 'NEEDS YOU' })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: 'LOOKS WRONG' })).toBeUndefined()
      // No read, stale note, footer or "+N more" either: only what the brief holds.
      expect((await ui.findAll({ type: 'Text' })).map(text => text.text)).toEqual([
        '3 agents: 1 done, 2 working, 0 need you',
        'SINCE YOU LAST LOOKED (2M AGO)',
        'docs: Rewrote the install guide.',
        'docs',
      ])
      expect(await ui.find({ type: 'Button', key: 'caught-up' })).toBeDefined()
      await ui.unmount()
    })

    test('a brief with every section full and overflowing is fifteen rows, sixteen after a failed call', async ($, on) => {
      const line = (who: string) => ({ who, text: 'something short' })
      const FULL: Brief = {
        ...SAMPLE,
        needs: [line('a'), line('b'), line('c')],
        problems: [line('d'), line('e'), line('f')],
        since: [line('g'), line('h'), line('i')],
        stale: null,
      }

      let shown = FULL

      on('state.get', () => ({ value: { value: { shape: 'brief-2', value: shown }, version: 1 } }))

      const rows = async () => {
        const ui = await $.ui.mount({ ...PANE, surface })
        // A line is one Text with the name as a Text inside it: the inner ones are not rows.
        const texts = (await ui.findAll({ type: 'Text' })).filter(text => !/^[a-i]$/.test(text.text))

        await ui.unmount()

        return texts.length
      }

      // The counts, three headers, nine lines, the read: fourteen. The last row holds the
      // footer beside the button, which makes fifteen.
      expect(await rows()).toBe(15)

      shown = { ...FULL, stale: 'Written part is 3m old (last call failed: overloaded 529)' }

      expect(await rows()).toBe(16)
    })
  })
}

describe('a line that does not fit', () => {
  const LONG = 'Work out when each write was confirmed, lost or left unknown, and say so in the notes'
  const FULL = `${LONG}. Then check it against the log.`
  const BUSY: Brief = {
    ...QUIET,
    working: [
      { who: 'gif', text: `${LONG.slice(0, 60)}\u2026`, full: FULL },
      { who: 'wide', text: LONG },
      { who: 'docs', text: 'Read the guide' },
    ],
  }

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`says a few words, opens in full on a click and closes on the next, on ${surface}`, async ($, on) => {
      stored(on, BUSY)

      const ui = await $.ui.mount({ ...PANE, surface })
      const line = async (who: string) => (await ui.find({ type: 'Text', text: new RegExp(`^${who}: `) }))?.text
      const short = 'Work out when each write was confirmed\u2026'

      expect(await line('gif')).toBe(`gif: ${short}`)

      await ui.press({ key: 'working:gif' })
      expect(await line('gif')).toBe(`gif: ${FULL}`)
      // Only the line that was clicked.
      expect(await line('wide')).toBe(`wide: ${short}`)

      await ui.press({ key: 'working:gif' })
      expect(await line('gif')).toBe(`gif: ${short}`)
      await ui.unmount()
    })

    test(`only a line with more to say can be clicked, on ${surface}`, async ($, on) => {
      stored(on, BUSY)

      const ui = await $.ui.mount({ ...PANE, surface })
      const keys = async () => (await ui.findAll({ type: 'Button' })).map(button => button.key)

      expect(await keys()).toEqual(['working:gif', 'working:wide', 'caught-up'])
      // Too narrow for two rows, a short line can be opened as well.
      await ui.redraw({ ...PANE.props, bodyColumns: 14 })
      expect(await keys()).toEqual(['working:gif', 'working:wide', 'working:docs', 'since:docs', 'caught-up'])
      await ui.unmount()
    })
  }

  test('a finding with an answer under it says so, and opens to both', async ($, on) => {
    stored(on, { ...QUIET, since: [{ who: 'a', text: 'All quotes match.', full: 'All quotes match.\n- One.\n- Two.' }] })

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = async () => (await ui.findAll({ type: 'Text' })).map(text => text.text)

    expect(await texts()).toContain('a: All quotes match\u2026')
    await ui.press({ key: 'since:a' })
    expect(await texts()).toEqual(expect.arrayContaining(['a: All quotes match.', '- One.', '- Two.']))
    await ui.unmount()
  })

  test('an opened line shows the whole name and keeps the lines of the answer', async ($, on) => {
    const who = 'Get Aurora and RDS durabili\u2026'
    const fullWho = 'Get Aurora and RDS durability quotes'

    // The text fits: here it is only the name that was cut.
    stored(on, { ...QUIET, since: [{ who, fullWho, text: 'Done.' }, { who: 'b', text: 'One.', full: 'One.\n- Two.\nThree.' }] })

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const texts = async () => (await ui.findAll({ type: 'Text' })).map(text => text.text)

    expect(await texts()).toContain(`${who}: Done.`)
    await ui.press({ key: `since:${who}` })
    await ui.press({ key: 'since:b' })
    expect(await texts()).toContain(`${fullWho}: Done.`)
    expect(await texts()).toEqual(expect.arrayContaining(['b: One.', '- Two.', 'Three.']))
    await ui.unmount()
  })

  test('the largest pane there can be is still drawn', async ($, on) => {
    const many = (id: string) =>
      Array.from({ length: 40 }, (_, i) => ({
        who: `${id}-${i}`,
        fullWho: `${id}-${i} ${'x'.repeat(190)}`,
        text: 'word '.repeat(46).trim(),
        full: 'a line of the answer\n'.repeat(190).trim(),
      }))

    // As many open as can be.
    const open = Array.from({ length: 12 }, (_, i) => `since:s-${i}`).reduce<string[]>(toggled, [])

    stored(on, { ...SAMPLE, needs: many('n'), problems: many('p'), working: many('w'), since: many('s') }, open)

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    // Ten are open, 190 lines each, and the pane did not give way to its error text.
    expect(await ui.findAll({ type: 'Text', text: /^a line of the answer$/ })).toHaveLength(10 * 189)
    expect(await ui.find({ type: 'Text', text: /could not be drawn/ })).toBeUndefined()
    // What is drawn last is what a pane over its limit would lose.
    expect(await ui.find({ type: 'Button', key: 'caught-up' })).toBeDefined()
    await ui.unmount()
  })

  test('two lines about one agent open one at a time', async ($, on) => {
    stored(on, { ...QUIET, problems: [{ who: 'api', text: LONG }, { who: 'api', text: `${LONG} again` }] })

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    await ui.press({ key: 'problems:api:2' })

    const rows = await ui.findAll({ type: 'Text', text: /^api: / })

    expect(rows.map(row => row.text)).toEqual(['api: Work out when each write was confirmed\u2026', `api: ${LONG} again`])
    await ui.unmount()
  })

  test('the list of opened lines stays short', () => {
    let open: string[] = []

    for (let i = 0; i < 200; i++) {
      open = toggled(open, `working:agent-${i}`)
    }

    expect(open).toHaveLength(10)
    expect(open.at(-1)).toBe('working:agent-199')
    expect(toggled(['a', 'b'], 'a')).toEqual(['b'])
  })
})
