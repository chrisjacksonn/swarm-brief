// Turns the tracker's records into the words the pane shows. Pure: no `$`, no clock.

import type { Agent, Ask, Brief, Finding, Limits, Mark, Memo, Part, Problem, ProblemKind, Step } from '../types'

import { canVisit, finishedAt, isStoppedOnPurpose, nameAgents, openAsks, outcome } from './agents'
import { placeAgents } from './parts'
import type { Place } from './parts'
import {
  ago,
  allLines,
  clean,
  clip,
  firstLine,
  headline,
  inBrief,
  inShort,
  kilo,
  plural,
  problemWords,
  withoutIds,
} from './text'
import { fingerprint } from './written'
import type { PartNote } from './written'

export type BriefInput = {
  /** Every agent the tracker holds, of any swarm. */
  agents: readonly Agent[]
  /** The current swarm's number: the counts cover it alone. */
  swarm: number
  /** From the problem checks, already in the order to show. */
  problems: readonly Problem[]
  memo: Memo
  limits: Limits
  now: number
  /** False when something meaningful changed after the written part was made. Left out, it counts as current. */
  isWrittenCurrent?: boolean
  /** True after a reload in the middle of the swarm: what its first agents edited is not known then. */
  isRejoined?: boolean
}

/** What a line of an opened row starts with when it is a shell command. */
export const COMMAND_SIGN = '$ '
// The most of a question that is shown: it is read before it is answered, so it is kept whole.
const MAX_FULL = 4000
// The most an opened agent says of itself. Little enough to take in at a glance, and never cut in its middle.
const MAX_SAID = 240
// How far into an answer its first line is looked for.
const HEAD = 600
// This many settled parts or fewer have a line each in the brief as plain text.
const FEW = 5
// A summary the swarm has moved on from is shown this long, until the next one is written.
const SUMMARY_HOLDS_MS = 3 * 60_000
// The most parts the model is told of in one call.
const MOST_NOTES = 60
// What the model writes for an agent whose data did not say what it found.
const UNCLEAR = /^unclear[.!]?$/i

// What each kind of problem is called on screen.
export const KIND_WORDS: Record<ProblemKind, string> = {
  failed: 'failed',
  stopped: 'stopped early',
  stalled: 'stalled',
  looping: 'looping',
  clashing: 'clashing',
}

// ---------------------------------------------------------------------------
// Judging: which part each agent is on, and whether that part has a problem
// ---------------------------------------------------------------------------

/** Something wrong with one agent. The lower its rank, the further up it goes. */
type Trouble = { agent: Agent; text: string; full: string; rank: number; at: number }

type Judged = {
  key: string
  name: string
  fullName?: string
  state: 'look' | 'progress' | 'stopped' | 'settled'
  /** In the order they started. */
  agents: Agent[]
  /** What is wrong with it, the most pressing first. */
  troubles: Trouble[]
  /** A problem one of its agents reported that is not dealt with, whoever is on it now. */
  open?: { agent: Agent; text: string }
  /** Those somebody stopped, and nobody took over from. */
  calledOff: Agent[]
}

type Swarm = {
  input: BriefInput
  said: Said
  names: ReadonlyMap<string, string>
  steps: ReadonlyMap<string, string>
  /** The agents of the current swarm, without those the person has seen the end of. */
  current: Agent[]
  /** All of them. */
  all: Agent[]
  /** How many parts the current swarm works on. */
  partCount: number
  look: Judged[]
  progress: Judged[]
  stopped: Judged[]
  settled: Judged[]
  /** What is still wrong from earlier swarms, in parts of its own. */
  earlier: Judged[]
}

type Known = { names: ReadonlyMap<string, string>; places: ReadonlyMap<string, Place> }

let lastKey = ''
let lastKnown: Known = { names: new Map(), places: new Map() }

/** What each agent is called and which part it is on. Kept until an agent comes, goes or is renamed. */
function known(agents: readonly Agent[]): Known {
  const key = agents.map(one => `${one.id}\n${one.name ?? ''}\n${one.description}\n${one.type}\n${one.startedAt}`).join('\n')

  if (key !== lastKey) {
    lastKnown = { names: nameAgents(agents), places: placeAgents(agents) }
    lastKey = key
  }

  return lastKnown
}

