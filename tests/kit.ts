// The world beneath the mod, for the tests that need more than one load of it
// (a reload) or awkward timing: a clock that ticks and can jump, as when the
// machine sleeps, a store that outlives one load, and a record of everything
// the mod asked for.

import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

export const T0 = 1_700_000_000_000
export const SECOND = 1000
export const MINUTE = 60 * SECOND

export const PANE = {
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

export const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const USAGE = { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

export type Store = Map<string, { value: unknown; version: number }>

export function idOf(name: string): string {
  return `id-${name}`
}

export function listed(name: string, over: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id: idOf(name),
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
    ...over,
  }
}

/** What the list shows of a teammate beyond what it shows of a subagent. */
export const MATE = { info: { kind: 'in_process_teammate', type: 'teammate', model: 'test-model' } } as const

export type Options = { store?: Store; now?: number; agents?: AgentInfo[]; pane?: 'closed' | 'drawn' | 'undrawn' }

export function world(on: On, options: Options = {}) {
  // The kit's own clock fires every timer on its way, so a jump is time added
  // to what it reads: `clock.now` is answered here, the rest is the kit's.
  let offset = 0
  const register = on as unknown as (name: string, ...rest: unknown[]) => unknown
  const wrapped = ((name: string, ...rest: unknown[]) =>
    name === 'clock.now'
      ? register(name, () => ({ value: clock.now() + offset }))
      : register(name, ...rest)) as unknown as On
  const clock = mock.clock(wrapped, { now: options.now ?? T0 })
  const store: Store = options.store ?? new Map()
  const w = {
    clock,
    store,
    /** The machine sleeps: the time moves on and no timer runs. */
    jump(ms: number) {
      offset += ms
    },
    now: () => clock.now() + offset,
    agents: options.agents ?? ([] as AgentInfo[]),
    spawnIds: [] as string[],
    verdict: 'allow' as 'allow' | 'ask' | 'deny',
    /** Auto mode's own check of a call: how long it takes, and what it decides. */
    checkTakes: 0,
    autoVerdict: 'allow' as 'allow' | 'ask' | 'deny',
    failing: [] as string[],
    pane: options.pane ?? ('closed' as 'closed' | 'drawn' | 'undrawn'),
    isNarrow: false,
    opened: [] as string[],
    closed: [] as string[],
    /** True where the person has no channel for native notifications. */
    hasNoChannel: false,
    notified: [] as { at: number; text: string }[],
    toasts: [] as string[],
    toastMs: [] as (number | undefined)[],
    /** Every switch of the main view, and what is refused. */
    views: [] as (string | undefined)[],
    unviewable: [] as string[],
    /** What stands in the prompt box, and whether it takes any text now. */
    draft: '',
    isPromptBusy: false,
    submitted: [] as string[],
    logs: [] as string[],
    prompts: [] as { at: number; prompt: string }[],
    /** How many pieces a model's answer to an agent comes in. */
    thoughts: 1,
    reply: '{"findings":[],"summary":"All agents are working."}',
    listTakes: 0,
    messages: [] as { to: unknown; text: string }[],
  }

  on('command.register', () => ({ value: { command: 'swarm-brief' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.stop', (_, e) => ({ isTurnRunning: e.isTurnRunning }))
  on('agent.list', async () => {
    const snapshot = w.agents

    if (w.listTakes > 0) {
      await clock.sleep(w.listTakes)
    }

    return { value: snapshot }
  })
  on('agent.spawn', () => ({ model: 'test-model', agentId: w.spawnIds.shift() ?? 'unannounced' }))
  on('tool.call', () => ({ result: { fromCall: true } }))
  on('tool.check', () => ({ decision: w.verdict }))
  on('tool.judge', async () => {
    if (w.checkTakes > 0) {
      await clock.sleep(w.checkTakes)
    }

    return { decision: w.autoVerdict }
  })
  on('tool.run', (_, e) => {
    const command = 'command' in e ? String(e.command) : ''

    return w.failing.includes(command)
      ? { isError: true as const, result: 'failed', text: 'failed' }
      : { result: { ran: command } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  // A model that thinks for as long as it is asked for more.
  on('turn.step', async function* (_, e) {
    for (let i = 0; i < w.thoughts; i += 1) {
      yield { kind: 'thinking', index: 0, text: `thought ${i}` }
    }

    return { turnId: e.turnId, index: e.index, answer: 'thought through', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  on('ui.open', (_, e) => {
    w.opened.push(e.id)
    w.pane = w.isNarrow ? 'undrawn' : 'drawn'

    return {
      value: w.isNarrow ? { isPlaced: false as const, reason: 'under 144 columns' } : { isPlaced: true as const },
    }
  })
  on('ui.close', (_, e) => {
    w.closed.push(e.id)
    w.pane = 'closed'

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value:
      w.pane === 'closed'
        ? []
        : [{ id: 'swarm-brief', title: 'Swarm brief', isShown: w.pane === 'drawn', isFocused: false, isPlaced: w.pane === 'drawn' }],
  }))
  on('ui.notify', (_, e) => {
    if (w.hasNoChannel) {
      return { value: { isSent: false as const, reason: 'no-channel' as const } }
    }

    w.notified.push({ at: w.now(), text: e.text })

    return { value: { isSent: true as const, channel: 'iterm2' as const } }
  })
  on('ui.toast', (_, e) => {
    w.toasts.push(e.text ?? '')
    w.toastMs.push(e.timeoutMs)

    return { value: undefined }
  })
  on('ui.view', (_, e) => {
    if (e.agentId !== undefined && w.unviewable.includes(e.agentId)) {
      return { value: { deny: 'no agent under that id' } }
    }

    w.views.push(e.agentId)

    return { value: {} }
  })
  on('prompt.read', () => ({ value: { text: w.draft, cursor: w.draft.length } }))
  on('prompt.fill', (_, e) => {
    if (!w.isPromptBusy) {
      w.draft = e.mode === 'append' ? w.draft + e.text : e.text
    }

    return { isFilled: !w.isPromptBusy, text: w.draft, cursor: w.draft.length }
  })
  on('prompt.submit', (_, e) => {
    w.submitted.push(e.text)

    return { text: e.text }
  })
  on('ui.log', (_, e) => {
    w.logs.push(e.text)

    return { value: undefined }
  })
  on('model.complete', (_, e) => {
    w.prompts.push({ at: w.now(), prompt: e.prompt })

    return { value: { isAnswered: true as const, text: w.reply, usage: USAGE } }
  })
  on('session.messages', () => ({ value: [] }))
  on('session.send', (_, e) => {
    w.messages.push({ to: e.to, text: e.text })

    return { isDelivered: true as const }
  })
  on('state.get', (_, e, next) => {
    if (e.plugin !== 'swarm-brief') {
      return next(e)
    }

    const at = store.get(e.key)

    return { value: at === undefined ? { value: undefined, version: 0 } : at }
  })
  on('state.set', (_, e, next) => {
    if (e.plugin !== 'swarm-brief') {
      return next(e)
    }

    const at = store.get(e.key)
    const version = at?.version ?? 0

    if (e.ifVersion !== undefined && e.ifVersion !== version) {
      return { value: { isSet: false as const, version } }
    }

    const value = JSON.parse(JSON.stringify(e.value)) as unknown

    store.set(e.key, { value, version: version + 1 })

    return { value: { isSet: true as const, version: version + 1 } }
  })

  return w
}

export type World = ReturnType<typeof world>

export async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
}

type SpawnOver = { isWorkflow?: boolean; run?: string; isResume?: boolean; info?: Partial<AgentInfo> }

/** Starts an agent the way the engine does, or wakes one: a spawn, then the list shows it. */
export async function spawn($: Engine, w: World, name: string, over: SpawnOver = {}): Promise<void> {
  w.spawnIds.push(idOf(name))
  await $.agent.spawn({
    tool_use_id: `spawn-${name}`,
    prompt: `Do the task of ${name} and report.`,
    description: `task of ${name}`,
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'test-model',
    background: true,
    fork: false,
    name,
    ...(over.isWorkflow === true ? { workflow: { runId: over.run ?? 'wf_1', agentIndex: 1 } } : {}),
    ...(over.isResume === true ? { resume: { agentId: idOf(name) } } : {}),
  })

  // No list ever shows a workflow's agent, and one that is woken is in it already.
  if (over.isWorkflow !== true && over.isResume !== true) {
    w.agents = [...w.agents, listed(name, { startTime: w.now(), ...over.info })]
  }
}

export function change(w: World, name: string, over: Partial<AgentInfo>): void {
  w.agents = w.agents.map(agent => (agent.id === idOf(name) ? { ...agent, ...over } : agent))
}

export async function answer(
  $: Engine,
  name: string,
  text: string,
  reason: 'answer' | 'aborted' | 'error' = 'answer',
): Promise<void> {
  await $.turn.complete({
    answer: text,
    durationMs: 5,
    isAborted: reason === 'aborted',
    turnId: `turn-${name}`,
    agentId: idOf(name),
    reason,
  })
}

export async function bash($: Engine, name: string, command: string) {
  return $.tool.call({ tool: 'Bash', command, agentId: idOf(name) })
}

export async function edit($: Engine, name: string, path: string) {
  return $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b', agentId: idOf(name) })
}

/** A permission question the engine puts to the person about an agent's call. */
export async function ask($: Engine, w: World, name: string, command: string, callId: string): Promise<void> {
  w.verdict = 'ask'
  await $.tool.check({
    tool: 'Bash',
    input: { command },
    tool_use_id: callId,
    agentId: idOf(name),
    approver: 'person',
  })
  w.verdict = 'allow'
}

/** Everything the pane says, top to bottom. */
export async function drawn($: Engine): Promise<string> {
  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  await ui.unmount()

  return texts.join('\n')
}

export async function pressCaughtUp($: Engine): Promise<void> {
  const ui = await $.ui.mount(PANE)

  await ui.press({ key: 'caught-up' })
  await ui.unmount()
}

/** What `/swarm-brief` answers. */
export async function swarm($: Engine, args = ''): Promise<string> {
  const out = await $.command.run({ command: 'swarm-brief', args, ...TYPED })

  return out.text ?? ''
}

/** The agents one request of the model describes. */
export function changedIn(prompt: string): string[] {
  const sent = JSON.parse(prompt) as { changed_agents: { agent: string }[] }

  return sent.changed_agents.map(one => one.agent)
}

/** What one load of the mod left behind, for the next load to find. */
export function copyStore(store: Store): Store {
  return new Map([...store].map(([key, at]) => [key, structuredCopy(at)]))
}

function structuredCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
