import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

import type { Agent, Brief, Limits, Listed, Memo, Past, Problem } from '../types'

import { isEnded, nameAgents, openAsks } from './agents'
import { KIND_WORDS, briefText, buildBrief } from './brief'
import { findProblems } from './checks'
import { agentCard, askText, findAgent, listNames, parseCommand, splitAsk } from './commands'
import { drawPane } from './pane'
import { pastOf, restorePast } from './past'
import { clean } from './text'
import {
  activeCount,
  createTracker,
  noteAsk,
  noteCallAllowed,
  noteCallEnd,
  noteCallStart,
  noteSpawn,
  noteTurnEnd,
  syncList,
} from './tracker'
import {
  REPLY_SCHEMA,
  addUsage,
  buildRequest,
  decideWrite,
  parseReply,
  pickChanges,
  swarmSignature,
} from './written'

// ===========================================================================
// CONFIG: every limit the mod uses, in one place.
// Change a number and save. A mod loaded from its folder reloads by itself;
// an installed one picks it up at /reload-plugins.
// ===========================================================================
const LIMITS: Limits = {
  // Problem checks
  stallMinutes: 5, // Stalled: no activity for this long, unless a tool call is still running
  loopSameCalls: 4, // Looping: the same tool call with the same input this many times
  loopFailStreak: 3, // Looping: the same call failing this many times in a row
  needsYouAfterSeconds: 10, // A permission ask counts as "needs you" once it has waited this long

  // The pane
  autoOpenAgents: 4, // The pane opens by itself once this many subagents are running
  newSwarmAfterIdleMinutes: 30, // Counts start over when a swarm starts this long after the last one ended
  tickSeconds: 5, // How often the mod looks at the swarm

  // The written part: one small-model call for the whole swarm
  model: 'haiku',
  writeEverySeconds: 60, // At most one call per this many seconds
  maxAgentsPerWrite: 12, // Most agents described in one call
  trimTask: 200, // Characters of each agent's task that are sent
  trimMessage: 400, // Characters of each agent's latest message that are sent
  trimResult: 1200, // Characters of each agent's final result that are sent
  maxOutputTokens: 2000, // A cap, not a target: a small model may think before it answers
  modelTimeoutSeconds: 45,
}

const PANE = 'swarm-brief'
const TITLE = 'Swarm brief'
// The size asked for: columns when the pane docks beside the transcript, rows
// when it sits above the prompt. The person's own resizing wins.
const PANE_COLUMNS = 60
const PANE_ROWS = 18

// Tool calls are watched to see what each agent is doing. A hook that may
// match a tool keeps a web fetch or a web search from moving to the
// background, so those two tools are left alone: the mod must not change how
// anything runs.
const WATCHED = /^(?!(?:WebFetch|WebSearch)$)/
// A loop that has an id is a subagent's. The main conversation's has none, so
// its calls never reach these hooks.
const IN_AN_AGENT = /./

// The keys a tool call carries beside the tool's own arguments.
const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])

// With nothing running, the list of agents is read every sixth look only.
const QUIET_LIST_EVERY = 6
// A person's Stop explains the agents that end right after it.
const STOP_EXPLAINS_MS = 15_000
// After this many failed looks in a row the mod stops its own timer.
const MAX_FAILURES = 5
// A look or a written part still unfinished after this many ticks of the timer
// (three minutes' worth) is given up on, so one call that never answers
// cannot stop the mod for good.
const GIVE_UP_TICKS = Math.ceil(180 / LIMITS.tickSeconds)

const EMPTY_BRIEF: Brief = {
  hasAgents: false,
  counts: '',
  needs: [],
  moreNeeds: 0,
  problems: [],
  moreProblems: 0,
  sinceTitle: '',
  since: [],
  moreSince: 0,
  read: null,
  stale: null,
  footer: null,
}

const EMPTY_MEMO: Memo = {
  since: 0,
  lookedAt: 0,
  notified: [],
  tokens: { calls: 0, input: 0, output: 0 },
  written: null,
  writtenFor: null,
  writeError: null,
}

