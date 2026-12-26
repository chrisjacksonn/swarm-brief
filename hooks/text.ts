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

/** The first line of a text that says something, without Markdown markers. */
export function firstLine(text: unknown, max: number): string {
  if (typeof text !== 'string') {
    return ''
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = clean(raw.replace(/^[\s#>*+-]+/, '').replace(/[*_`]{1,3}/g, ''), max)

    if (line !== '') {
      return line
    }
  }

  return ''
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

  if (value < 1_000_000) {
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
