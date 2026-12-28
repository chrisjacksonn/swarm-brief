// Small pure helpers every file of the mod shares. No `$`, no clock.

// Escape sequences a terminal acts on (colors, cursor moves, titles).
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/g
// Control characters and line breaks: a drawn text holding one may be refused.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
// Invisible and direction-changing characters, which can disguise a text.
const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g

/**
 * Makes any text safe to draw on one line: no escape sequences or control
 * characters, single spaces, at most `max` characters. Not a string: ''.
 */
export function clean(text: unknown, max: number): string {
  if (typeof text !== 'string') {
    return ''
  }

  const flat = text
    .replace(ANSI, ' ')
    .replace(CONTROL, ' ')
    .replace(HIDDEN, '')
    .replace(/\s+/g, ' ')
    .trim()

  return clip(flat, max)
}

/** Cuts a text to `max` characters, ending in an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  if (max <= 0) {
    return ''
  }

  const points = Array.from(text)

  if (points.length <= max) {
    return text
  }

  return `${points.slice(0, max - 1).join('').trimEnd()}\u2026`
}

// A line that says nothing: Markdown marker characters alone, or a code fence
// with its language.
const BARE = /^(?:[\s#>*+\-_`]*|\s*`{3,}[^\s`]*\s*)$/
// A heading, list or quote marker at the start of a line. Each has a space
// after it, so `-flag`, `#123`, `*.ts` and `--help` keep their first character.
const LEAD = /^\s*(?:(?:#{1,6}|[-+*>])\s+)+/
// Bold or italic: one to three asterisks on each side of a text, standing
// where a word could (after a space or an opening bracket, before a space or
// closing punctuation). The text holds no asterisk of its own, and neither
// starts nor ends like a path or a pattern, so the lone asterisks in
// `src/*.ts and docs/*.md`, `2 * 3` and `*args` stay. Nor does it start with
// what closes a bracket or a quote: `COUNT(*)` and `"*"` stay. A span in
// backticks is matched first and kept whole, asterisks and all.
const STRONG =
  /(`[^`]+`)|(^|[\s(\["'])(\*{1,3})(?![\s*./\\,)\]]|["'](?:[\s.,:;!?)\]]|$))((?:[^*`]|`[^`]+`)*?(?:[^\s*`/\\]|`[^`]+`))\3(?=$|\s|[.,:;!?)\]"']+(?:\s|$))/g
// A span in one to three backticks. A backtick with no partner stays.
const CODE = /```([^`]+)```|``([^`]+)``|`([^`]+)`/g

/**
 * The first line of a text that says something, without its Markdown markers:
 * the heading, list or quote marker it opens with, the asterisks around bold
 * or italic text, and the backticks around code. An underscore is never taken
 * for a marker: it is far more often part of a name (`__init__.py`).
 */
export function firstLine(text: unknown, max: number): string {
  if (typeof text !== 'string') {
    return ''
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = BARE.test(raw) ? '' : clean(unmarked(raw), max)

    if (line !== '') {
      return line
    }
  }

  return ''
}

/** A whole text without its Markdown markers or empty lines, up to `max` characters. Its list items keep a dash. */
export function allLines(text: unknown, max: number): string {
  if (typeof text !== 'string') {
    return ''
  }

  const lines: string[] = []
  let length = 0

  for (const raw of text.split(/\r?\n/)) {
    const line = BARE.test(raw) ? '' : clean(unmarked(raw), max)

    if (line === '') {
      continue
    }

    lines.push(/^\s*[-+*]\s/.test(raw) ? `- ${line}` : line)
    length += line.length + 1

    if (length > max) {
      break
    }
  }

  return clip(lines.join('\n'), max)
}

// How long a line of the pane is until it is opened.
const SHORT_WORDS = 8
// One or two words over is left whole: an ellipsis would hide next to nothing.
const SPARE_WORDS = 2
const SHORT_CHARS = 60
// Data with more fields than this is a table and no report: only its first ones are read.
const MAX_FIELDS = 40
// How long ago or for how long, at the end of a line: `(2m)`, `(for 3m)`, `(1h 5m ago)`.
const AGE = / \((?:for )?(?:<1m|\d[\dhm ]*)(?: ago)?\)$/
// Words that leave a text hanging when it ends on them.
const HANGING =
  /^(?:an?|the|and|or|but|nor|of|to|in|on|at|by|for|from|with|as|into|than|that|which|when|where|while|since|if|so|is|are|was|were|be|its|their|this|these|not|no|&&|\|\|?|;)$/i