const EMPTY_PAST: Past = { swarm: 1, swarmEndedAt: null, agents: [] }

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const briefAtom = atom({ plugin: 'swarm-brief', key: 'brief' } as const, EMPTY_BRIEF, {
  shape: 'brief-1',
})
const memoAtom = atom({ plugin: 'swarm-brief', key: 'memo' } as const, EMPTY_MEMO, {
  shape: 'memo-1',
})
const pastAtom = atom({ plugin: 'swarm-brief', key: 'past' } as const, EMPTY_PAST, {
  shape: 'past-1',
})

// ---------------------------------------------------------------------------
// What the module holds between events. A reload starts these over; the memo
// and the drawn brief come back from `$.state`, the agents from the list.
// ---------------------------------------------------------------------------

const tracker = createTracker()
let memo: Memo = EMPTY_MEMO

// The clock, kept so the tool hooks need no call of their own to read it.
let clockAt = 0
let perfAt = 0

let timer: { cancel: () => void } | undefined
let ticks = 0
let looking: Promise<void> | undefined
let lookingSince = 0
let quietLooks = 0
let failures = 0
let isListDue = true
let published = ''
let remembered = ''
let logged = new Set<string>()

// The pane
let openedForSwarm = 0
let mayBeUndrawn = false
let isPaneDrawn = false
let stoppedAt = 0

// The written part
let isWriting = false
let writingSince = 0
let isFinalOwed = false
let lastWriteAt = 0
// A swarm in which nothing has happened yet. The written part starts out as
// "made for" this, so the first call waits for a real change.
const NOTHING_YET = swarmSignature({ agents: [], problems: [], limits: LIMITS, now: 0 })
let sent: Record<string, string> = {}
let tokensAtLastRead: Record<string, number> = {}
let latestSeen: Record<string, string> = {}

/** What the swarm looked like when the written part was made. */
function writtenFor(): string {
  // `?? ` also covers a memo stored before this field existed.
  return memo.writtenFor ?? NOTHING_YET
}

function nowMs(): number {
  return clockAt + (performance.now() - perfAt)
}

async function syncClock($: EngineInterface): Promise<number> {
  clockAt = await $.clock.now()
  perfAt = performance.now()

  return clockAt
}

/** Says an internal failure once per place, in a dim transcript line the model never reads. */
function report($: EngineInterface, where: string, error: unknown): void {
  if (logged.has(where)) {
    return
  }

  logged.add(where)

  try {
    const why = error instanceof Error ? error.message : String(error)

    $.ui.log(`swarm-brief: ${where} failed (${clean(why, 120)}). The session is not affected.`)
  } catch {
    // Nothing more to try: the mod must never get in the session's way.
  }
}

function toListed(info: AgentInfo): Listed {
  return {
    id: info.id,
    name: info.name,
    description: info.description,
    type: info.type,
    status: info.status,
    parentId: info.parentId,
    cwd: info.cwd,
    label: info.label,
    startTime: info.startTime,
    tokenCount: info.tokenCount,
    lastRequestAt: info.lastRequest?.at,
  }
}

/** A tool call's own arguments, without the keys the engine adds beside them. */
function inputOf(e: object): Record<string, unknown> {
  const input: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(e)) {
    if (!RESERVED.has(key)) {
      input[key] = value
    }
  }

  return input
}

function allAgents(): Agent[] {
  return [...tracker.agents.values()]
}

/** A failed or stopped agent is news until the person has looked past it. */
function isNews(problem: Problem): boolean {
  if (problem.kind !== 'failed' && problem.kind !== 'stopped') {
    return true
  }

  const agent = tracker.agents.get(problem.agentIds[0] ?? '')

  return agent?.endedAt !== undefined && agent.endedAt >= memo.since
}

// ---------------------------------------------------------------------------
// State that outlives a reload
// ---------------------------------------------------------------------------