function judge(input: BriefInput): Swarm {
  const { agents, memo, limits, now } = input
  // Named and placed over every agent, not one swarm, so a name never changes.
  const { names, places } = known(agents)
  const steps = new Map<string, string>()
  const troubled = troublesOf(input, names)
  const said = readAnswers(memo)
  const parts = new Map<string, Judged>()
  const all: Agent[] = []
  const kept = new Set<Agent>()

  for (const agent of [...agents].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))) {
    const place = places.get(agent.id)
    const name = names.get(agent.id) ?? 'unnamed agent'
    const key = place?.key ?? `agent:${agent.id}`

    steps.set(agent.id, place?.step ?? '')

    if (agent.swarm === input.swarm) {
      all.push(agent)
    }

    const part = parts.get(key) ?? {
      key,
      name: place?.part ?? name,
      fullName: place?.fullPart,
      state: 'settled' as const,
      agents: [],
      troubles: [],
      calledOff: [],
    }

    part.agents.push(agent)
    parts.set(key, part)
  }

  // The brief is about the swarm at hand. Of an earlier one that is over, only
  // what is still wrong is kept, apart from the rest.
  const isAtHand = (agent: Agent) => agent.swarm === input.swarm || outcome(agent) === undefined
  const earlier: Judged[] = []

  // Judged with every agent there, since a later one may have dealt with what
  // an earlier one reported. Only then are the earlier swarms set apart, and
  // what had ended when the person closed the pane is left out.
  for (const [key, part] of parts) {
    decide(part, troubled, said, memo.caughtUpAt ?? 0)

    const old = part.troubles.filter(trouble => !isAtHand(trouble.agent))

    if (old.length > 0) {
      earlier.push({
        ...part,
        key: `earlier:${key}`,
        state: 'look',
        agents: part.agents.filter(agent => old.some(trouble => trouble.agent === agent)),
        troubles: old,
      })
    }

    part.troubles = part.troubles.filter(trouble => isAtHand(trouble.agent))

    if (part.open !== undefined && !isAtHand(part.open.agent)) {
      delete part.open
    }

    part.agents = part.agents.filter(
      agent =>
        outcome(agent) === undefined ||
        (isAtHand(agent) &&
          (finishedSince(agent, memo.clearedAt ?? 0) ||
            part.open?.agent === agent ||
            part.troubles.some(trouble => trouble.agent === agent))),
    )
    part.state = stateOf(part)
    part.agents.forEach(agent => kept.add(agent))

    if (part.agents.length === 0) {
      parts.delete(key)
    }
  }

  const current = all.filter(agent => kept.has(agent))

  const inState = (state: Judged['state']) => [...parts.values()].filter(part => part.state === state)
  const first = (part: Judged) => part.troubles[0]
  const pressing = (a: Judged, b: Judged) =>
    (first(a)?.rank ?? 0) - (first(b)?.rank ?? 0) || (first(a)?.at ?? 0) - (first(b)?.at ?? 0)

  return {
    input,
    said,
    names,
    steps,
    current,
    all,
    partCount: [...parts.values()].filter(part => part.agents.some(agent => agent.swarm === input.swarm)).length,
    look: inState('look').sort(pressing),
    // The longest at it first: they are the likeliest to be stuck.
    progress: inState('progress').sort((a, b) => startOf(a) - startOf(b)),
    stopped: inState('stopped').sort((a, b) => endOf(b) - endOf(a)),
    settled: inState('settled').sort((a, b) => endOf(b) - endOf(a)),
    earlier: earlier.sort(pressing),
  }
}

/**
 * An opened ask. A question is there in full, since it is read before it is
 * answered. A shell command stands on a line of its own under the plain words,
 * which the pane keeps short: the dialog that asks shows all of it.
 */
function askInFull(ask: Ask, age: string): string {
  const command = /^wants to run (.*)$/s.exec(ask.full ?? '')?.[1]

  return command === undefined
    ? `${clean(ask.full ?? ask.what, MAX_FULL)} (${age})`
    : `${clean(ask.what, MAX_FULL)} (${age})\n${COMMAND_SIGN}${clean(command, MAX_FULL)}`
}

/** What waits on the person or looks wrong, by agent, the most pressing first. */
function troublesOf(input: BriefInput, names: ReadonlyMap<string, string>): Map<string, Trouble[]> {
  const found = new Map<string, Trouble[]>()
  const byId = new Map(input.agents.map(agent => [agent.id, agent]))
  const add = (trouble: Trouble) =>
    found.set(trouble.agent.id, [...(found.get(trouble.agent.id) ?? []), trouble])

  for (const agent of input.agents) {
    for (const ask of openAsks(agent, input.limits, input.now)) {
      const age = ago(input.now - ask.since)

      add({
        agent,
        text: `${clean(ask.what, 200)} (${age})`,
        full: askInFull(ask, age),
        rank: 0,
        at: ask.since,
      })
    }
  }

  input.problems.forEach((problem, index) => {
    for (const id of problem.agentIds) {
      const agent = byId.get(id)

      if (agent === undefined) {
        continue
      }

      const others = problem.agentIds.filter(other => other !== id).map(other => names.get(other) ?? 'another agent')
      const withWhom =
        others.length === 0 ? '' : ` with ${others[0]}${others.length > 1 ? ` and ${others.length - 1} more` : ''}`
      const evidence = clean(problem.evidence, 300)
      const text = problemWords(`${KIND_WORDS[problem.kind]}${withWhom}`, evidence)
      const isOver = problem.kind === 'failed' || problem.kind === 'stopped'

      add({ agent, text, full: text, rank: isOver ? 2 : 1, at: index })
    }
  })

  return found
}

