// Which part of the project each agent works on, read from its name alone:
// `attack targets/mysql (2)` is the step `attack 2` of the part `mysql`. Pure.
//
// Agents of one part share a row, and a row must never hide a problem. So two
// agents only share one when their names say the same subject in full. When in
// doubt an agent keeps a row of its own, under the name Claude Code lists it by.

import type { Agent } from '../types'

import { nameAgents } from './agents'
import { clean, clip } from './text'

export type Place = {
  /** The same for every agent of a part, and for as long as the agent lives. Never shown. */
  key: string
  /** The part as the screen shows it, in at most 20 characters. No two parts look alike. */
  part: string
  /** What the agent does there: `attack 2`. Differs within a part, and is empty when `part` is the agent's own name. */
  step: string
  /** The whole name of the part, set only when `part` had to be cut. */
  fullPart?: string
}

const PART_ROOM = 20
const STEP_ROOM = 20
const NAME_ROOM = 200
// A longer name is a text about the work: nobody writes the same one twice.
const LONGEST = 100

function set(words: string): ReadonlySet<string> {
  return new Set(words.split(/\s+/))
}

// What an agent can do to a part. A name that opens with one splits after it.
const STEPS = set(
  `add address analyse analyze assess attack audit benchmark build check clean compare compile confirm convert
  create debug deploy design document draft evaluate examine explain explore extend find finish fix harden implement
  improve inspect install integrate investigate lint measure migrate optimise optimize patch plan polish port
  probe profile prototype read rebuild recheck redesign redo refactor remove rename repair replace reproduce
  research resolve retest rereview review rework rewrite run scan simplify study summarise summarize test update
  upgrade validate verify write`,
)
// The ones that also stand at the end of a short name: `mysql-fix`, `auth-reviewer`.
const LAST_STEPS = set(
  `attack audit build check cleanup debug design explore fix migrate polish recheck refactor retest rereview
  review rewrite scan test verify`,
)
const ROLES = new Map([
  ['attacker', 'attack'],
  ['auditor', 'audit'],
  ['fixer', 'fix'],
  ['reviewer', 'review'],
  ['runner', 'run'],
  ['tester', 'test'],
  ['verifier', 'verify'],
])

// Words that say nothing about which part it is, by themselves. After the
// subject they tell what of it is worked on: `login bug`, `auth tests`.
const GENERAL = set(
  `accessibility again agent agents all answer answers any app application assistant attempt audit best bot branch
  broken bug bugs build case cases change changes code codebase comment comments commit commits coverage critical
  cross deep dev diff doc docs documentation double dry e2e edge end engineer error errors everything example
  examples expert fact failing failure failures feature features feedback few file files final finding findings
  first fixes fix flaky folder found full general health helper high idea ideas implementation initial integration
  it last lead library load low main major minor module more nit nits needs new next old one open other others package
  pass patch peer pending perf performance please pr practices problems program project prs quality quick
  regression remaining repo repository result results review round runner sanity scout script scripts second security
  self smoke software spell spot stress stuff style subagent subagents suite system take task tasks team teammate
  test tests that them these thing things this those todo todos try two type types typo typos unit warning warnings
  wave work worker workers`,
)
// General words too, until a number follows: `phase 2` and `issue 42` are parts,
// so their number is never taken for a second try.
const COUNTED = set(
  `assignment batch chapter chunk day exercise gh group issue issues item lab lecture lesson level milestone module
  month option page part phase pr problem quarter question section shard slice sprint stage step task ticket track
  variant version week year zone`,
)
// Words that tie others together. A subject that opens with one is half a sentence.
const LINKS = set(
  `about after against and are as at before between but by for from how if in into is no not of on onto or out over
  than through to under until up using via what when where whether which while who why with without`,
)
// The links that lead from the kind of work to the part: `tests for auth`, `a bug in login`.
const PLACES = set('for in of on to')
// `clean up the tracker`: the second word goes with the first.
const PARTICLES = set('out over up')
const ARTICLES = set('her his its my our the their your')

/** One word of a name: as written, in lower case without a joined `re-`, and where it stands. */
type Word = { text: string; said: string; start: number; end: number; path?: string[] }

/** What a name says when it splits into a step and a subject. */
type Split = {
  key: string
  label: string
  path?: string[]
  step: string
  number: string
  /** The first word of the step, to tell who else does the same. */
  verb: string
  /** True when the name opens with that word standing by itself: `build crosscheck`, not `build-crosscheck`. */
  isOpening: boolean
}