async function loadMemo($: EngineInterface): Promise<void> {
  const stored = await read($, memoAtom)
  const now = await syncClock($)

  // The first load of a session: "since you last looked" starts now.
  memo = stored.since === 0 ? { ...stored, since: now, lookedAt: now } : stored

  if (stored.since === 0) {
    await saveMemo($)
  }

  // After a reload: the agents that had ended come back, and what the pane
  // shows now is known, so it is only redrawn when the brief really differs.
  const past = await read($, pastAtom)

  restorePast(tracker, past)
  remembered = JSON.stringify(past)
  published = JSON.stringify(await read($, briefAtom))
}

/** Keeps the ended agents where a reload of the mod can find them again. */
async function savePast($: EngineInterface): Promise<void> {
  const past = pastOf(tracker)
  const spelled = JSON.stringify(past)

  if (spelled !== remembered) {
    remembered = spelled
    await update($, pastAtom, () => past)
  }
}

async function saveMemo($: EngineInterface): Promise<void> {
  const value = memo

  await update($, memoAtom, () => value)
}

/** Builds the brief from what is known now and redraws the pane when it changed. */
async function publish($: EngineInterface, agents: Agent[], problems: Problem[], now: number): Promise<Brief> {
  // With no agent at all the brief is one fixed value, so nothing is rewritten as time passes.
  const brief =
    agents.length === 0
      ? EMPTY_BRIEF
      : buildBrief({
          agents,
          swarm: tracker.swarm,
          problems,
          memo,
          limits: LIMITS,
          now,
          isWrittenCurrent: swarmSignature({ agents, problems, limits: LIMITS, now }) === writtenFor(),
        })
  const spelled = JSON.stringify(brief)

  if (spelled !== published) {
    published = spelled

    try {
      await update($, briefAtom, () => brief)
    } catch (error) {
      published = ''
      throw error
    }
  }

  return brief
}

// ---------------------------------------------------------------------------
// The look: every few seconds, read the swarm and act on what changed
// ---------------------------------------------------------------------------

function look($: EngineInterface, mayWrite: boolean): Promise<void> {
  // One look at a time: a second caller waits on the one under way.
  if (looking !== undefined && ticks - lookingSince < GIVE_UP_TICKS) {
    return looking
  }

  const started: Promise<void> = lookOnce($, mayWrite).finally(() => {
    if (looking === started) {
      looking = undefined
    }
  })

  looking = started
  lookingSince = ticks

  return started
}

async function lookOnce($: EngineInterface, mayWrite: boolean): Promise<void> {
  try {
    const now = await syncClock($)
    const isBusy = activeCount(tracker) > 0

    if (memo.since === 0) {
      // What it remembered could not be read: start counting from now.
      memo = { ...memo, since: now, lookedAt: now }
    }

    quietLooks = isBusy || isListDue ? 0 : quietLooks + 1

    if (quietLooks % QUIET_LIST_EVERY === 0) {
      isListDue = false
      syncList(tracker, (await $.agent.list()).filter(info => info != null).map(toListed), LIMITS, now)
    }

    const agents = allAgents()

    if (agents.length === 0) {
      // Nothing to watch. The pane is only touched if it still shows an old brief.
      await publish($, agents, [], now)
      failures = 0

      return
    }

    const problems = findProblems(agents, LIMITS, now)
    const isPaneOpen = await tendPane($)

    await notify($, agents, problems, now)
    await savePast($)
    await publish($, agents, problems, now)

    if (mayWrite) {
      // Not awaited: a model call takes seconds and the pane keeps up meanwhile.
      void write($, agents, problems, isPaneOpen, now)
    }

    failures = 0
  } catch (error) {
    failures += 1
    report($, 'reading the swarm', error)

    if (failures >= MAX_FAILURES && timer !== undefined) {
      timer.cancel()
      timer = undefined
      report($, 'the mod (it paused itself; /swarm starts it again)', error)
    }
  }
}