/**
 * What is wrong with a part, what is open on it and who was stopped. It
 * needs a look while one of its agents waits on the person or looks wrong,
 * while one ended badly and nobody took over, and while a problem one of them
 * reported is neither dealt with nor in anybody's hands. One that somebody
 * stopped is no problem in itself: what it was to deal with may be.
 */
function decide(part: Judged, troubled: ReadonlyMap<string, Trouble[]>, said: Said, caughtUpAt: number): void {
  const atWork = part.agents.filter(agent => outcome(agent) === undefined)

  for (const agent of part.agents) {
    const end = finishedAt(agent) ?? 0

    for (const trouble of troubled.get(agent.id) ?? []) {
      const isOver = trouble.rank === 2

      if (!isOver || (end > caughtUpAt && !isTakenOver(agent, end, part.agents))) {
        part.troubles.push(trouble)
      }
    }

    const verdict = said.verdict(agent)

    if (verdict?.isOpen !== true || end <= caughtUpAt || isFixed(agent, verdict, end, part.agents, said)) {
      continue
    }

    const text = clean(verdict.text, 140)

    part.open = { agent, text }

    // Somebody who started after it was reported is on it: nothing for the person to do.
    if (!atWork.some(other => other.startedAt >= end)) {
      part.troubles.push({ agent, text, full: text, rank: 3, at: -end })
    }
  }

  part.troubles.sort((a, b) => a.rank - b.rank || a.at - b.at)
  part.calledOff = part.agents.filter(agent => {
    const end = finishedAt(agent) ?? 0

    return isStoppedOnPurpose(agent) && end > caughtUpAt && !isTakenOver(agent, end, part.agents)
  })
}

/** Whether a part needs a look, is in progress, was stopped or is settled, by the agents it has on show. */
function stateOf({ agents, troubles, calledOff }: Judged): Judged['state'] {
  return troubles.length > 0
    ? 'look'
    : agents.some(agent => outcome(agent) === undefined)
      ? 'progress'
      : agents.some(agent => calledOff.includes(agent))
        ? 'stopped'
        : 'settled'
}

/** True when another agent of the part began after this one ended badly, and has not ended badly itself. */
function isTakenOver(agent: Agent, end: number, others: readonly Agent[]): boolean {
  return others.some(other => {
    const how = outcome(other)

    return other !== agent && other.startedAt >= end && how !== 'failed' && how !== 'stopped'
  })
}

/** True when an agent of the part that finished later dealt with what this one reported. */
function isFixed(agent: Agent, verdict: Finding, end: number, others: readonly Agent[], said: Said): boolean {
  return others.some(other => {
    const later = other === agent ? null : said.verdict(other)

    return later !== null && later !== verdict && later.isFix === true && (finishedAt(other) ?? 0) >= end
  })
}

/** What came out of the finished agents. Each is worked out once per brief, however often it is asked. */
type Said = {
  /**
   * What the model made of an agent, or null when it has not been told of it
   * as it is now: one that answered again since (a follow-up, say) is judged
   * anew.
   */
  verdict: (agent: Agent) => Finding | null
  /** The words of that, when they say something. */
  finding: (agent: Agent) => string | null
  /** What there is to know beyond that. '' when the model said no more, null when it was not asked. */
  detail: (agent: Agent) => string | null
  /** The first line of its own answer. */
  head: (agent: Agent) => string
}

function readAnswers(memo: Memo): Said {
  const byAgent = new Map<string, Finding>()

  for (const finding of memo.written?.findings ?? []) {
    for (const id of finding.agentIds) {
      // The first finding about an agent is the one that counts.
      if (!byAgent.has(id)) {
        byAgent.set(id, finding)
      }
    }
  }

  const verdict = once(agent => {
    const found = byAgent.get(agent.id)

    return found !== undefined && memo.told[agent.id] === fingerprint(agent, '') ? found : null
  })
  const head = once(agent => headline(agent.answer?.slice(0, HEAD) ?? '', 100))
  const finding = once(agent => {
    const text = clean(verdict(agent)?.text, 140)

    // "Unclear" for an agent that did answer: its own words say more.
    return text === '' || (UNCLEAR.test(text) && head(agent) !== '') ? null : text
  })

  const detail = (agent: Agent) => verdict(agent)?.detail ?? null

  return { verdict, finding, detail, head }
}

