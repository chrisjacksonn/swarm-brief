// What the pane draws for a given brief, on every surface. The brief is handed
// to the mod's own pane hook as the stored value it reads while drawing.

import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Brief, Part, Step } from '../types'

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

const step = (id: string, who: string, text: string, hasMore = false): Step => ({ id, mark: 'done', who, text, hasMore })

/** A part with these agents, or with one that has nothing more to say. */
function part(name: string, text: string, steps: Step[] = [step(`id-${name}`, name, text)], over: Partial<Part> = {}): Part {
  return { key: name, mark: 'done', name, text, isNew: false, steps, ...over }
}

const EMPTY: Brief = {
  hasAgents: true,
  isOver: false,
  title: '3 agents',
  counts: '1 done, 2 working',
  strip: { done: 1, needs: 0, wrong: 0, working: 2, stopped: 0 },
  healthy: '',
  stopped: [],
  summary: 'Going fine so far. Nothing needs you or looks wrong.',
  look: [],
  progress: [],
  settled: [],
  stale: null,
  footer: null,
}

// Every section present, more than fits in the last one.
const SAMPLE: Brief = {
  ...EMPTY,
  title: '24 agents on 10 parts',
  counts: '15 done, 7 working, 2 need you',
  summary: 'Nearly there, but docdb still fails.',
  look: [
    part('docdb', 'wants to run git push (2m)', [
      step('d1', 'build', 'finished'),
      step('d2', 'attack 1', 'wants to run git push (2m)', true),
    ]),
  ],
  progress: [part('memorydb', 'reading the tests (attack 1, 4m)')],
  healthy: '1 working fine  longest: memorydb, 4m',
  settled: ['mysql', 'checker', 'aurora', 'eventlog', 'intake', 'soak'].map((name, i) => part(name, 'fine', undefined, { isNew: i < 2 })),
  stale: 'Written part is 3m old (last call failed: overloaded 529)',
  footer: 'brief so far: 5k tokens, 3 calls',
}

/** Stands for the engine's store: the brief the mod reads while it draws. */
function stored(on: On, brief: Brief, open?: string[]): void {
  on('state.get', (_, e, next) => {
    if (e.plugin === 'swarm-brief' && e.key === 'brief') {
      return { value: { value: { shape: 'brief-4', value: brief }, version: 1 } }
    }

    return e.plugin === 'swarm-brief' && e.key === 'open' && open !== undefined
      ? { value: { value: { shape: 'open-1', value: open }, version: 1 } }
      : next(e)
  })
}

/** What these helpers use of a mounted drawing, whichever surface it is on. */
type Ui = { findAll: (query: { type: 'Text' | 'Button' }) => Promise<readonly { text: string; key?: string }[]> }

const textsOf = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(text => text.text)
const keysOf = async (ui: Ui) => (await ui.findAll({ type: 'Button' })).map(button => button.key)