function arm($: EngineInterface): void {
  timer?.cancel()
  failures = 0
  timer = $.clock.every(LIMITS.tickSeconds * 1000, () => {
    ticks += 1
    void look($, true)
  })
}

// ---------------------------------------------------------------------------
// The pane: open it by itself for a real swarm, and say whether it shows
// ---------------------------------------------------------------------------

/** Opens the pane for a swarm that grew large, and answers whether the pane is drawn now. */
async function tendPane($: EngineInterface): Promise<boolean> {
  const active = activeCount(tracker)

  if (active >= LIMITS.autoOpenAgents && openedForSwarm !== tracker.swarm) {
    // Once per swarm: a pane the person closed stays closed. Opened from a
    // timer it is unasked, so the engine itself holds it back on a terminal
    // that is too narrow and shows it once there is room.
    openedForSwarm = tracker.swarm

    const opened = await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })

    mayBeUndrawn = !opened.isPlaced
  }

  // With nothing running the answer only matters while a final brief is owed
  // or a pane waits undrawn, and then a look in six is often enough.
  const isAsked = active > 0 || ((isFinalOwed || mayBeUndrawn) && quietLooks % QUIET_LIST_EVERY === 0)

  if (!isAsked) {
    return isPaneDrawn
  }

  const mine = (await $.ui.panes()).find(pane => pane.id === PANE)

  // Drawn, and not a tab behind another pane: only then can anybody read it.
  isPaneDrawn = mine?.isPlaced === true && mine.isShown

  if (mayBeUndrawn && active === 0) {
    mayBeUndrawn = false

    // It never fitted: do not let it appear after the swarm is over.
    if (mine !== undefined && !mine.isPlaced) {
      await $.ui.close({ id: PANE })
    }
  }

  return isPaneDrawn
}

// ---------------------------------------------------------------------------
// One notification when an agent starts needing the person or first looks wrong
// ---------------------------------------------------------------------------

async function notify($: EngineInterface, agents: Agent[], problems: Problem[], now: number): Promise<void> {
  const names = nameAgents(agents)
  const found: { key: string; text: string; isStop: boolean }[] = []

  for (const agent of agents) {
    for (const ask of openAsks(agent, LIMITS, now)) {
      found.push({
        key: `ask:${agent.id}:${ask.id}`,
        text: `${names.get(agent.id) ?? 'An agent'} needs you: ${ask.what}`,
        isStop: false,
      })
    }
  }

  for (const problem of problems) {
    if (isNews(problem)) {
      const who = problem.agentIds
        .map(id => names.get(id) ?? 'an agent')
        .sort()
        .join(' + ')

      found.push({
        key: problem.key,
        text: `${who}: ${KIND_WORDS[problem.kind]}, ${problem.evidence}`,
        isStop: problem.kind === 'stopped',
      })
    }
  }

  const fresh = found.filter(item => !memo.notified.includes(item.key))

  if (fresh.length === 0) {
    return
  }

  // Remembered before anything is shown, so nothing below can repeat one.
  memo = { ...memo, notified: [...memo.notified, ...fresh.map(item => item.key)].slice(-400) }
  await saveMemo($)

  // Agents that stop right after the person pressed Stop are no news to them.
  const isOwnStop = now - stoppedAt < STOP_EXPLAINS_MS
  const worth = fresh.filter(item => !(item.isStop && isOwnStop))

  if (worth.length === 0) {
    return
  }

  const more = worth.length > 3 ? ` (+${worth.length - 3} more)` : ''
  const text = clean(`${worth.slice(0, 3).map(item => item.text).join(' | ')}${more}`, 400)
  let isShown = false

  try {
    const result = await $.ui.notify(text, { title: TITLE })

    // A bell alone carries no words.
    isShown = result.isSent && result.channel !== 'terminal_bell'
  } catch {
    isShown = false
  }

  if (!isShown) {
    $.ui.toast(text)
  }
}