type Member = { agent: Agent; name: string; split?: Split }

/** One part: its agents in the order they started, and what it is called. */
type Row = {
  key: string
  members: Member[]
  label: string
  path?: string[]
  /** How many names of `path` are shown, counted from its end. */
  depth: number
  /** Set when an agent on its own is shown under its own name. */
  ownName?: string
}

/** For each agent id, the part of the project the agent works on and which step of that part it is. */
export function placeAgents(agents: readonly Agent[]): Map<string, Place> {
  const rows = rowsOf([...agents].sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1)))

  lengthenPaths(rows)

  const cut = new Map(rows.map(row => [row, row.ownName ?? clip(labelOf(row), PART_ROOM)]))
  const parts = tellApart(
    rows,
    row => cut.get(row) ?? '',
    (row, n) => `${clip(cut.get(row) ?? '', PART_ROOM - ` #${n}`.length)} #${n}`,
  )
  const places = new Map<string, Place>()

  for (const row of rows) {
    const part = parts.get(row) ?? ''
    const label = labelOf(row)
    const steps = tellApart(
      row.ownName === undefined ? row.members : [],
      ({ split }) => `${split?.step} ${split?.number}`.trim(),
      ({ split }, n) => `${split?.step} ${n}`,
    )

    for (const member of row.members) {
      const place: Place = { key: row.key, part, step: steps.get(member) ?? '' }

      if (!part.startsWith(label)) {
        place.fullPart = label
      }

      places.set(member.agent.id, place)
    }
  }

  return places
}

/** The agents by part. One that shares its part with nobody mostly keeps its own name. */
function rowsOf(inOrder: readonly Agent[]): Row[] {
  const names = nameAgents(inOrder)
  const parts = new Map<string, Member[]>()
  // On which parts each step is done.
  const doneOn = new Map<string, Set<string>>()

  for (const agent of inOrder) {
    const name = knownAs(agent)
    const split = splitName(name)
    // No subject starts with a '#', so an agent without one never meets a part.
    const key = split?.key ?? `#${agent.id}`

    const members = parts.get(key)

    if (members === undefined) {
      parts.set(key, [{ agent, name, split }])
    } else {
      members.push({ agent, name, split })
    }

    if (split !== undefined) {
      doneOn.set(split.verb, (doneOn.get(split.verb) ?? new Set()).add(key))
    }
  }

  return [...parts].map(([key, members]) => {
    // They all have the same subject, so the first one speaks for all.
    const { agent, name, split } = members[0] as Member
    // `build crosscheck` next to `build aurora`: that the first word is a step is plain.
    const isPattern = split?.isOpening === true && (doneOn.get(split.verb)?.size ?? 0) > 1

    if (split !== undefined && (members.length > 1 || isPattern)) {
      return { key, members, label: split.label, path: split.path, depth: split.path ? shownDepth(split.path) : 0 }
    }

    const label = name !== '' ? name : shownAs({ ...agent, name: '', description: '' })
    const listed = name !== '' ? (names.get(agent.id) ?? label) : label
    // The number of `scout #2` would be lost in a cut: then the name gets a new one after it.
    const isWhole = Array.from(listed).length <= PART_ROOM

    return { key, members, label, depth: 0, ownName: isWhole ? listed : clip(label, PART_ROOM) }
  })
}

/** The name of an agent in full, else its task. An id counts as neither: then it is ''. */
function knownAs(agent: Agent): string {
  return notAnId(agent, agent.name) || notAnId(agent, agent.description)
}

/** A text through the rule of agents.ts that tells a name from an id. */
function notAnId(agent: Agent, text: string | undefined): string {
  const whole = clean(text, NAME_ROOM)

  // No id has three words, and most tasks do: that spares them the slower way.
  if (whole === '' || whole.split(' ').length > 2) {
    return whole
  }

  const shown = shownAs({ ...agent, name: whole, description: '', type: '' })

  if (shown === 'unnamed agent') {
    return ''
  }

  // Longer than what was asked for: `On track (agent)`. Shorter: only cut for the screen.
  return shown.startsWith(whole) ? shown : whole
}

/** What agents.ts calls an agent when there is no other. */
function shownAs(agent: Agent): string {
  return nameAgents([agent]).get(agent.id) ?? ''
}

