// The types every file of the mod shares, and the mod's `$.state` contract.
// Type-only: nothing here exists at run time.

// ---------------------------------------------------------------------------
// Limits: the shape of the one config block at the top of hooks/register.tsx
// ---------------------------------------------------------------------------

export type Limits = {
  /** Stalled: minutes with no activity, unless a tool call is still running. */
  stallMinutes: number
  /** Looping: the same tool call with the same input this many times. */
  loopSameCalls: number
  /** Looping: the same call failing this many times in a row. */
  loopFailStreak: number
  /** An unanswered permission ask counts as "needs you" after this many seconds. */
  needsYouAfterSeconds: number
  /** How long a popup stays, in seconds. */
  popupSeconds: number
  /** How long the row above the prompt tells of a problem, in minutes. An ask stays until it is answered. */
  alertMinutes: number
  /** The pane opens by itself once this many subagents are running. */
  autoOpenAgents: number
  /** The written part: at most one model call per this many seconds. */
  writeEverySeconds: number
  /** Counts start over when a swarm starts this long after the last one ended. */
  newSwarmAfterIdleMinutes: number
  /** How often the mod looks at the swarm, in seconds. */
  tickSeconds: number
  /** Characters of an agent's task sent to the model. */
  trimTask: number
  /** Characters of an agent's latest message sent to the model. */
  trimMessage: number
  /** Characters of an agent's final result sent to the model. */
  trimResult: number
  /** Most agents described in one model call. */
  maxAgentsPerWrite: number
  /** The model the written part uses: an alias or a full model id. */
  model: string
  /** Output cap for one written part, in tokens. */
  maxOutputTokens: number
  /** Give up on a model call after this many seconds. */
  modelTimeoutSeconds: number
}

// ---------------------------------------------------------------------------
// What the tracker keeps about each agent (in memory, rebuilt after a reload)
// ---------------------------------------------------------------------------

/** Where an agent stands. The engine's own words for it. */
export type AgentState =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'killed'

/** One tool call an agent made. */
export type Call = {
  /** The call's id (tool_use_id). */
  id: string
  tool: string
  /**
   * The tool plus what it was asked to do, in a stable spelling: equal means
   * "the same call". For a shell command that is the command alone, without
   * the commentary a model writes beside it.
   */
  sig: string
  /** A short, readable form for evidence lines: `npm test auth.spec`, `edit src/a.ts`. */
  summary: string
  /** What it is for in plain words, where that says more than `summary`. Never used as evidence. */
  about?: string
  startedAt: number
  /** Absent while the call is still running. */
  endedAt?: number
  /** Set when it ended: true when it errored or was refused. */
  failed?: boolean
  /** The absolute path this call edits, for Edit, Write and NotebookEdit. */
  edits?: string
  /**
   * What came back, as a short fingerprint: equal means "the same result".
   * Absent while the call runs, and where the result is not known.
   */
  result?: string
  /**
   * What it means for the calls after it, where that is more than nothing.
   * `waits`: it passes the time, or looks at something that runs elsewhere.
   * `acts`: a command made for the first time that may have changed something.
   * `outdated`: another agent edited a file since, so its result may not hold.
   */
  effect?: 'waits' | 'acts' | 'outdated'
}

/** Something an agent is waiting on the person for. */
export type Ask = {
  /** The id of the tool call that asks (tool_use_id). */
  id: string
  /** Plain words: `wants to run git push`, `asks "Drop the table?"`. */
  what: string
  /** The same with nothing left out, where `what` had to be cut. */
  full?: string
  /** When the ask opened, or when auto mode's own check of it ended. */
  since: number
  /** True while auto mode checks the call by itself: nobody is asked yet. */
  isBeingChecked?: boolean
  /** True for one kept across a reload, whose own end may have been missed. */
  isRestored?: boolean
}