// ---------------------------------------------------------------------------
// The written part: one small-model call for the whole swarm
// ---------------------------------------------------------------------------

/** The latest thing an agent said, read only for agents that moved since the last read. */
async function readLatest($: EngineInterface, agents: Agent[]): Promise<Record<string, string>> {
  const moved = agents
    .filter(agent => agent.isListed && !isEnded(agent) && tokensAtLastRead[agent.id] !== agent.tokenCount)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, LIMITS.maxAgentsPerWrite)

  await Promise.all(
    moved.map(async agent => {
      try {
        const rows = await $.session.messages({ agentId: agent.id, last: 4 })

        tokensAtLastRead[agent.id] = agent.tokenCount

        if (!Array.isArray(rows)) {
          return
        }

        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const row = rows[i]

          if (row !== undefined && row.role === 'assistant' && row.text.trim() !== '') {
            // Kept short: it is only ever sent or shown cut to a few hundred characters.
            latestSeen[agent.id] = row.text.slice(0, 2000)

            return
          }
        }
      } catch {
        // No transcript to read (a workflow's agent, say): its label stands in.
      }
    }),
  )

  return latestSeen
}

async function write(
  $: EngineInterface,
  agents: Agent[],
  problems: Problem[],
  isPaneOpen: boolean,
  now: number,
): Promise<void> {
  if (isWriting && ticks - writingSince < GIVE_UP_TICKS) {
    return
  }

  let signature = ''

  // Deciding costs nothing and calls nothing. It is guarded all the same:
  // this runs unawaited, where a throw would have nowhere to go.
  try {
    const active = activeCount(tracker)

    if (active > 0) {
      isFinalOwed = true
    }

    signature = swarmSignature({ agents, problems, limits: LIMITS, now })

    const decision = decideWrite({
      now,
      lastWriteAt,
      isDirty: signature !== writtenFor(),
      activeCount: active,
      isFinalOwed,
      isPaneOpen,
      limits: LIMITS,
    })

    if (decision === 'wait') {
      return
    }

    if (decision === 'final') {
      // The one final brief for this swarm, whatever becomes of it.
      isFinalOwed = false
    }
  } catch (error) {
    report($, 'deciding on the written part', error)

    return
  }

  isWriting = true
  writingSince = ticks
  lastWriteAt = now

  try {
    const names = nameAgents(agents)
    const ids = new Map([...names].map(([id, name]) => [name, id] as const))
    const latest = await readLatest($, agents)
    const picked = pickChanges({ agents, names, sent, latest, limits: LIMITS, now })
    const brief = buildBrief({ agents, swarm: tracker.swarm, problems, memo, limits: LIMITS, now })
    const finished = agents.filter(
      agent => agent.state === 'completed' && agent.endedAt !== undefined && agent.endedAt >= memo.since,
    )
    const finishedIds = new Set(finished.map(agent => agent.id))
    // The model starts from its earlier findings for the agents still listed.
    const previous =
      memo.written === null
        ? null
        : {
            ...memo.written,
            findings: memo.written.findings
              .map(finding => ({ ...finding, agentIds: finding.agentIds.filter(id => finishedIds.has(id)) }))
              .filter(finding => finding.agentIds.length > 0),
          }
    const request = buildRequest({
      counts: brief.counts,
      needs: brief.needs,
      problems: brief.problems,
      finished: finished.map(agent => names.get(agent.id) ?? '').filter(name => name !== ''),
      previous,
      names,
      changes: picked.changes,
      skipped: picked.skipped,
    })
    const answer = await $.model.complete({
      model: LIMITS.model,
      system: request.system,
      prompt: request.prompt,
      schema: REPLY_SCHEMA,
      // The cheapest setting the model has: this is a summary, not a judgment.
      effort: 'low',
      maxTokens: LIMITS.maxOutputTokens,
      timeoutMs: LIMITS.modelTimeoutSeconds * 1000,
    })
    const at = nowMs()
    const parsed = answer.isAnswered ? parseReply(answer.text, ids) : null

    memo = { ...memo, tokens: addUsage(memo.tokens, answer.usage) }

    if (parsed !== null) {
      // A finding the model left out this time still stands for a finished agent.
      const covered = new Set(parsed.findings.flatMap(finding => finding.agentIds))
      const kept = (previous?.findings ?? [])
        .map(finding => ({ ...finding, agentIds: finding.agentIds.filter(id => !covered.has(id)) }))
        .filter(finding => finding.agentIds.length > 0)

      memo = {
        ...memo,
        written: { at, read: parsed.read, findings: [...parsed.findings, ...kept] },
        // Agents the cap left out are told of in the next call, so this one is not the last word.
        writtenFor: picked.skipped > 0 ? null : signature,
        writeError: null,
      }
      sent = { ...sent, ...picked.prints }
    } else {
      memo = { ...memo, writeError: { at, why: whyFailed(answer) } }
    }
  } catch (error) {
    // The engine refused to send it (a blocked model, say), or another mod did.
    memo = { ...memo, writeError: { at: nowMs(), why: 'the request was refused' } }
    report($, 'the written part', error)
  } finally {
    isWriting = false
    forgetGone()
  }

  try {
    await saveMemo($)
    await publish($, allAgents(), findProblems(allAgents(), LIMITS, nowMs()), nowMs())
  } catch (error) {
    report($, 'showing the written part', error)
  }
}