/** The same function, which works each agent's answer out only the first time. */
function once<T>(work: (agent: Agent) => T): (agent: Agent) => T {
  const known = new Map<Agent, T>()

  return agent => {
    if (!known.has(agent)) {
      known.set(agent, work(agent))
    }

    return known.get(agent) as T
  }
}

/** The model's finding about one agent, when it has one that says something. */
export function findingFor(agent: Agent, memo: Memo): string | null {
  return readAnswers(memo).finding(agent)
}

/** True when the agent finished at `since` or later: its run, or for one that rests, its latest turn. */
function finishedSince(agent: Agent, since: number): boolean {
  const at = finishedAt(agent)

  return at !== undefined && at >= since
}

/** When the agent that has been at work on a part the longest started. */
function startOf(part: Judged): number {
  return part.agents.find(agent => outcome(agent) === undefined)?.startedAt ?? 0
}

/** When a part last had an agent finish. */
function endOf(part: Judged): number {
  return Math.max(...part.agents.map(agent => finishedAt(agent) ?? 0))
}

// ---------------------------------------------------------------------------
// The brief in words
// ---------------------------------------------------------------------------

/** The whole brief in words, from what the tracker and the memo hold at `now`. */
export function buildBrief(input: BriefInput): Brief {
  const swarm = judge(input)
  const { memo, now } = input
  const isOver = swarm.all.length > 0 && !isRunning(swarm)
  const isAllSeen = isOver && swarm.current.length === 0
  const counts = isAllSeen
    ? `Last swarm: ${countsOf({ ...swarm, current: swarm.all }).join(', ')}`
    : isOver
      ? endCounts(swarm)
      : countsOf(swarm).join(', ')
  // With nothing on show there is nothing to sum up.
  const isBare = isAllSeen && [swarm.look, swarm.stopped, swarm.settled].every(parts => parts.length === 0)

  return {
    hasAgents: input.agents.length > 0,
    isOver,
    title: isOver ? endTitle(swarm) : titleOf(swarm),
    counts,
    strip: stripOf(swarm),
    summary: isBare ? '' : summaryOf(swarm, counts),
    look: swarm.look.map(part => drawn(swarm, part, cut => lookText(swarm, part, cut), lookMark(part))),
    progress: swarm.progress.map(part => drawn(swarm, part, cut => progressText(swarm, part, cut), 'working')),
    healthy: healthyNote(swarm),
    stopped: swarm.stopped.map(part => drawn(swarm, part, cut => cut(stoppedText(swarm, part)), 'stopped')),
    settled: swarm.settled.map(part => drawn(swarm, part, cut => settledText(part, swarm.said, cut), settledMark(part))),
    ...(swarm.earlier.length === 0
      ? {}
      : { earlier: swarm.earlier.map(part => drawn(swarm, part, cut => lookText(swarm, part, cut), lookMark(part))) }),
    stale: staleNote(memo, now),
    footer: footerLine(memo),
  }
}

/** `103 agents on 17 parts`, or just the agents when no two of them share a part. */
function titleOf({ current, partCount }: Swarm): string {
  if (current.length === 0) {
    // Every agent of this swarm is gone from the list (a cleared conversation, say).
    return 'No agents running'
  }

  const agents = plural(current.length, 'agent', 'agents')

  return partCount < current.length ? `${agents} on ${plural(partCount, 'part', 'parts')}` : agents
}

/** `87 done`, `6 working`, `1 stuck`, `2 need you`, for the agents of the current swarm. Each is counted once. */
function countsOf({ current, input }: Swarm): string[] {
  if (current.length === 0) {
    return []
  }

  // One that waits on the person needs them, whatever else can be said of it.
  const isAsking = (agent: Agent) => openAsks(agent, input.limits, input.now).length > 0
  const needYou = current.filter(isAsking).length
  const cameOut = (how: ReturnType<typeof outcome>) =>
    current.filter(agent => outcome(agent) === how && !isAsking(agent)).length
  const failed = cameOut('failed')
  const stopped = cameOut('stopped')
  const atWork = current.filter(agent => outcome(agent) === undefined && !isAsking(agent))
  const having = (...kinds: ProblemKind[]) =>
    new Set(input.problems.filter(problem => kinds.includes(problem.kind)).flatMap(problem => problem.agentIds))
  const stuckIds = having('stalled', 'looping')
  const clashIds = having('clashing')
  const stuck = atWork.filter(agent => stuckIds.has(agent.id)).length
  // Two that clash are not stuck: they get on with it, in each other's way.
  const clashing = atWork.filter(agent => clashIds.has(agent.id) && !stuckIds.has(agent.id)).length
  const working = atWork.length - stuck - clashing

  return [
    `${cameOut('done')} done`,
    ...(working > 0 ? [`${working} working`] : []),
    ...(stuck > 0 ? [`${stuck} stuck`] : []),
    ...(clashing > 0 ? [`${clashing} clashing`] : []),
    ...(needYou > 0 ? [`${needYou} ${needYou === 1 ? 'needs' : 'need'} you`] : []),
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(stopped > 0 ? [`${stopped} stopped`] : []),
  ]
}