export type Agent = {
  id: string
  /** The name it was spawned under, when it has one. */
  name?: string
  /** Its task in a few words. */
  description: string
  /** The agent type it was spawned as (general-purpose, Explore, ...). */
  type: string
  parentId?: string
  /** The folder it works in: its own worktree, else the session's. */
  cwd?: string
  /** The full task text, when the spawn was heard. */
  prompt?: string
  /** False for an agent known only from events, which is how workflow agents appear. */
  isListed: boolean
  isWorkflow: boolean
  /** The workflow run that started it, when one did. */
  run?: string
  state: AgentState
  startedAt: number
  /**
   * When the mod first learned of it, for an agent it did not hear being
   * spawned (one met in the engine's list, or kept across a reload). Such an
   * agent is only called stalled once it has been seen doing something after
   * this: what it did before the mod met it is no ground for a verdict.
   */
  metAt?: number
  /**
   * True while its loop runs where the mod hears nothing: a teammate in a
   * terminal pane of its own. It is counted and never judged.
   */
  isUnseen?: boolean
  /** Set once it has ended (completed, failed or killed): when, as near as is known. */
  endedAt?: number
  /**
   * When the mod learned of the end, set only where that was well after the
   * end itself: an agent that fell silent and was given up on.
   */
  endSeenAt?: number
  /** When its latest turn was heard to end. Gone once it is seen at work again. */
  turnEndedAt?: number
  /** How many times it was woken for new work. */
  turn?: number
  /** How the turn before this one ended, for a teammate that is only woken to be dismissed. */
  lastTurn?: { endedAt: number; answer?: string; endReason?: Agent['endReason'] }
  /** True once it has agreed to be shut down: its end is no "stopped early". */
  isDismissed?: boolean
  /** The last time it did anything the mod can see. */
  lastActivityAt: number
  tokenCount: number
  /** Its progress summary from the engine, when it has one. */
  label?: string
  /** The latest thing it was seen to do, in a few words, and when it began. */
  doing?: { what: string; at: number }
  /** Tool calls in flight, oldest first. */
  running: Call[]
  /** Finished tool calls, oldest first, bounded. */
  recent: Call[]
  /** Absolute path to the time of its last successful edit by this agent. */
  edited: Record<string, number>
  /** Open asks, oldest first. */
  asks: Ask[]
  /** The final text of its latest turn. Gone once it is seen at work again. */
  answer?: string
  /** The result it handed in as data, in words. It is the answer of a turn that ends without a text. */
  handedIn?: string
  /** Why its latest turn ended. Gone once it is seen at work again. */
  endReason?: 'answer' | 'aborted' | 'refusal' | 'error'
  /** Which swarm it belongs to (see Tracker.swarm). */
  swarm: number
}

/** What the tracker reads of one `$.agent.list()` entry. */
export type Listed = {
  id: string
  name?: string
  description: string
  type: string
  status: AgentState
  parentId?: string
  cwd: string
  label: string
  startTime: number
  tokenCount: number
  /** `lastRequest.at`: when its latest model request was sent. */
  lastRequestAt?: number
  /** True when the engine runs no loop for it here (a teammate in a pane of its own). */
  isUnseen?: boolean
}

/** What the tracker reads of one `agent.spawn` event and its answer. */
export type SpawnNote = {
  agentId: string
  description: string
  type: string
  prompt: string
  name?: string
  parentId?: string
  cwd?: string
  isWorkflow: boolean
  /** The workflow run that starts it, when one does. */
  run?: string
  /** True when the spawn wakes an agent that had ended. */
  isResume: boolean
}

/** What the tracker reads of one tool call as it starts. */
export type CallNote = {
  id: string
  tool: string
  /** The tool's own arguments (no reserved keys). */
  input: Record<string, unknown>
}

/** What the tracker reads of one `turn.complete` of an agent. */
export type TurnEndNote = {
  answer: string
  reason: 'answer' | 'aborted' | 'refusal' | 'error'
}

export type Tracker = {
  agents: Map<string, Agent>
  /** The current swarm's number. Counts cover this swarm alone. */
  swarm: number
  /** When the current swarm's last agent ended, or null while one is active. */
  swarmEndedAt: number | null
}