/** Drops what was kept for agents the tracker no longer holds, so nothing grows for ever. */
function forgetGone(): void {
  for (const kept of [sent, tokensAtLastRead, latestSeen]) {
    for (const id of Object.keys(kept)) {
      if (!tracker.agents.has(id)) {
        delete kept[id]
      }
    }
  }
}

function whyFailed(answer: { isAnswered: boolean; reason?: string; error?: string; status?: number | null }): string {
  if (answer.isAnswered) {
    return 'the reply could not be read'
  }

  if (answer.reason === 'api-error') {
    return clean(`${answer.error ?? 'error'}${answer.status == null ? '' : ` ${answer.status}`}`, 40).replace(/_/g, ' ')
  }

  return answer.reason === 'aborted' ? 'timed out' : 'empty reply'
}

// ---------------------------------------------------------------------------
// /swarm, /swarm <agent name>, /swarm ask <agent name> <message>
// (Claude Code ships a /brief of its own and refuses that name to a mod.)
// ---------------------------------------------------------------------------

/** A command's lines, kept as lines where the row is drawn as Markdown. */
function asRow(text: string): string {
  return text.split('\n').join('  \n')
}

function named(agents: Agent[]): { id: string; name: string }[] {
  const names = nameAgents(agents)

  // The current swarm first, so a short name finds a live agent before an old one.
  return [...agents]
    .sort((a, b) => b.swarm - a.swarm || a.startedAt - b.startedAt)
    .map(agent => ({ id: agent.id, name: names.get(agent.id) ?? '' }))
    .filter(entry => entry.name !== '')
}

async function openBrief($: EngineInterface): Promise<string> {
  // First, while this still answers the person's own command: asked for, the
  // pane is placed at any width.
  const opened = await $.ui.open({ id: PANE, title: TITLE, columns: PANE_COLUMNS, rows: PANE_ROWS })

  openedForSwarm = tracker.swarm

  if (timer === undefined) {
    arm($)
  }

  const now = await syncClock($)

  // What finished since the previous look shows now, and this look is the
  // mark the next one starts from.
  memo = { ...memo, since: memo.lookedAt === 0 ? now : memo.lookedAt, lookedAt: now }
  await saveMemo($)

  isListDue = true
  await look($, false)

  const agents = allAgents()
  const brief = await publish($, agents, findProblems(agents, LIMITS, now), now)

  if (!brief.hasAgents) {
    return 'No subagents yet. The brief fills in when agents start.'
  }

  return opened.isPlaced ? brief.counts : briefText(brief)
}