/** `Swarm finished in 14m`, from its first agent's start to its last one's end. */
function endTitle({ current, all }: Swarm): string {
  // The rest was seen before, so what is on show is not the whole swarm.
  if (current.length < all.length) {
    return 'Nothing running'
  }

  const start = Math.min(...current.map(agent => agent.startedAt))
  const end = Math.max(...current.map(agent => finishedAt(agent) ?? agent.lastActivityAt))
  const took = end - start < 60_000 ? 'less than a minute' : ago(end - start)

  return `Swarm ${current.some(agent => outcome(agent) === 'done') ? 'finished in' : 'stopped after'} ${took}`
}

/** `12 agents on 7 parts \u00b7 11 done \u00b7 1 failed \u00b7 31 files edited`. */
function endCounts(swarm: Swarm): string {
  const files = new Set(swarm.current.flatMap(agent => Object.keys(agent.edited))).size

  return [
    titleOf(swarm),
    ...countsOf(swarm),
    // Counted only when every edit was heard. Too low a number is worse than none.
    ...(files > 0 && swarm.input.isRejoined !== true ? [`${plural(files, 'file', 'files')} edited`] : []),
  ].join(' \u00b7 ')
}

/** How many agents are done, need the person, are wrong or at work: one block each in the strip. */
function stripOf({ current, input }: Swarm): Record<Mark, number> {
  const strip: Record<Mark, number> = { done: 0, needs: 0, wrong: 0, working: 0, stopped: 0 }
  const wrong = new Set(input.problems.flatMap(problem => problem.agentIds))

  for (const agent of current) {
    const how = outcome(agent)
    const isAsking = openAsks(agent, input.limits, input.now).length > 0
    const mark: Mark = isAsking
      ? 'needs'
      : isStoppedOnPurpose(agent)
        ? 'stopped'
        : how === 'failed' || how === 'stopped' || wrong.has(agent.id)
          ? 'wrong'
          : how === 'done'
            ? 'done'
            : 'working'

    strip[mark] += 1
  }

  return strip
}

/** `3 working fine  longest: search, 9m`, or '' when nobody is. */
function healthyNote({ progress, input }: Swarm): string {
  const longest = progress[0]

  if (longest === undefined) {
    return ''
  }

  const count = progress.flatMap(part => part.agents).filter(agent => outcome(agent) === undefined).length

  return `${count} working fine  longest: ${longest.name}, ${ago(input.now - startOf(longest))}`
}

/** Amber for what waits on the person or was reported and is still open, red for what is stuck or broke off. */
function lookMark(part: Judged): Mark {
  const rank = part.troubles[0]?.rank

  return rank === 1 || rank === 2 ? 'wrong' : 'needs'
}

function settledMark(part: Judged): Mark {
  return part.agents.some(agent => outcome(agent) === 'done')
    ? 'done'
    : part.agents.some(isStoppedOnPurpose)
      ? 'stopped'
      : 'wrong'
}

/** A part as the pane draws it, with a row for each of its agents. */
/** How much of a text is shown: a few words of it, or all. */
type Cut = (text: string) => string

function drawn(swarm: Swarm, part: Judged, say: (cut: Cut) => string, mark: Mark): Part {
  const { memo } = swarm.input
  const steps = part.agents.map(agent => stepOf(swarm, part, agent))
  const hasMore = steps.length > 1 || steps[0]?.hasMore === true
  const short = say(inShort)
  const text = hasMore ? withMore(short) : short
  const full = say(whole => whole)

  return {
    key: part.key,
    mark,
    name: part.name,
    ...(part.fullName === undefined ? {} : { fullName: part.fullName }),
    text,
    ...(full === text ? {} : { full }),
    isNew: part.agents.some(agent => finishedSince(agent, memo.since)),
    steps,
    ...(part.troubles[0] === undefined ? {} : { lead: part.troubles[0].agent.id }),
  }
}

/** A text that has more behind it ends in an ellipsis, but not after an age or a bracket. */
function withMore(text: string): string {
  return /[\u2026)]$|\d[hm]$/.test(text) ? text : `${text.replace(/[\s.]+$/, '')}\u2026`
}

