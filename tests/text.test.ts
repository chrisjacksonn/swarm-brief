import { describe, expect, test } from 'claude-code/testing'

import {
  ago,
  clean,
  clip,
  firstLine,
  hash,
  kilo,
  plural,
  resolvePath,
  shortPath,
  stable,
} from '../hooks/text'

describe('clean', () => {
  test('flattens line breaks and repeated spaces', () => {
    expect(clean('  one\n\ttwo   three \r\n', 50)).toBe('one two three')
  })

  test('removes terminal escape sequences and control characters', () => {
    expect(clean('\u001b[31mred\u001b[0m \u0007bell\u0000', 50)).toBe('red bell')
    expect(clean('\u001b]0;title\u0007shown', 50)).toBe('shown')
  })

  test('removes invisible and direction-changing characters', () => {
    expect(clean('a\u200bb\u202ec', 50)).toBe('abc')
  })

  test('is empty for anything that is not a string', () => {
    expect(clean(undefined, 10)).toBe('')
    expect(clean(42, 10)).toBe('')
    expect(clean({ a: 1 }, 10)).toBe('')
  })

  test('cuts to the limit with an ellipsis', () => {
    expect(clean('abcdefghij', 5)).toBe('abcd\u2026')
    expect(clean('abcde', 5)).toBe('abcde')
  })
})

describe('clip', () => {
  test('keeps a short text and never splits a surrogate pair', () => {
    expect(clip('ok', 5)).toBe('ok')
    expect(clip('\u{1F600}\u{1F600}\u{1F600}', 2)).toBe('\u{1F600}\u2026')
    expect(clip('anything', 0)).toBe('')
  })
})

describe('firstLine', () => {
  test('skips blank lines and Markdown markers', () => {
    expect(firstLine('\n\n## Summary\nMore', 40)).toBe('Summary')
    expect(firstLine('- **Found** `two` bugs', 40)).toBe('Found two bugs')
    expect(firstLine('', 40)).toBe('')
    expect(firstLine(null, 40)).toBe('')
  })
})

describe('ago', () => {
  test('counts in whole minutes and hours', () => {
    expect(ago(0)).toBe('<1m')
    expect(ago(59_999)).toBe('<1m')
    expect(ago(60_000)).toBe('1m')
    expect(ago(7 * 60_000 + 30_000)).toBe('7m')
    expect(ago(60 * 60_000)).toBe('1h')
    expect(ago(125 * 60_000)).toBe('2h 5m')
    expect(ago(-5)).toBe('<1m')
  })
})

describe('plural and kilo', () => {
  test('pick the right word and a short number', () => {
    expect(plural(1, 'agent', 'agents')).toBe('1 agent')
    expect(plural(0, 'agent', 'agents')).toBe('0 agents')
    expect(kilo(950)).toBe('950')
    expect(kilo(4100)).toBe('4.1k')
    expect(kilo(4000)).toBe('4k')
    expect(kilo(12_345)).toBe('12k')
    expect(kilo(1_250_000)).toBe('1.3M')
  })
})

describe('hash and stable', () => {
  test('the same text hashes the same, a different one differently', () => {
    expect(hash('npm test')).toBe(hash('npm test'))
    expect(hash('npm test')).not.toBe(hash('npm test '))
    expect(hash('x')).toHaveLength(8)
  })

  test('key order does not change the spelling', () => {
    expect(stable({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe(stable({ a: [2, { c: 3, d: 4 }], b: 1 }))
    expect(stable({ a: 1 })).not.toBe(stable({ a: 2 }))
    expect(stable({ a: undefined, b: null })).toBe('{"b":null}')
    expect(stable('text')).toBe('"text"')
  })
})

describe('paths', () => {
  test('a relative path is read from the working folder', () => {
    expect(resolvePath('src/a.ts', '/repo')).toBe('/repo/src/a.ts')
    expect(resolvePath('/abs/./b/../c.ts', '/repo')).toBe('/abs/c.ts')
    expect(resolvePath('a.ts', undefined)).toBe('a.ts')
  })

  test('a path is shown from the working folder when it is inside it', () => {
    expect(shortPath('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
    expect(shortPath('/repo/src/a.ts', '/repo/')).toBe('src/a.ts')
    expect(shortPath('/other/deep/down/here/a.ts', '/repo')).toBe('.../down/here/a.ts')
    expect(shortPath('/a/b.ts', undefined)).toBe('/a/b.ts')
  })
})