async function showAgent($: EngineInterface, query: string): Promise<string> {
  isListDue = true
  await look($, false)

  const now = nowMs()
  const agents = allAgents()
  const found = findAgent(query, named(agents))

  if (found.kind === 'none') {
    return `No agent matches "${clean(query, 60)}". Agents: ${listNames(named(agents), 8)}.`
  }

  if (found.kind === 'many') {
    return `Several agents match "${clean(query, 60)}": ${found.names.slice(0, 8).join(', ')}. Type more of the name.`
  }

  const agent = tracker.agents.get(found.id)

  if (agent === undefined) {
    return `No agent matches "${clean(query, 60)}".`
  }

  const latest = (await readLatest($, [agent]))[agent.id] ?? null
  const finding = memo.written?.findings.find(entry => entry.agentIds.includes(agent.id))?.text ?? null

  return agentCard({
    agent,
    name: found.name,
    problems: findProblems(agents, LIMITS, now),
    finding,
    latest,
    limits: LIMITS,
    now,
  })
}

async function askAgent($: EngineInterface, rest: string): Promise<string> {
  isListDue = true
  await look($, false)

  const agents = allAgents()
  const found = splitAsk(rest, named(agents))

  if (found.kind === 'none') {
    return `No agent matches that. Use /swarm ask <agent name> <message>. Agents: ${listNames(named(agents), 8)}.`
  }

  if (found.kind === 'many') {
    return `Several agents match: ${found.names.slice(0, 8).join(', ')}. Type more of the name. Nothing was sent.`
  }

  if (found.rest.trim() === '') {
    return `Add a message: /swarm ask ${found.name} <message>. Nothing was sent.`
  }

  const agent = tracker.agents.get(found.id)
  const wasEnded = agent !== undefined && isEnded(agent)
  const result = await $.session.send({ to: { agentId: found.id }, text: askText(found.rest) })

  if (!result.isDelivered) {
    return `Could not send to ${found.name}: ${clean(result.reason, 160)}.`
  }

  isListDue = true

  return wasEnded
    ? `Sent to ${found.name}. It had already finished, so this wakes it up again.`
    : `Sent to ${found.name}. It reads the message at its next step.`
}

async function caughtUp($: EngineInterface): Promise<void> {
  try {
    const now = await syncClock($)

    memo = { ...memo, since: now, lookedAt: now }
    await saveMemo($)

    const agents = allAgents()

    await publish($, agents, findProblems(agents, LIMITS, now), now)
  } catch (error) {
    report($, 'the Caught up button', error)
  }
}