for (const surface of SURFACES) {
  describe(`the pane on ${surface}`, () => {
    test('says so when there are no subagents yet, and offers no button', async $ => {
      const ui = await $.ui.mount({ ...PANE, surface })

      expect(await textsOf(ui)).toEqual([EMPTY_TEXT])
      expect(await keysOf(ui)).toEqual([])
      await ui.unmount()
    })

    test('draws every part of a full brief, top to bottom', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      const drawn = (await textsOf(ui)).join('\n')
      const order = [
        '24 agents on 10 parts',
        '15 done, 7 working, 2 need you',
        'Summary:',
        'NEEDS A LOOK',
        '1 working fine  longest: memorydb, 4m',
        'SETTLED',
        'Written part is 3m old',
        'brief so far: 5k tokens, 3 calls',
      ].map(words => drawn.indexOf(words))

      expect(order).not.toContain(-1)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(drawn).toContain('6 parts, 2 new')
      expect(drawn).not.toContain('reading the tests')
      expect(await keysOf(ui)).toEqual(expect.arrayContaining(['part:docdb', 'all:settled', 'caught-up']))
      await ui.unmount()
    })

    test('leaves out what there is nothing of', async ($, on) => {
      stored(on, EMPTY)

      const ui = await $.ui.mount({ ...PANE, surface })
      const drawn = await textsOf(ui)

      expect(drawn).toContain('Summary: Going fine so far. Nothing needs you or looks wrong.')
      expect(drawn.join(' ')).not.toMatch(/NEEDS A LOOK|IN PROGRESS|SETTLED|tokens/)
      expect(await keysOf(ui)).toEqual(['caught-up'])
      await ui.unmount()
    })

    test('a part opens to the agents that worked on it, and closes again', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      const isOpen = async () => (await keysOf(ui)).includes('step:d2')

      expect(await isOpen()).toBe(false)
      await ui.press({ key: 'part:docdb' })
      expect(await isOpen()).toBe(true)
      await ui.press({ key: 'part:docdb' })
      expect(await isOpen()).toBe(false)
      await ui.unmount()
    })

    test('many settled parts are one block until it is clicked, a few have a row each', async ($, on) => {
      stored(on, { ...SAMPLE, settled: SAMPLE.settled.map(one => ({ ...one, steps: [step(one.name, one.name, 'fine', true)] })) })

      const ui = await $.ui.mount({ ...PANE, surface })

      expect(await keysOf(ui)).not.toContain('part:soak')
      await ui.press({ key: 'all:settled' })
      expect(await keysOf(ui)).toEqual(expect.arrayContaining(['part:mysql', 'part:soak', 'all:settled']))
      await ui.press({ key: 'all:settled' })
      expect(await keysOf(ui)).not.toContain('part:soak')
      await ui.unmount()
    })

    test('what was stopped on purpose is one line until it is clicked', async ($, on) => {
      const stopped = ['limit', 'site', 'redis'].map(name => part(name, 'finished', undefined, { mark: 'stopped' }))

      stored(on, { ...EMPTY, stopped })

      const ui = await $.ui.mount({ ...PANE, surface })

      expect((await textsOf(ui)).join('\n')).toContain('stopped on purpose: limit, site, redis')
      expect((await textsOf(ui)).join('\n')).not.toContain('- limit')
      await ui.press({ key: 'all:stopped' })
      expect((await textsOf(ui)).join('\n')).toContain('STOPPED ON PURPOSE')
      expect((await textsOf(ui)).join('\n')).not.toContain('stopped on purpose: ')
      await ui.unmount()
    })

    test('the summary stays in sight: only what stands under it scrolls', async ($, on) => {
      stored(on, SAMPLE)

      const ui = await $.ui.mount({ ...PANE, surface })
      const boxes = await ui.findAll({ type: 'Box' })
      const scrolling = boxes.filter(box => box.props.overflowY === 'scroll')

      // The other surfaces scroll the pane as a whole.
      expect(scrolling).toHaveLength(surface === 'terminal' ? 1 : 0)
      expect(scrolling.map(box => [box.text.includes('NEEDS A LOOK'), box.text.includes('Summary:')])).toEqual(
        scrolling.map(() => [true, false]),
      )
      await ui.unmount()
    })

    test('what is fine is one line until it is clicked, then a row each saying what it is doing', async ($, on) => {
      const many = Array.from({ length: 17 }, (_, i) => part(`area${i}`, `writing tests (build, ${40 - i}m)`))

      stored(on, { ...EMPTY, progress: many, healthy: '17 working fine  longest: area0, 40m' })

      const ui = await $.ui.mount({ ...PANE, surface })
      const seen = async () => ((await textsOf(ui)).join('\n').match(/build, \d+m/g) ?? []).length

      expect(await seen()).toBe(0)
      await ui.press({ key: 'all:progress' })
      expect(await seen()).toBe(17)
      await ui.press({ key: 'all:progress' })
      expect(await seen()).toBe(0)
      await ui.unmount()
    })

    test('when the swarm is over it says what is left', async ($, on) => {
      stored(on, { ...SAMPLE, isOver: true, title: 'Swarm finished in 14m', progress: [], healthy: '' })

      const ui = await $.ui.mount({ ...PANE, surface })
      const drawn = await textsOf(ui)

      expect(drawn).toEqual(expect.arrayContaining(['Swarm finished in 14m', 'LEFT FOR YOU']))
      expect(drawn).not.toContain('NEEDS A LOOK')
      await ui.unmount()
    })
  })
}

test('draws the empty state when it is handed no brief at all', async ($, on) => {
  on('ui.render', { component: 'Pane', requestId: 'bare' }, ($$, e) =>
    drawPane($$.ui.resolve(e), null, () => undefined, {
      surface: e.surface,
      columns: 40,
      open: [],
      onToggle: () => undefined,
      detail: () => '',
      onGo: () => undefined,
    }),
  )

  const ui = await $.ui.mount({ ...PANE, requestId: 'bare', surface: 'terminal' })

  expect(await textsOf(ui)).toEqual([EMPTY_TEXT])
  await ui.unmount()
})