/** What is wrong with a part, in a few words. */
function lookText(swarm: Swarm, part: Judged, cut: Cut): string {
  const trouble = part.troubles[0]

  if (trouble === undefined) {
    return ''
  }

  const step = swarm.steps.get(trouble.agent.id) ?? ''
  // Where several agents work on it: which of them.
  const isNamed = part.agents.length > 1 && step !== '' && trouble.rank < 3
  const others = new Set(part.troubles.map(one => one.agent)).size - 1

  return `${cut(isNamed ? `${step}: ${trouble.text}` : trouble.text)}${others > 0 ? ` (+${others} more)` : ''}`
}

/** `reading the TLS tests (attack 1, 4m)`, for the agent that has been at it the longest. */
function progressText(swarm: Swarm, part: Judged, cut: Cut): string {
  const { now } = swarm.input
  const atWork = part.agents.filter(agent => outcome(agent) === undefined)
  const agent = atWork[0]

  if (agent === undefined) {
    return ''
  }

  const step = swarm.steps.get(agent.id) ?? ''
  const more = atWork.length > 1 ? `, +${atWork.length - 1} more` : ''
  const who = `${step === '' ? '' : `${step}, `}${ago(now - agent.startedAt)}${more}`

  return `${cut(doingWhat(agent, 200))} (${who})`
}

/** The latest that came out of a settled part. */
function settledText(part: Judged, said: Said, cut: Cut): string {
  const byEnd = [...part.agents].sort((a, b) => (finishedAt(b) ?? 0) - (finishedAt(a) ?? 0))

  for (const agent of byEnd) {
    const text = outcome(agent) === 'done' ? (said.finding(agent) ?? said.head(agent)) : ''

    if (text !== '') {
      return cut(text)
    }
  }

  return byEnd.some(agent => outcome(agent) === 'done') ? 'finished' : 'ended before it was done'
}

/** `stopped on purpose after 2m`. */
function stoppedWords(agent: Agent): string {
  return agent.endedAt === undefined ? 'stopped on purpose' : `stopped on purpose after ${ago(agent.endedAt - agent.startedAt)}`
}

/** The same for the latest one of a part, with which of its agents that was: `fix 2: stopped on purpose after 2m`. */
function stoppedText({ steps }: Swarm, part: Judged): string {
  const latest = part.agents.filter(isStoppedOnPurpose).sort((a, b) => (finishedAt(b) ?? 0) - (finishedAt(a) ?? 0))[0]
  const step = latest === undefined || part.agents.length === 1 ? '' : (steps.get(latest.id) ?? '')

  return `${step === '' ? '' : `${step}: `}${latest === undefined ? '' : stoppedWords(latest)}`
}

/** One agent of a part, in a few words. */
function stepOf(swarm: Swarm, part: Judged, agent: Agent): Step {
  const { input, names, steps } = swarm
  const step = steps.get(agent.id) ?? ''
  const who = step === '' ? (names.get(agent.id) ?? 'unnamed agent') : step
  const how = outcome(agent)
  const trouble = part.troubles.find(one => one.agent === agent && one.rank < 3)
  const said =
    trouble?.text ??
    (how === undefined
      ? doingWords(agent, input.now, 200)
      : how === 'done'
        ? (swarm.said.finding(agent) ?? (swarm.said.head(agent) || 'finished'))
        : isStoppedOnPurpose(agent)
          ? stoppedWords(agent)
          : KIND_WORDS[how])
  const text = inShort(said)
  // An answer is long, and there may be hundreds: it is only read in full once it is opened.
  const answered = how === undefined ? 0 : (agent.answer?.trim().length ?? 0)
  const hasMore =
    text !== said ||
    (trouble !== undefined
      ? how === undefined || answered > 0 || trouble.full.length > said.length
      : how === undefined
        ? doingWords(agent, input.now, MAX_FULL).length > said.length
        : // A heading or a full stop more is not worth a click.
          answered > said.length + 4 || (swarm.said.detail(agent) ?? '') !== '')

  const reported = part.troubles.some(one => one.agent === agent && one.rank === 3)
  const mark: Mark =
    trouble !== undefined
      ? trouble.rank === 0
        ? 'needs'
        : 'wrong'
      : how === undefined
        ? 'working'
        : isStoppedOnPurpose(agent)
          ? 'stopped'
          : how !== 'done'
            ? 'wrong'
            : reported
              ? 'needs'
              : 'done'

  if (mark !== 'needs' && mark !== 'wrong') {
    return { id: agent.id, mark, who, text: hasMore ? withMore(text) : text, hasMore }
  }

  // Something to act on always opens: the way to the agent stands in there.
  return { id: agent.id, mark, who, text: withMore(text), hasMore: true, go: canVisit(agent) ? 'agent' : 'chat' }
}

/**
 * All there is to say of one agent, for a step the person opened: what it
 * waits on or what looks wrong, then what it is doing or what it answered.
 * May hold line breaks.
 */