/**
 * A text in eight words at most, with an ellipsis when that left something
 * out. It ends where a part of the sentence does when there is such a place
 * late enough, and never on a word that leaves it hanging. An age at the end
 * of the text is kept.
 */
export function inShort(text: string): string {
  const age = AGE.exec(text)?.[0] ?? ''
  const said = text.slice(0, text.length - age.length)
  const words = said.split(' ')

  if (words.length <= SHORT_WORDS + SPARE_WORDS && Array.from(said).length <= SHORT_CHARS) {
    return text
  }

  let count = 0
  let length = 0

  for (const word of words.slice(0, SHORT_WORDS)) {
    length += word.length + 1

    if (length > SHORT_CHARS) {
      break
    }

    count += 1
  }

  // A long path or address comes early: a piece of it says more than two words do.
  if (count < 3) {
    return `${clip(said, SHORT_CHARS)}${age}`
  }

  for (let end = count; end >= 5; end--) {
    if (/[.,;:!?)]$/.test(words[end - 1] ?? '')) {
      count = end
      break
    }
  }

  while (count > 3 && HANGING.test(words[count - 1] ?? '')) {
    count -= 1
  }

  const kept = words
    .slice(0, count)
    .join(' ')
    // A bracket that opens and never closes says nothing yet.
    .replace(/^(.{12,}?) \([^)]*$/, '$1')
    .replace(/[\s.,;:!?\u2026-]+$/, '')

  return `${kept}\u2026${age}`
}

/**
 * How many rows a text takes in a column this wide, breaking at spaces. A
 * character outside the plain alphabets counts as two cells, so the answer is
 * never too low.
 */
export function rowsOf(text: string, width: number): number {
  const room = Math.max(1, width)
  let rows = 1
  let used = 0

  for (const word of text.split(' ')) {
    const cells = Array.from(word).reduce((sum, char) => sum + ((char.codePointAt(0) ?? 0) > 0x10ff ? 2 : 1), 0)

    if (used > 0 && used + 1 + cells <= room) {
      used += 1 + cells
      continue
    }

    if (used > 0) {
      rows += 1
    }

    // A word longer than a row runs on over the next ones.
    rows += Math.max(0, Math.ceil(cells / room) - 1)
    used = cells > room ? cells % room || room : cells
  }

  return rows
}

/** A line without the Markdown markers it opens with and the ones that wrap a text. */
function unmarked(line: string): string {
  return line
    .replace(LEAD, '')
    .replace(STRONG, (whole: string, code?: string, before?: string, _stars?: string, text?: string) =>
      code === undefined ? `${before ?? ''}${text ?? ''}` : whole,
    )
    .replace(CODE, '$1$2$3')
}

// What Claude Code calls a worktree, a run or an agent: `worktree-wf_7b708014-88b-18`.
const ID = /^(?:worktree|agent|wf|task|toolu|run)[-_][\w-]*\d[\w-]*$/i
// The same as one of the parts of data put in words.
const ID_PART = /(^|; )(?:[a-z][\w ]{0,39}: )?(?:worktree|agent|wf|toolu)[-_][\w-]*\d[\w-]*(?=; |$)/gim
// What stands before a value in data put in words: `problems: title: `.
const LABELS = /^(?:[a-z][A-Za-z0-9 ]{0,39}: )+/
// Data put in words, by what a person hardly writes: `findings: what: ...`,
// `tried: The old one`, `landed: true; fixed: ...`, and where the first text has
// no label, `cart.ts; wrong: claim: ...` or `It works.; where: ...`.
const IS_DATA = new RegExp(
  ['^@(?:@|[A-Z]|.*?; @)', '; @@', '[.!?]; @'].join('|').replace(/@/g, '[a-z][A-Za-z0-9 ]{0,39}: '),
)
// Where one field of it ends and the next begins.
const NEXT_FIELD = /; (?=[a-z][A-Za-z0-9 ]{0,39}: )/

