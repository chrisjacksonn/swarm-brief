// The machine sleeps, or the process is suspended: the time jumps and no timer
// fired in between. The kit's own clock always fires every timer on its way,
// so this file keeps a clock of its own that can jump.

import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

const T0 = 1_700_000_000_000
const SECOND = 1000
const MINUTE = 60 * SECOND

const PANE = {
  plugin: 'swarm-brief',
  component: 'Pane',
  requestId: 'swarm-brief',
  surface: 'terminal',
  props: {
    title: 'Swarm brief',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

function listed(name: string): AgentInfo {
  return {
    id: `id-${name}`,
    description: `task of ${name}`,
    name,
    type: 'general-purpose',
    status: 'running',
    kind: 'local_agent',
    taskStatus: 'running',
    label: `task of ${name}`,
    startTime: T0,
    cwd: '/repo',
    tokenCount: 0,
    tokenSamples: [],
    hasRow: true,
  }
}

function world(on: On) {
  const w = {
    now: T0,
    periods: [] as (() => void)[],
    agents: [] as AgentInfo[],
    spawnIds: [] as string[],
    notified: [] as string[],
  }

  on('clock.now', () => ({ value: w.now }))
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => {
    w.periods.push(() => resolve({ value: undefined }))
  }))
  on('command.register', () => ({ value: { command: 'swarm' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: w.agents }))
  on('agent.spawn', () => ({ model: 'test-model', agentId: w.spawnIds.shift() ?? 'unannounced' }))
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('tool.run', () => ({ result: { ran: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.notify', (_, e) => {
    w.notified.push(e.text)

    return { value: { isSent: true as const, channel: 'iterm2' as const } }
  })
  on('ui.log', () => ({ value: undefined }))

  return w
}

type World = ReturnType<typeof world>

async function drawn($: Engine): Promise<string> {
  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  await ui.unmount()

  return texts.join('\n')
}

/** The time moves on by `ms`, and the mod's timer fires once at the end of it. */
async function tickAfter($: Engine, w: World, ms: number): Promise<void> {
  w.now += ms

  for (const period of w.periods.splice(0)) {
    period()
  }

  // A few round trips through the host let the look finish.
  for (let i = 0; i < 6; i += 1) {
    await drawn($)
  }
}

async function spawn($: Engine, w: World, name: string, isWorkflow: boolean): Promise<void> {
  w.spawnIds.push(`id-${name}`)
  await $.agent.spawn({
    tool_use_id: `spawn-${name}`,
    prompt: `Do the task of ${name}.`,
    description: `task of ${name}`,
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'test-model',
    background: true,
    fork: false,
    name,
    ...(isWorkflow ? { workflow: { runId: 'wf_1', agentIndex: 1 } } : {}),
  })

  if (!isWorkflow) {
    w.agents.push(listed(name))
  }
}

describe('time in which nothing ran', () => {
  test('after an hour asleep nobody is called stalled or stopped, and a real stall still is', async ($, on) => {
    const w = world(on)

    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await spawn($, w, 'api-docs', false)
    await spawn($, w, 'lint-fixer', false)
    // A workflow's agent, which would be given up on after a quarter of an hour of silence.
    await spawn($, w, 'count:docs', true)
    await tickAfter($, w, 5 * SECOND)

    // Each has just finished a tool call and waits on the model.
    for (const name of ['api-docs', 'lint-fixer', 'count:docs']) {
      await $.tool.call({ tool: 'Bash', command: `echo ${name}`, agentId: `id-${name}` })
    }

    await tickAfter($, w, 5 * SECOND)
    await tickAfter($, w, 60 * MINUTE)

    expect(await drawn($)).toMatch(/3 agents: 0 done, 3 working, 0 need you/)
    expect(await drawn($)).not.toMatch(/LOOKS WRONG/)
    expect(w.notified).toEqual([])

    // Awake again, and silent for longer than the limit while the timer runs.
    for (let i = 0; i < 6 * 12; i += 1) {
      w.now += 5 * SECOND

      for (const period of w.periods.splice(0)) {
        period()
      }

      await drawn($)
    }

    await tickAfter($, w, 5 * SECOND)

    expect(await drawn($)).toMatch(/api-docs: stalled, quiet for \d+m with no tool running/)
    expect(w.notified).toHaveLength(1)
  })
})