// ===========================================================================
// The hooks. Every one that hears an agent's work only watches: it hands on
// exactly what it was given and returns exactly what came back.
// ===========================================================================

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Each step stands alone: one that fails must not take the others with it.
    try {
      await $.command.register({
        name: 'swarm',
        description: 'One short brief on every subagent: who needs you, what looks wrong, what finished',
        argumentHint: '[agent name] | ask <agent name> <message>',
        // Runs at once while Claude is busy, instead of waiting for the turn to end.
        immediate: true,
      })
    } catch (error) {
      report($, 'registering /swarm', error)
    }

    try {
      await loadMemo($)
    } catch (error) {
      report($, 'reading what it remembered', error)
    }

    try {
      arm($)
      // The first look is not awaited: the session's start must not wait on it.
      void look($, true)
    } catch (error) {
      report($, 'starting its timer', error)
    }

    return next(e)
  })

  on('command.run', { command: 'swarm' }, async ($, e) => {
    try {
      const command = parseCommand(e.args)
      const text =
        command.kind === 'open'
          ? await openBrief($)
          : command.kind === 'ask'
            ? await askAgent($, command.rest)
            : await showAgent($, command.query)

      // For the person alone: where the engine allows, the model is not sent it.
      return { text: asRow(text), isTextDisplayOnly: true as const }
    } catch (error) {
      report($, '/swarm', error)

      return { text: 'swarm-brief could not do that. Nothing was changed.', isTextDisplayOnly: true as const }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)

    try {
      const agentId = e.resume?.agentId ?? started.agentId

      if (started.deny === undefined && agentId !== undefined) {
        noteSpawn(
          tracker,
          {
            agentId,
            // Waking an agent sends it a message, which is not its task: the task it has stays.
            description: e.resume === undefined ? e.description : '',
            type: e.subagentType,
            // The start of the task is all that is ever shown or sent.
            prompt: e.resume === undefined ? e.prompt.slice(0, 2000) : '',
            name: e.name,
            parentId: e.parentAgentId,
            cwd: e.cwd,
            isWorkflow: e.workflow !== undefined,
            isResume: e.resume !== undefined,
          },
          LIMITS,
          nowMs(),
        )
        isListDue = true
      }
    } catch (error) {
      report($, 'noting a new agent', error)
    }

    return started
  })

  on('tool.call', { tool: WATCHED, agentId: IN_AN_AGENT }, async ($, e, next) => {
    const agentId = e.agentId

    // The main conversation and loops nobody announced pass straight through.
    if (agentId === undefined || !tracker.agents.has(agentId)) {
      return next(e)
    }

    const callId = e.tool_use_id

    try {
      noteCallStart(tracker, agentId, { id: callId, tool: String(e.tool), input: inputOf(e) }, nowMs())
    } catch (error) {
      report($, 'noting a tool call', error)
    }

    let hasFailed = true

    try {
      const ran = await next(e)

      hasFailed = ran.deny !== undefined || ran.isError === true

      return ran
    } finally {
      try {
        noteCallEnd(tracker, agentId, callId, hasFailed, nowMs())
      } catch (error) {
        report($, "noting a tool call's end", error)
      }
    }
  })

  // Only for the tools whose run and end are heard too: an ask nothing would
  // ever close is worse than one that is not listed.
  on('tool.check', { tool: WATCHED, agentId: IN_AN_AGENT }, ($, e, next) => {
    // The verdict goes up exactly as it came: this only reads it on the way.
    const verdict = next(e)
    const agentId = e.agentId
    const callId = e.tool_use_id

    if (agentId !== undefined && callId !== undefined && tracker.agents.has(agentId)) {
      verdict.then(
        settled => {
          try {
            // An ask with nobody to put it to is a refusal, not a wait.
            if (settled.decision === 'ask' && e.approver !== undefined) {
              const input = typeof e.input === 'object' && e.input !== null ? inputOf(e.input) : {}

              noteAsk(tracker, agentId, { id: callId, tool: e.tool, input }, nowMs())
            }
          } catch (error) {
            report($, 'noting a permission ask', error)
          }
        },
        () => {
          // The check itself failed: the engine deals with that.
        },
      )
    }

    return verdict
  })

  on('tool.run', { tool: WATCHED, agentId: IN_AN_AGENT }, ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        // Allowed and about to run: whatever it asked has been answered.
        noteCallAllowed(tracker, e.agentId, e.tool_use_id, nowMs())
      }
    } catch (error) {
      report($, 'noting an allowed call', error)
    }

    return next(e)
  })

  on('turn.complete', { agentId: IN_AN_AGENT }, ($, e, next) => {
    try {
      if (e.agentId !== undefined) {
        noteTurnEnd(tracker, e.agentId, { answer: e.answer, reason: e.reason }, nowMs())
        isListDue = true
      }
    } catch (error) {
      report($, "noting an agent's end", error)
    }

    return next(e)
  })

  on('session.stop', ($, e, next) => {
    // Another session or an app can send a Stop too: that one is news to the person.
    if (e.source === undefined || e.source === 'user') {
      stoppedAt = nowMs()
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) =>
    drawPane($.ui.resolve(e), await read($, briefAtom), () => caughtUp($)),
  ).catch(($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text dimColor>The swarm brief could not be drawn. Run /swarm to try again.</Text>
  })
}