describe('an opened row', () => {
  /** Draws a brief with rows of this mod's making, and answers what an opened agent says. */
  function drawing(on: On, brief: Brief, detail: (id: string) => string, open: string[]) {
    on('ui.render', { component: 'Pane', requestId: 'own' }, ($$, e) =>
      drawPane($$.ui.resolve(e), brief, () => undefined, {
        surface: e.surface,
        columns: e.props.bodyColumns,
        open,
        onToggle: () => undefined,
        detail,
        onGo: () => undefined,
      }),
    )
  }

  const LONG = 'All quotes match.\n- One.\n- Two.'

  test('one agent opens straight to all it said, each line on its own, with the whole name', async ($, on) => {
    const one = part('durabili\u2026', 'All quotes match\u2026', [step('a', 'x', 'All quotes match\u2026', true)], {
      key: 'durability',
      fullName: 'durability quotes',
    })

    drawing(on, { ...EMPTY, settled: [one] }, () => LONG, ['part:durability'])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })
    const drawn = await textsOf(ui)

    expect(drawn).toEqual(expect.arrayContaining(['durability quotes', 'All quotes match.', '- One.', '- Two.']))
    expect(drawn).not.toContain('All quotes match\u2026')
    await ui.unmount()
  })

  test('a shell command in an opened row takes two rows at most, and nothing else is cut', async ($, on) => {
    const one = part('ceph', 'wants to copy\u2026', [step('a', 'ceph', 'wants to copy\u2026', true)])

    drawing(on, { ...EMPTY, look: [one] }, () => 'wants to copy the files (1m)\n$ cp -R a b\nStill at it.', ['part:ceph'])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })
    const rows = async (text: string) => (await ui.find({ type: 'Text', text }))?.props.maxLines

    expect(await rows('$ cp -R a b')).toBe(2)
    expect(await rows('wants to copy the files (1m)')).toBeUndefined()
    expect(await rows('Still at it.')).toBeUndefined()
    await ui.unmount()
  })

  test('an agent of a part opens under its own step', async ($, on) => {
    drawing(on, SAMPLE, id => (id === 'd2' ? LONG : ''), ['part:docdb', 'step:d2'])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })

    expect(await textsOf(ui)).toEqual(expect.arrayContaining(['build', 'attack 1', 'All quotes match.', '- Two.']))
    await ui.unmount()
  })

  test('a part that needs a look says at once what is wrong, with one way to its agent', async ($, on) => {
    const open = (id: string, go: 'agent' | 'chat'): Step => ({ ...step(id, `fix ${id}`, 'early move\u2026', true), mark: 'needs', go })
    const one = part('redis', 'early move\u2026', [step('a', 'build', 'built'), open('b', 'chat'), open('c', 'agent')], {
      mark: 'needs',
      full: 'early move counts as valid',
      lead: 'b',
    })

    drawing(on, { ...EMPTY, look: [one] }, id => `early move counts as valid\nWhat to do about ${id}.`, ['part:redis'])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })
    const drawn = await textsOf(ui)

    expect(drawn.filter(text => text === 'early move counts as valid')).toHaveLength(1)
    expect(drawn).toContain('What to do about b.')
    expect(drawn).not.toContain('What to do about c.')
    expect((await ui.findAll({ type: 'Button', text: 'Ask in chat' })).map(found => found.key)).toEqual(['go:b'])
    expect(await ui.findAll({ type: 'Button', text: 'Go to agent' })).toHaveLength(0)
    await ui.unmount()
  })

  test('a closed row has no such button', async ($, on) => {
    const one = part('redis', 'early move\u2026', [{ ...step('b', 'redis', 'early move\u2026', true), mark: 'needs', go: 'chat' }], { lead: 'b' })

    drawing(on, { ...EMPTY, look: [one] }, () => 'early move', [])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })

    expect(await ui.findAll({ type: 'Button', text: 'Ask in chat' })).toHaveLength(0)
    await ui.unmount()
  })

  test('one nothing is known of any more stays as it was', async ($, on) => {
    drawing(on, { ...EMPTY, settled: [part('alpha', 'fine\u2026', [step('a', 'alpha', 'fine\u2026', true)])] }, () => '', ['part:alpha'])

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })

    expect(await textsOf(ui)).toContain('fine\u2026')
    await ui.unmount()
  })

  test('only a row with more to say can be clicked, or one too long for its two rows', async ($, on) => {
    drawing(
      on,
      { ...EMPTY, settled: [part('alpha', 'fine'), part('bravo', 'fine', [step('b', 'bravo', 'fine', true)]), part('charlie', 'word '.repeat(30).trim())] },
      () => '',
      [],
    )

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })

    expect(await keysOf(ui)).toEqual(['part:bravo', 'part:charlie', 'caught-up'])
    await ui.unmount()
  })

  test('the largest pane there can be is still drawn', async ($, on) => {
    const words = 'word '.repeat(14).trim()
    const many = (id: string) =>
      Array.from({ length: 300 }, (_, i) =>
        part(`${id}-${i} ${'x'.repeat(12)}`, words, [step(`${id}${i}`, 'build', words, true)], { fullName: `${id}-${i} ${'x'.repeat(190)}`, key: `${id}${i}` }),
      )
    const open = [
      ...['look', 'progress', 'settled'].map(one => `all:${one}`),
      ...Array.from({ length: 14 }, (_, i) => `part:s${i}`),
    ].reduce<string[]>(toggled, [])

    drawing(on, { ...SAMPLE, look: many('l'), progress: many('p'), settled: many('s') }, () => 'a line of the answer\n'.repeat(190).trim(), open)

    const ui = await $.ui.mount({ ...PANE, requestId: 'own', surface: 'terminal' })

    expect(await ui.findAll({ type: 'Text', text: /^a line of the answer$/ })).toHaveLength(10 * 190)
    // What is drawn last is what a pane over its limit would lose.
    expect(await ui.find({ type: 'Button', key: 'caught-up' })).toBeDefined()
    await ui.unmount()
  })
})