export function stepDetail(agent: Agent, input: BriefInput): string {
  const how = outcome(agent)
  const wrong = (troublesOf(input, known(input.agents).names).get(agent.id) ?? []).map(trouble => trouble.full)
  const finding = how === 'done' ? findingFor(agent, input.memo) : null
  // The model's own words on it, else the start of what the agent answered.
  const told = how === 'done' ? readAnswers(input.memo).detail(agent) : null
  const said = how === undefined ? '' : (told ?? inBrief(agent.answer ?? '', MAX_SAID))
  // How an agent failed is often its last words: then they are not said twice.
  const [lead = '', ...rest] = said.split('\n')
  const doing = doingWhat(agent, MAX_SAID).toLowerCase()
  const answer = lead !== '' && wrong.some(text => text.includes(lead.replace(/[.\u2026]+$/, ''))) ? rest.join('\n') : said
  // A headline that is only the start of the answer is not said twice.
  const isRepeat = finding !== null && answer.startsWith(finding.replace(/[\s.\u2026]+$/, ''))

  return clip(
    [
      ...wrong,
      // What it asks for is often said in the very words of what it is doing.
      ...(how === undefined && !wrong.some(text => text.toLowerCase().includes(doing)) ? [doingWords(agent, input.now, MAX_SAID)] : []),
      ...(finding === null || isRepeat ? [] : [finding]),
      ...(answer === '' ? [] : [answer]),
    ].join('\n'),
    MAX_FULL,
  )
}

/**
 * What the person may want to say about an agent in the main chat, for them to
 * change and send: Claude there is told which agent it was and what is wrong.
 */
export function chatDraft(agent: Agent, input: BriefInput): string {
  const who = `The agent "${clean(agent.name ?? agent.description, 80)}"`
  const said = stepDetail(agent, input)
    .split('\n')
    .filter(line => !line.startsWith(COMMAND_SIGN))
    .map(line => (/[.!?\u2026]$/.test(line) ? line : `${line}.`))
    .join(' ')
  const isOpen = readAnswers(input.memo).verdict(agent)?.isOpen === true

  if (outcome(agent) === undefined) {
    return `${who} needs a look: ${said} Can you check on it?`
  }

  return outcome(agent) === 'done' && isOpen
    ? `${who} left this open: ${said} Can you take care of it?`
    : `${who} ended early: ${said} Can you look into it?`
}

/** What an agent at work is doing: `searching "aurora failover time"`. */
function doingWhat(agent: Agent, room: number): string {
  if (agent.state === 'waiting') {
    return 'waiting on its own background work'
  }

  const call = agent.running[agent.running.length - 1]

  return (
    clean(call?.about ?? call?.summary ?? agent.doing?.what, room) ||
    // Nothing seen of it yet, or not since a reload: then its task says the most.
    clean(agent.label, room) ||
    firstLine(agent.prompt, room) ||
    clean(agent.description, room) ||
    'just started'
  )
}

/** The same with how long that has been going on, once it is worth saying. */
function doingWords(agent: Agent, now: number, room: number): string {
  const what = doingWhat(agent, room)
  const call = agent.running[agent.running.length - 1]
  const at = call?.startedAt ?? agent.doing?.at

  if (agent.state === 'waiting' || at === undefined || now - at < 60_000) {
    return what
  }

  return call === undefined ? `${what} (${ago(now - at)} ago)` : `${what} (for ${ago(now - at)})`
}

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

/**
 * What the summary depends on: the parts that need a look, and whether any
 * agent runs. Once that differs from when the model wrote it, it may say of a
 * part what is no longer so. And the swarm: one says nothing of the next.
 */
export function swarmMark(input: BriefInput): string {
  return markOf(judge(input))
}

function markOf(swarm: Swarm): string {
  return JSON.stringify([swarm.input.swarm, swarm.look.map(part => part.key).sort(), isRunning(swarm)])
}

function isRunning(swarm: Swarm): boolean {
  return [...swarm.look, ...swarm.progress].some(part => part.agents.some(agent => outcome(agent) === undefined))
}

/** The model's summary while it still holds, else a plain one made from what the checks see. */
function summaryOf(swarm: Swarm, counts: string): string {
  const { memo, now, isWrittenCurrent } = swarm.input
  const text = clean(memo.written?.read, 220)

  if (memo.written !== null && text !== '' && memo.written.mark === markOf(swarm)) {
    // New agents alone are no reason to call the model, but they make it old too.
    const isCurrent = isWrittenCurrent !== false && memo.written.counts === counts

    // One made before the pane was closed tells of agents that are no longer on show.
    const isHeld = memo.written.at >= (memo.clearedAt ?? 0) && now - memo.written.at < SUMMARY_HOLDS_MS

    if (isCurrent || isHeld) {
      return text
    }
  }

  const names = swarm.look.map(part => part.name)
  const listed =
    names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ')

  if (names.length > 0) {
    const need = `${listed} ${names.length === 1 ? 'needs' : 'need'} a look`

    return isRunning(swarm) ? `Still going, but ${need}.` : `All finished, but ${need}.`
  }

  if (isRunning(swarm)) {
    return 'Going fine so far. Nothing needs you or looks wrong.'
  }

  return 'All finished. Nothing needs a look.'
}