// ---------------------------------------------------------------------------
// Problem checks
// ---------------------------------------------------------------------------

export type ProblemKind = 'failed' | 'stopped' | 'stalled' | 'looping' | 'clashing'

export type Problem = {
  /**
   * Stable for one problem, so it is notified once, and different for the next
   * one of its kind: `stalled:<agent id>:<when it fell silent>`.
   */
  key: string
  kind: ProblemKind
  /** The agents involved, sorted. */
  agentIds: string[]
  /** Plain words with the proof, naming no agent: `quiet for 7m with no tool running`. */
  evidence: string
}

// ---------------------------------------------------------------------------
// The written part (one small-model call for the whole swarm)
// ---------------------------------------------------------------------------

export type Finding = {
  /** The finished agents this finding is about. */
  agentIds: string[]
  text: string
  /** What there is to know beyond `text`, in a sentence or two. Absent in one an earlier version kept. */
  detail?: string
  /** True when it reports a problem that is not dealt with yet. Absent in one an earlier version kept. */
  isOpen?: boolean
  /** True when this work dealt with what was reported earlier on the same part. */
  isFix?: boolean
}

export type Written = {
  /** When the model wrote it. */
  at: number
  /** The summary of the whole swarm, in a sentence or two. */
  read: string
  findings: Finding[]
  /** The counts as they stood then. */
  counts: string
  /** Which parts needed a look then, and whether any agent ran. Once it differs, the summary may be wrong. */
  mark?: string
}

export type Tokens = { calls: number; input: number; output: number }

// ---------------------------------------------------------------------------
// What `$.state` holds for the mod (survives a hot reload)
// ---------------------------------------------------------------------------

/** What the mark at the start of a row says: waits on you or still open, wrong, done, at work, stopped on purpose. */
export type Mark = 'needs' | 'wrong' | 'done' | 'working' | 'stopped'

/** One agent in the story of a part. */
export type Step = {
  /** The agent's id, by which an opened step finds what it says. Never shown. */
  id: string
  mark: Mark
  /** `attack 2`, or the agent's name where it has no step. */
  who: string
  text: string
  /** True when opening it says more than `text`. */
  hasMore: boolean
  /**
   * For an agent the person may want to act on: whether they can go and talk to
   * it, or only take it up in the main chat (a workflow's agent, or one that is gone).
   */
  go?: 'agent' | 'chat'
}

/** One part of the project: the agents that work on the same thing, as one row. */
export type Part = {
  /** Stable while the part lives. Never shown. */
  key: string
  mark: Mark
  name: string
  /** The name in full, where `name` had to be cut. */
  fullName?: string
  text: string
  /** What the row says once it is opened, where `text` had to be cut or only hints at more. */
  full?: string
  /** True when an agent of it finished since the person last looked. */
  isNew: boolean
  /** Its agents, in the order they started. */
  steps: Step[]
  /** The one of them that `text` is about, where the part needs a look. */
  lead?: string
}

/** What the row above the prompt tells of, until it is over, opened or dismissed. */
export type Alert = {
  /** The key it was announced by (see Memo.notified). */
  key: string
  agentId: string
  who: string
  /** What follows the name: `needs you: wants to run git push`. */
  text: string
  isAsk: boolean
  /** A workflow's agent cannot be put on screen, so its details are shown instead. */
  isWorkflow: boolean
  /** When it leaves by itself. Null for an ask. */
  until: number | null
}