/** True for data put in words (see inWords), which is always one line. */
function isData(text: string): boolean {
  return !text.trim().includes('\n') && IS_DATA.test(text.trim())
}

/** Text of an agent without the ids among its data. */
export function withoutIds(text: string): string {
  return text.replace(ID_PART, '$1').replace(/^(?:; )+/, '').replace(/(?:; ){2,}/g, '; ')
}

/**
 * The line that says the most about an answer: its first one, or in data put
 * in words the first part that reads like a sentence.
 */
export function headline(answer: string, max: number): string {
  const text = withoutIds(answer)
  const line = firstLine(text, max)

  // Asked of the whole text: a long first field hides from a line that is cut.
  if (text === answer && !isData(text)) {
    return line
  }

  for (const part of clean(text, 2000).split('; ')) {
    const said = part.replace(LABELS, '')

    if (said.split(' ').length > 2) {
      return firstLine(said, max)
    }
  }

  return line
}

/**
 * The start of an answer in whole sentences, at most `max` characters of them,
 * so that nothing is left to open: no ids and no list cut in its middle. Of
 * data put in words it is the first field that reads like a sentence, without
 * its label and without the fields after it. May hold line breaks.
 */
export function inBrief(answer: string, max: number): string {
  const whole = withoutIds(answer)
  // Asked of the whole text here too: a long first field may fill all that is read.
  const fields = isData(whole) ? whole.trim().split(NEXT_FIELD).map(field => field.replace(LABELS, '')) : []
  const said = allLines(fields.find(field => field.split(' ').length > 2) ?? whole, max * 4)

  if (said.length <= max && !said.endsWith('\u2026')) {
    return said
  }

  const room = said.slice(0, max + 1)
  const ends = [...room.matchAll(/[.!?](?=\s)|(?=\n|; )/g)].map(end => end.index + end[0].length)
  const last = ends[ends.length - 1] ?? 0

  return last < 30 ? clip(said, max) : said.slice(0, last)
}

/** `stopped early after 12m`, `looping, made the same call 4 times`. */
export function problemWords(what: string, evidence: string): string {
  return evidence === '' ? what : `${what}${/^(?:after|before) /.test(evidence) ? '' : ','} ${evidence}`
}

/**
 * A text cut to `max` characters from its middle: how an answer starts says
 * what it is about, and what is still open tends to stand at its end.
 */
export function bothEnds(text: string, max: number): string {
  const gap = ' \u2026 '

  if (text.length <= max || max <= gap.length) {
    return clip(text, max)
  }

  const end = Math.floor((max - gap.length) * 0.4)

  // Without half a surrogate pair or a second space on either side of the gap.
  const head = text.slice(0, max - gap.length - end).replace(/[\ud800-\udbff]$/, '')
  const tail = end === 0 ? '' : text.slice(-end).replace(/^[\udc00-\udfff]/, '')

  return `${head.trimEnd()}${gap}${tail.trimStart()}`
}

/**
 * The most each text may take so that together they stay within `max`: the
 * short ones stay whole and the long ones share what is left.
 */
function fairShare(lengths: readonly number[], max: number): number {
  let left = max
  let share = max

  ;[...lengths]
    .sort((a, b) => a - b)
    .forEach((length, index) => {
      share = Math.floor(left / (lengths.length - index))
      left -= Math.min(length, share)
    })

  return Math.max(0, share)
}

/**
 * Data as a person would read it: `$0.045 per hour; region: us-east-2`. The
 * first text needs no label: it is nearly always the result itself. Longer
 * than `max` characters, each of its fields is cut, so that none is left out:
 * the last one may be the one that says what is still open. Never throws.
 */
export function inWords(value: unknown, max: number): string {
  // Twice as much is read: what comes to more than `max` did not fit.
  const whole = wordsOf(value, max * 2, 0, true)

  if (whole.length <= max || typeof value !== 'object' || value === null || Array.isArray(value)) {
    return clean(whole, max)
  }

  const said: string[] = []

  for (const [key, entry] of Object.entries(value).slice(0, MAX_FIELDS)) {
    const words = wordsOf({ [key]: entry }, max, 0, said.length === 0)

    if (words !== '') {
      said.push(words)
    }
  }

  // Each with the `; ` after it.
  const share = fairShare(said.map(words => words.length + 2), max)

  return clean(said.map(words => clean(words, share - 2)).join('; '), max)
}