/** The step and the subject a name says, or undefined when it does not clearly say both. */
function splitName(known: string): Split | undefined {
  if (known === '' || known.length > LONGEST) {
    return undefined
  }

  const name = known.replace(/["`*\u201c\u201d]|\B'|'\B/g, '')
  const words = wordsOf(name)
  const number = takeNumber(words, name)
  const first = words[0]
  const last = words.at(-1)

  if (first === undefined || last === undefined) {
    return undefined
  }

  const isShort = words.length === 2 || !name.slice(0, last.end).includes(' ')
  const endsInStep = LAST_STEPS.has(last.said) || ROLES.has(last.said)
  const isOpening = STEPS.has(first.said)
  const step: string[] = []
  let from = 0
  let to = words.length

  // `lint-fixer`, `test runner`: with a step at both ends nobody can tell which one it is.
  if (isOpening && words.length > 1 && (endsInStep || STEPS.has(last.said))) {
    return undefined
  }

  if (isOpening) {
    step.push(first.text.toLowerCase())
    from = 1

    // `fix and verify login`
    while (at(words, from) === 'and' && STEPS.has(at(words, from + 1))) {
      step.push('and', at(words, from + 1))
      from += 2
    }

    if (PARTICLES.has(at(words, from))) {
      step.push(at(words, from))
      from += 1
    }
  } else if (isShort && endsInStep) {
    step.push(ROLES.get(last.said) ?? last.text.toLowerCase())
    to -= 1
  } else {
    return undefined
  }

  // `write tests for auth`, `review of auth`: the part comes after the link.
  let link = from

  while (link < to && (isGeneral(at(words, link)) || isNumber(at(words, link)))) {
    link += 1
  }

  if (link < to - 1 && (link > from ? PLACES.has(at(words, link)) : at(words, link) === 'of')) {
    step.push(...words.slice(from, link).map(word => word.said))
    from = link + 1
  }

  // `fix login bug`: what comes after the part goes with the step, unless that has such words already.
  const end = to

  while (to - from > 1 && isGeneral(at(words, to - 1)) && !LINKS.has(at(words, to - 2))) {
    to -= 1
  }

  const after = link < from ? [] : words.slice(to, end).map(word => word.said)

  // `fix the TLS race in targets/mysql`: a path at the end says where, whatever comes before it.
  if (words[to - 1]?.path !== undefined && to - from > 2 && ['in', 'of'].includes(at(words, to - 2))) {
    step.push(...words.slice(from, to - 2).map(word => word.text))
    from = to - 1
  }

  const subject = words.slice(from, to)

  if (LINKS.has(at(subject, 0)) || !subject.some((word, index) => isSpecific(word, at(subject, index + 1)))) {
    return undefined
  }

  const path = subject.length === 1 ? subject[0]?.path : undefined

  return {
    key: path === undefined ? subject.map(word => word.said).join('-') : path.join('/').toLowerCase(),
    label: textOf(name, subject),
    path,
    step: clip([...step, ...after].join(' '), STEP_ROOM),
    number,
    verb: isOpening ? first.said : (ROLES.get(last.said) ?? last.said),
    isOpening: isOpening && /^[:,]? /.test(name.slice(first.end)),
  }
}

/** The words of a name. A `-` or `_` parts two words, except in a path. Articles are left out. */
function wordsOf(name: string): Word[] {
  const words: Word[] = []
  // A path in one piece, else what stands between two dashes. Short enough to try both at every word.
  for (const { 0: raw, index } of name.matchAll(/[^\s()]*\/[^\s()]*|(?:re-)?[^\s()_-]+/gi)) {
    if (/^\w+$/.test(raw)) {
      words.push({ text: raw, said: raw.toLowerCase(), start: index, end: index + raw.length })
      continue
    }

    if (raw === '&' || raw === '+') {
      words.push({ text: 'and', said: 'and', start: index, end: index + 1 })
      continue
    }

    const start = index + (/^[#'[\]{}<>,;:!?]*/.exec(raw)?.[0].length ?? 0)
    const text = name.slice(start, index + raw.length).replace(/[/'[\]{}<>,;:.!?]+$/, '')

    // An emoji or a lone dash is no word.
    if (/[\p{L}\p{N}]/u.test(text)) {
      const said = text.toLowerCase().replace(/^re-/, 're')

      words.push({ text, said, start, end: start + text.length, path: pathOf(text) })
    }
  }

  // Between spaces an `a` is an article, and in `vitamin-a-fix` it is not.
  return words.filter(
    ({ text, said, start }) => !ARTICLES.has(said) && !((text === 'a' || text === 'an') && name[start - 1] === ' '),
  )
}

/** The folders and the file of a path. Not of `CI/CD` or `2/3`, which only look like one. */
function pathOf(text: string): string[] | undefined {
  if (!text.includes('/')) {
    return undefined
  }

  const names = text.split('/').filter(name => name !== '' && name !== '.')

  if (names.length < 2 || !/\p{L}/u.test(names.at(-1) ?? '') || /^[A-Z/]{1,9}$/.test(text)) {
    return undefined
  }

  return names
}

/**
 * Takes the number of a further try off the end of the words: `(2)`, `#2`, or
 * the `-2` of a name without spaces. In `Build phase 2` or `Fix login 2` the
 * number may well belong to the subject, so there it stays.
 */
function takeNumber(words: Word[], name: string): string {
  const last = words.at(-1)

  if (last === undefined || !/^\d{1,2}$/.test(last.said) || COUNTED.has(at(words, words.length - 2))) {
    return ''
  }

  if (name.includes(' ') && !['(', '#'].includes(name[last.start - 1] ?? '')) {
    return ''
  }

  words.pop()

  return String(Number(last.said))
}

function at(words: readonly Word[], index: number): string {
  return words[index]?.said ?? ''
}

function isGeneral(said: string): boolean {
  return GENERAL.has(said) || COUNTED.has(said)
}

function isNumber(said: string): boolean {
  return /^\d+$/.test(said)
}

/** True for a word that can name a part by itself, given the word after it. */
function isSpecific(word: Word, next: string): boolean {
  if (word.path !== undefined) {
    return word.path.some(name => canName(name.toLowerCase()))
  }

  return canName(word.said) || (COUNTED.has(word.said) && isNumber(next))
}

/** False for a general word, a number, a lone letter and an id. */
function canName(said: string): boolean {
  const isWord = /\p{L}/u.test(said) && !/^(?:[a-z]|[0-9a-f]{8,})$/.test(said)

  return isWord && !isGeneral(said) && !STEPS.has(said) && !LINKS.has(said)
}

/** The words as the name has them, with whatever stands between them. */
function textOf(name: string, words: readonly Word[]): string {
  const text = name.slice(words[0]?.start, words.at(-1)?.end)

  // `login (mobile` misses its end, and `auth): tokens` its start.
  if (text.includes('(') !== text.includes(')')) {
    return text.includes('(') ? `${text})` : text.replace(')', '')
  }

  return text
}

/** How many names of a path are shown at first: the last one, and its folder when it says little. */
function shownDepth(path: readonly string[]): number {
  const last = (path.at(-1) ?? '').toLowerCase().replace(/\.[a-z]+$/, '')

  return last === 'index' || !canName(last) ? 2 : 1
}

function labelOf(row: Row): string {
  return row.path === undefined ? row.label : row.path.slice(-row.depth).join('/')
}

/** Shows more of the paths that would look like another part: `api/users` and `web/users`. */
function lengthenPaths(rows: readonly Row[]) {
  for (let isDone = false; !isDone; ) {
    const seen = new Map<string, number>()

    isDone = true

    for (const row of rows) {
      const label = labelOf(row).toLowerCase()

      seen.set(label, (seen.get(label) ?? 0) + 1)
    }

    for (const row of rows) {
      const isShared = (seen.get(labelOf(row).toLowerCase()) ?? 0) > 1

      if (isShared && row.path !== undefined && row.depth < row.path.length) {
        row.depth += 1
        isDone = false
      }
    }
  }
}

/**
 * A text for each item, no two alike. The first item that wants a text gets
 * it, and those that come after get the next free number.
 */
function tellApart<T>(
  items: readonly T[],
  wanted: (item: T) => string,
  numbered: (item: T, n: number) => string,
): Map<T, string> {
  const texts = new Map<T, string>()
  const used = new Set<string>()
  const next = new Map<string, number>()

  for (const item of items) {
    const text = wanted(item)

    if (!used.has(text.toLowerCase())) {
      used.add(text.toLowerCase())
      texts.set(item, text)
    }
  }

  for (const item of items) {
    if (texts.has(item)) {
      continue
    }

    const family = numbered(item, 2).toLowerCase()
    let n = next.get(family) ?? 2
    let text = numbered(item, n)

    while (used.has(text.toLowerCase())) {
      n += 1
      text = numbered(item, n)
    }

    next.set(family, n + 1)
    used.add(text.toLowerCase())
    texts.set(item, text)
  }

  return texts
}