/** Everything the pane draws, already in words. */
export type Brief = {
  /** False before any subagent has been seen. */
  hasAgents: boolean
  /** True once every agent has ended: the pane then sums up instead of keeping watch. */
  isOver: boolean
  /** `103 agents on 17 parts`, or `Swarm finished in 14m` */
  title: string
  /** `87 done, 7 working, 2 need you` */
  counts: string
  /** How many agents of each kind the strip of blocks shows. */
  strip: Record<Mark, number>
  /** The swarm as a whole, in a sentence or two. */
  summary: string
  /** Parts where a problem is still open. */
  look: Part[]
  progress: Part[]
  /** `3 working fine  longest: search, 9m`: what stands for the parts in progress until they are opened. */
  healthy: string
  /** Parts whose work somebody called off, with no problem open that is known of. */
  stopped: Part[]
  /** Everything else, with what is new since the person last looked first. */
  settled: Part[]
  /** Problems of earlier swarms that nobody dealt with. Left out when there are none. */
  earlier?: Part[]
  /** Set when the last model call failed: how old the written part is, and why. */
  stale: string | null
  /** The brief's own running token use, or null before the first call. */
  footer: string | null
}

/** The mod's bookkeeping that must outlive a reload. */
export type Memo = {
  /** "Since you last looked" is measured from here. */
  since: number
  /** The last time the person ran /swarm-brief or pressed Caught up. */
  lookedAt: number
  /** The last time they pressed Caught up: what had ended by then is dealt with. */
  caughtUpAt?: number
  /**
   * The last time they closed the pane: what had finished by then has been
   * seen, and is left out from then on unless it still needs a look.
   */
  clearedAt?: number
  /** Keys of the problems and asks already notified, oldest first, bounded. */
  notified: string[]
  tokens: Tokens
  written: Written | null
  /**
   * What the swarm looked like when `written` was made, in the spelling of
   * `swarmSignature`. Null before the first one.
   */
  writtenFor: string | null
  /**
   * What the model was last told of each agent: its `fingerprint` then, by
   * agent id. A finished agent whose fingerprint differs is still owed to the
   * model, and a finding about it is out of date.
   */
  told: Record<string, string>
  /**
   * The swarm whose one final brief has been made, by the moment that swarm
   * ended (`Tracker.swarmEndedAt`). Null before the first one.
   */
  finalFor: number | null
  /** The last model call's failure, cleared by the next success. */
  writeError: { at: number; why: string } | null
}

/** What is kept of an agent that has ended. */
export type PastAgent = {
  id: string
  name?: string
  description: string
  type: string
  state: 'completed' | 'failed' | 'killed'
  startedAt: number
  endedAt: number
  /** Set for one that fell silent and was given up on: when the mod took it as stopped. */
  endSeenAt?: number
  /** The start of its final text. */
  answer?: string
  endReason?: 'answer' | 'aborted' | 'refusal' | 'error'
  swarm: number
  isWorkflow: boolean
  run?: string
}

/**
 * What is kept of an agent that has not ended: who it is and what only an
 * event could tell (its open asks, its last turn's answer), since a reload
 * hears none of the events that came before it.
 */
export type PastActive = {
  id: string
  name?: string
  description: string
  type: string
  parentId?: string
  cwd?: string
  /** The start of its task text. */
  prompt?: string
  isListed: boolean
  isWorkflow: boolean
  run?: string
  startedAt: number
  swarm: number
  asks: Ask[]
  turnEndedAt?: number
  /** The start of its latest turn's final text. */
  answer?: string
  endReason?: 'answer' | 'aborted' | 'refusal' | 'error'
}

/**
 * The agents that have ended, a little about the ones that have not, and
 * where the swarm count stands. The tracker lives in memory and the engine
 * drops a finished agent from its list after a while, so without this a
 * reload of the mod would forget them.
 */
export type Past = {
  swarm: number
  swarmEndedAt: number | null
  agents: PastAgent[]
  active: PastActive[]
  /** The swarm the pane was last opened for, so one the person closed stays closed. */
  paneOpenedFor: number
}

declare module 'claude-code' {
  interface PluginState {
    'swarm-brief': {
      brief: Shaped<Brief>
      memo: Shaped<Memo>
      past: Shaped<Past>
      /** The keys of the lines the person opened by a click. */
      open: Shaped<string[]>
      alerts: Shaped<Alert[]>
    }
  }
}