describe('an opened part', () => {
  const opened = async ($: Engine, on: On, open: string[]) => {
    const steps = [step('m1', 'attack 1', 'the row before is lost'), step('m2', 'fix 2', 'stopped early after 1m')]
    const text = 'fix 2: stopped early, the wait for the lock\u2026'
    const full = 'fix 2: stopped early, the wait for the lock never ended on the third run'

    stored(on, { ...EMPTY, hasAgents: true, title: '2 agents', look: [part('mysql', text, steps, { full })] }, open)

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const drawn = await textsOf(ui)

    await ui.unmount()

    return drawn
  }

  test('says its headline in full, without the dots', async ($, on) => {
    const drawn = await opened($, on, ['part:mysql'])

    expect(drawn).toContain('fix 2: stopped early, the wait for the lock never ended on the third run')
    expect(drawn.join('\n')).not.toContain('\u2026')
  })

  test('is cut while it is closed', async ($, on) => {
    expect(await opened($, on, [])).toContain('fix 2: stopped early, the wait for the lock\u2026')
  })
})

describe('the strip', () => {
  const blocks = async ($: Engine, on: On, strip: Brief['strip'], columns: number) => {
    stored(on, { ...EMPTY, strip })

    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' })
    const found = (await ui.findAll({ type: 'Text' })).filter(text => /^[\u2584 ]+$/.test(text.text))
    const drawn = found.map(text => [text.props.color, text.text] as const)

    await ui.unmount()

    return drawn
  }

  test('has a block for each agent, in the colour of how it is doing', async ($, on) => {
    const [whole, ...kinds] = await blocks($, on, { done: 2, needs: 1, wrong: 1, working: 3, stopped: 1 }, 60)

    expect(kinds).toEqual([
      ['success', '\u2584\u2584\u2584 \u2584\u2584\u2584 '],
      ['warning', '\u2584\u2584\u2584 '],
      ['error', '\u2584\u2584\u2584 '],
      ['inactive', '\u2584\u2584\u2584 '.repeat(3)],
      ['subtle', '\u2584\u2584\u2584 '],
    ])
    expect(whole?.[1]).toBe(kinds.map(kind => kind[1]).join(''))
  })

  test('is drawn to scale for a large swarm, and one agent in trouble still shows', async ($, on) => {
    const [whole, ...kinds] = await blocks($, on, { done: 480, needs: 1, wrong: 1, working: 18, stopped: 0 }, 60)

    expect(kinds.map(kind => kind[0])).toEqual(['success', 'warning', 'error', 'inactive'])
    expect(whole?.[1].length).toBeLessThanOrEqual(59)
    expect(whole?.[1].length).toBeGreaterThan(50)
  })
})

test('the list of opened rows stays short, but for the groups shown whole', () => {
  let open = toggled([], 'all:settled')

  for (let i = 0; i < 200; i++) {
    open = toggled(open, `part:${i}`)
  }

  expect(open).toHaveLength(11)
  expect(open).toContain('all:settled')
  expect(open.at(-1)).toBe('part:199')
  expect(toggled(['a', 'b'], 'a')).toEqual(['b'])
})