/** One line per part for the model, what needs a look first. */
export function partNotes(input: BriefInput): PartNote[] {
  const swarm = judge(input)
  const said = (part: Judged, agent: Agent, text: string) => {
    const step = swarm.steps.get(agent.id) ?? ''

    return clean(step === '' ? text : `${step}: ${text}`, 160)
  }

  return [
    ...swarm.look.map(part => ({
      part: part.name,
      state: 'needs a look' as const,
      text: part.troubles.slice(0, 2).map(trouble => said(part, trouble.agent, trouble.text)).join('; '),
    })),
    ...swarm.progress.map(part => ({
      part: part.name,
      state: 'in progress' as const,
      text:
        // A problem somebody is on is still open until their result says otherwise.
        (part.open === undefined ? '' : `open problem from ${said(part, part.open.agent, part.open.text)}; now `) +
        progressText(swarm, part, inShort),
    })),
    ...swarm.stopped.map(part => ({
      part: part.name,
      state: 'stopped on purpose' as const,
      text: stoppedText(swarm, part),
    })),
    ...swarm.settled.map(part => ({
      part: part.name,
      state: 'settled' as const,
      text: settledText(part, swarm.said, inShort),
    })),
  ].slice(0, MOST_NOTES)
}

// ---------------------------------------------------------------------------
// The small print, and the brief as plain text
// ---------------------------------------------------------------------------

/** Set when the last model call failed: how old the written part is, and why. */
function staleNote(memo: Memo, now: number): string | null {
  if (memo.writeError === null) {
    return null
  }

  const why = clean(memo.writeError.why, 60)
  const failure = why === '' ? 'last call failed' : `last call failed: ${why}`

  if (memo.written === null) {
    return `No written part yet (${failure})`
  }

  return `Written part is ${ago(now - memo.written.at)} old (${failure})`
}

/** The brief's own running token use, or null before its first model call. */
function footerLine(memo: Memo): string | null {
  const { calls, input, output } = memo.tokens

  if (calls === 0) {
    return null
  }

  return `brief so far: ${kilo(input + output)} tokens, ${plural(calls, 'call', 'calls')}`
}

/** `stopped on purpose: limit, site and 3 more`. */
export function stoppedNote(stopped: readonly Part[]): string {
  const names = stopped.map(part => part.name)

  return `stopped on purpose: ${
    names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ')
  }`
}

/** `3 problems left from earlier tasks`: the one line they take until they are opened. */
export function earlierNote(earlier: readonly Part[]): string {
  return `${plural(earlier.length, 'problem', 'problems')} left from earlier tasks`
}

/** `SETTLED  13 parts, 6 new`: what stands beside the heading of the settled parts. */
export function settledNote(settled: readonly Part[]): string {
  const fresh = settled.filter(part => part.isNew).length

  return `${plural(settled.length, 'part', 'parts')}${fresh > 0 ? `, ${fresh} new` : ''}`
}

/** The title and the counts on one line. */
export function headOf({ title, counts, summary }: Brief): string {
  if (counts === '') {
    return title
  }

  return summary === '' ? `${title}. ${counts}.` : `${title}: ${counts}`
}

/** The same brief as plain text, for a place with no pane. */
export function briefText(brief: Brief): string {
  if (!brief.hasAgents) {
    return 'No subagents yet.'
  }

  const rows = (heading: string, parts: readonly Part[]) =>
    parts.length === 0 ? [] : [heading, ...parts.map(part => `  ${part.name}: ${part.text}`)]

  return [
    headOf(brief),
    ...(brief.summary === '' ? [] : [`Summary: ${brief.summary}`]),
    ...rows(brief.isOver ? 'Left for you:' : 'Needs a look:', brief.look),
    ...rows('In progress:', brief.progress),
    ...(brief.stopped.length === 0 ? [] : [`Stopped on purpose: ${brief.stopped.map(part => part.name).join(', ')}`]),
    ...(brief.settled.length > FEW
      ? [`Settled (${settledNote(brief.settled)}): ${brief.settled.map(part => part.name).join(', ')}`]
      : rows('Settled:', brief.settled)),
    ...(brief.earlier === undefined ? [] : [`${earlierNote(brief.earlier)}: ${brief.earlier.map(part => part.name).join(', ')}`]),
    ...(brief.stale === null ? [] : [brief.stale]),
    ...(brief.footer === null ? [] : [brief.footer]),
  ].join('\n')
}