/** `isFirst` is true where nothing was said before: a text that opens the whole needs no label. */
function wordsOf(value: unknown, max: number, depth: number, isFirst: boolean): string {
  if (typeof value === 'string') {
    const text = clean(value, max)

    // The name of a worktree or an agent says nothing to a person.
    return ID.test(text) ? '' : text
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  if (typeof value !== 'object' || value === null || depth > 4) {
    return ''
  }

  const isList = Array.isArray(value)
  const parts: string[] = []
  let length = 0

  for (const [key, entry] of Object.entries(value)) {
    const words = wordsOf(entry, max, depth + 1, false)

    if (words === '') {
      continue
    }

    const isLead = isFirst && parts.length === 0 && typeof entry === 'string'
    const part = isList || isLead ? words : `${clean(key, 40).replace(/_/g, ' ')}: ${words}`

    parts.push(part)
    length += part.length + 2

    if (length >= max) {
      break
    }
  }

  return clean(parts.join('; '), max)
}

/** An age to the minute, so a drawn brief changes once a minute at most: `<1m`, `3m`, `2h 5m`. */
export function ago(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)

  if (minutes < 1) {
    return '<1m'
  }

  if (minutes < 60) {
    return `${minutes}m`
  }

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60

  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

/** `1 agent`, `3 agents`. */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** A token count in short form: `950`, `4.1k`, `12k`, `1.3M`. */
export function kilo(n: number): string {
  const value = Math.max(0, Math.round(n))

  if (value < 1000) {
    return String(value)
  }

  // From 999,500 the thousands would round to `1000k`: that is `1M`.
  if (value < 999_500) {
    const thousands = value / 1000

    return `${thousands < 10 ? trimZero(thousands.toFixed(1)) : Math.round(thousands)}k`
  }

  return `${trimZero((value / 1_000_000).toFixed(1))}M`
}

function trimZero(text: string): string {
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** A short stable hash of a text (FNV-1a, 32 bits, hex). */
export function hash(text: string): string {
  let value = 0x811c9dc5

  for (let i = 0; i < text.length; i += 1) {
    value ^= text.charCodeAt(i)
    value = Math.imul(value, 0x01000193)
  }

  return (value >>> 0).toString(16).padStart(8, '0')
}

/**
 * JSON with every object's keys sorted, so two inputs that say the same thing
 * spell the same. Plain data only; anything nested past 12 levels reads as null.
 */
export function stable(value: unknown, depth = 0): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }

  if (depth >= 12) {
    return 'null'
  }

  if (Array.isArray(value)) {
    return `[${value.map(item => stable(item, depth + 1)).join(',')}]`
  }

  const record = value as Record<string, unknown>
  const parts: string[] = []

  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) {
      parts.push(`${JSON.stringify(key)}:${stable(record[key], depth + 1)}`)
    }
  }

  return `{${parts.join(',')}}`
}

/** An absolute path with `.` and `..` folded; a relative one is read from `cwd`. */
export function resolvePath(path: string, cwd: string | undefined): string {
  const joined = path.startsWith('/') || cwd === undefined ? path : `${cwd}/${path}`
  const isAbsolute = joined.startsWith('/')
  const kept: string[] = []

  for (const part of joined.split('/')) {
    if (part === '' || part === '.') {
      continue
    }

    if (part === '..') {
      kept.pop()
      continue
    }

    kept.push(part)
  }

  return `${isAbsolute ? '/' : ''}${kept.join('/')}`
}

/** A path as short as it can be shown: from `cwd` when it is inside it, else its last three parts. */
export function shortPath(path: string, cwd: string | undefined): string {
  if (cwd !== undefined && cwd !== '' && path.startsWith(`${cwd.replace(/\/+$/, '')}/`)) {
    return path.slice(cwd.replace(/\/+$/, '').length + 1)
  }

  const parts = path.split('/').filter(part => part !== '')

  return parts.length <= 3 ? path : `.../${parts.slice(-3).join('/')}`
}
