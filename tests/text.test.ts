import { describe, expect, test } from 'claude-code/testing'

import {
  headline,
  problemWords,
  withoutIds,
  ago,
  allLines,
  bothEnds,
  clean,
  clip,
  firstLine,
  hash,
  inBrief,
  inShort,
  inWords,
  kilo,
  plural,
  resolvePath,
  rowsOf,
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

  test('takes off the marker a line opens with', () => {
    for (const marker of ['#', '######', '-', '*', '+', '>', '  -', '> -']) {
      expect(firstLine(`${marker} Title`, 40)).toBe('Title')
    }
  })

  test('takes off the asterisks around a text, and the backticks around code', () => {
    expect(firstLine('**Result:** all good', 80)).toBe('Result: all good')
    expect(firstLine('*done*', 80)).toBe('done')
    expect(firstLine('***All done***, see (*below*).', 80)).toBe('All done, see (below).')
    expect(firstLine('**"Fix login"** and **3** of **4** bugs', 80)).toBe('"Fix login" and 3 of 4 bugs')
    expect(firstLine('Use `npm test` and ``src/*.ts``', 80)).toBe('Use npm test and src/*.ts')
    // What is inside a code span is not Markdown.
    expect(firstLine('`**kwargs**` in **`src/a.ts`**', 80)).toBe('**kwargs** in src/a.ts')
  })

  test('keeps every character that only looks like a marker', () => {
    const lines = [
      'Updated user_profile.py and test_user_profile.py',
      'Set DATABASE_URL in src/*.ts and __init__.py',
      '-flag',
      '#123',
      '--help',
      '*.ts',
      '2 * 3 * 4',
      '#Title',
      '>=80%',
      'Matches *.ts, **/*.tsx and src/**',
      'def f(*args, **kwargs) forwards *args, **kwargs',
      // A lone asterisk in brackets or quotes marks nothing, twice in a line or not.
      'COUNT(*) was 5 and COUNT(*) is 3',
      'SELECT *, COUNT(*) FROM users',
      'Set origins to "*" and methods to "*"',
      '**not closed',
      'one ` alone',
    ]

    for (const line of lines) {
      expect(firstLine(line, 80)).toBe(line)
    }
  })

  test('skips lines of markers alone, and a lone code fence', () => {
    for (const skipped of ['```', '```ts', '---', '***', '**', '- ', '>', '#', '` `', '   ']) {
      expect(firstLine(`${skipped}\nconst a = 1`, 80)).toBe('const a = 1')
      expect(firstLine(`${skipped}\r\nconst a = 1`, 80)).toBe('const a = 1')
      expect(firstLine(skipped, 80)).toBe('')
    }
  })

  test('is one line, cut to the limit once its markers are gone', () => {
    expect(firstLine('**one** two three\nmore', 7)).toBe('one tw\u2026')
    expect(firstLine('**seven77**', 7)).toBe('seven77')
  })

  test('is not slowed down by a line made of markers', () => {
    // Long enough that reading it over and over would take minutes.
    for (const unit of ['*', '`', '*a', ' *a`', '**a** ', ' *`*`', '(*[', '"*"', '``*', '# ', '\u001b]']) {
      const startedAt = Date.now()

      firstLine(`x${unit.repeat(200_000)}`, 200)
      firstLine(unit.repeat(200_000), 200)
      expect(Date.now() - startedAt).not.toBeGreaterThan(2000)
    }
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

  test('a number that would round up to 1000k is 1M', () => {
    expect(kilo(999)).toBe('999')
    expect(kilo(1000)).toBe('1k')
    expect(kilo(9_960)).toBe('10k')
    expect(kilo(999_499)).toBe('999k')
    expect(kilo(999_500)).toBe('1M')
    expect(kilo(999_999)).toBe('1M')
    expect(kilo(1_000_000)).toBe('1M')
    expect(kilo(0)).toBe('0')
    expect(kilo(-5)).toBe('0')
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

describe('inWords', () => {
  test('data reads like a sentence of its parts', () => {
    const result = { summary: 'NAT gateway is $0.045 per hour', per_region: ['us-east-1', 'us-east-2'], checked: true, count: 3 }

    expect(inWords(result, 200)).toBe(
      'NAT gateway is $0.045 per hour; per region: us-east-1; us-east-2; checked: true; count: 3',
    )
    expect(inWords([{ fact: 'a' }, { fact: 'b' }], 200)).toBe('fact: a; fact: b')
  })

  test('says nothing for nothing, and stays within its length', () => {
    for (const empty of [null, undefined, {}, [], { a: null, b: '' }]) {
      expect(inWords(empty, 100)).toBe('')
    }

    expect(Array.from(inWords(Array.from({ length: 5000 }, () => ({ fact: 'x'.repeat(50) })), 300)).length).toBe(300)

    const loop: Record<string, unknown> = { name: 'round' }

    loop.self = loop
    expect(inWords(loop, 100)).toMatch(/^round/)
  })

  test('data that is too long keeps a piece of every field, and the short ones whole', () => {
    const result = {
      landed: true,
      fixed: Array.from({ length: 40 }, (_, i) => `case ${i} of the cart adds up now`),
      story: 'y'.repeat(5000),
      refused: ['The refund is still wrong: it is outside my folder.'],
    }
    const words = inWords(result, 1000)

    expect(words.length).toBeLessThanOrEqual(1000)
    expect(words.length).toBeGreaterThan(900)
    expect(words).toMatch(/^landed: true; fixed: case 0 of the cart/)
    expect(words).toContain('; story: yyy')
    expect(words).toEndWith('; refused: The refund is still wrong: it is outside my folder.')
  })
})

describe('bothEnds', () => {
  test('cuts a text in its middle, and leaves a short one alone', () => {
    expect(bothEnds('short', 20)).toBe('short')
    expect(bothEnds('Fixed the cart. Not fixed: the refund.', 25)).toBe('Fixed the cart \u2026 refund.')
    expect(bothEnds('x'.repeat(50), 2)).toBe('x\u2026')
  })

  test('never leaves half a character', () => {
    for (let max = 5; max < 30; max += 1) {
      expect(bothEnds('\u{1F600}'.repeat(30), max)).not.toMatch(/(?<![\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])/)
    }
  })
})

describe('headline', () => {
  test('data starts at the first part that reads like a sentence, without ids and labels', () => {
    const cases: Record<string, string> = {
      'worktree-wf_7b708014-88b-18; problems: title: On the third run it hangs; severity: high': 'On the third run it hangs',
      'landed: true; fixed: Downtime and stuck versus slow are told apart; tests: 12': 'Downtime and stuck versus slow are told apart',
      'landed: true; works: crosscheck/check.py was run on both sets': 'crosscheck/check.py was run on both sets',
      'branch: worktree-wf_77984d34-ded-7; landed: true; count: 3': 'landed: true; count: 3',
      // One that is long enough to hide the field after it.
      [`findings: what: ${'Step 5 wipes out what it saved '.repeat(3).trim()}; where: guide.md`]: 'Step 5 wipes out what it saved '.repeat(3).trim(),
    }

    for (const [answer, said] of Object.entries(cases)) {
      expect(headline(answer, 100)).toBe(said)
    }
  })

  test('prose is its first line, whatever stands in it', () => {
    for (const prose of [
      'Fixed: the total stops at zero; a test covers it',
      'Two bugs found; both are in cart.ts',
      'The agent-based run took 5 minutes; nothing failed',
      'note: see the log for what failed',
    ]) {
      expect(headline(prose, 100)).toBe(prose)
      expect(withoutIds(prose)).toBe(prose)
    }

    expect(headline('## Done\nAll tests pass.', 100)).toBe('Done')
    expect(headline('', 100)).toBe('')
  })

  test('ids go wherever they stand among data', () => {
    expect(withoutIds('landed: true; branch: worktree-wf_77984d34-ded-7; count: 3')).toBe('landed: true; count: 3')
    expect(withoutIds('worktree-wf_77984d34-ded-7')).toBe('')
    expect(inWords({ branch: 'worktree-wf_77984d34-ded-7', landed: true, fixed: 'The total' }, 200)).toBe('landed: true; fixed: The total')
  })
})

describe('problemWords', () => {
  test('how long it worked needs no comma, what it did does', () => {
    expect(problemWords('stopped early', 'after 12m')).toBe('stopped early after 12m')
    expect(problemWords('stopped early', 'before it finished')).toBe('stopped early before it finished')
    expect(problemWords('looping', 'made the same call 4 times')).toBe('looping, made the same call 4 times')
    expect(problemWords('failed', '')).toBe('failed')
  })
})

describe('allLines', () => {
  test('a whole answer keeps its lines and loses its Markdown', () => {
    expect(allLines('## Result\n\n- **Lodash** is behind.\n- `ws` is not\n\nNothing else.', 200)).toBe(
      'Result\n- Lodash is behind.\n- ws is not\nNothing else.',
    )
    expect(allLines(undefined, 200)).toBe('')
    expect(Array.from(allLines('word '.repeat(50) + '\n' + 'more '.repeat(5000), 300)).length).toBeLessThanOrEqual(300)
  })
})

describe('rowsOf', () => {
  test('counts the rows of a text that breaks at spaces', () => {
    expect(rowsOf('one two', 10)).toBe(1)
    expect(rowsOf('one two three', 10)).toBe(2)
    expect(rowsOf('one two three four', 10)).toBe(2)
    expect(rowsOf('x'.repeat(25), 10)).toBe(3)
    expect(rowsOf('ab ' + 'x'.repeat(10), 10)).toBe(2)
    // Wide characters take two cells each.
    expect(rowsOf('\u4e2d'.repeat(6), 10)).toBe(2)
    expect(rowsOf('', 10)).toBe(1)
    expect(rowsOf('a b', 0)).toBe(2)
  })
})

describe('inShort', () => {
  test('eight words at most, ending where the sentence lets it', () => {
    const cases: Record<string, string> = {
      'Work out when each write was confirmed, lost or unknown in every run': 'Work out when each write was confirmed\u2026',
      'Both pages were fetched successfully (HTTP 200). The quotes below are exact.': 'Both pages were fetched successfully (HTTP 200)\u2026',
      'stalled, quiet for 6m with no tool running (a workflow agent: its end may go unreported)':
        'stalled, quiet for 6m with no tool running\u2026',
      'Run each mutation against the fast tests in the working tree': 'Run each mutation against the fast tests\u2026',
      'Verbatim quotes gathered (async ElastiCache replication and what it means)': 'Verbatim quotes gathered\u2026',
    }

    for (const [text, short] of Object.entries(cases)) {
      expect(inShort(text)).toBe(short)
    }
  })

  test('a text that is short already is left alone', () => {
    for (const text of ['', 'finished', 'looping, `npm test` failed 4 times in a row', 'All quotes match the live pages.', 'go test ./... (for 3m)']) {
      expect(inShort(text)).toBe(text)
    }
  })

  test('how long it has been is kept', () => {
    expect(inShort('wants to run git push origin main --force-with-lease --tags now (9m)')).toBe(
      'wants to run git push origin main --force-with-lease\u2026 (9m)',
    )
    expect(inShort('Time each test, and see what changed since the notes were written (1h 5m ago)')).toBe(
      'Time each test, and see what changed\u2026 (1h 5m ago)',
    )
  })

  test('a long path or address is cut, not dropped', () => {
    const short = inShort(`cat ${'folder/'.repeat(20)}file.ts`)

    expect(short).toMatch(/^cat folder\/folder/)
    expect(Array.from(short).length).toBe(60)
  })
})

describe('inBrief', () => {
  test('a short answer is kept whole', () => {
    expect(inBrief('All quotes match.\n\n- One.\n- Two.', 260)).toBe('All quotes match.\n- One.\n- Two.')
    expect(inBrief('', 260)).toBe('')
  })

  test('a long one ends where a sentence does', () => {
    const said = inBrief(`The refund page charges tax twice. The export drops the last row. ${'word '.repeat(200)}`, 100)

    expect(said).toBe('The refund page charges tax twice. The export drops the last row.')
  })

  test('data starts without its labels and ends before the next field, however long the first one is', () => {
    const what = `Step 5 can wipe out what it just saved. ${'It runs twice and keeps the last copy only. '.repeat(3)}`.trim()
    const long = `Method: the old writer and main in one test. ${'Both had the same outages. '.repeat(60)}`.trim()

    expect(inBrief(inWords({ findings: [{ what, where: 'guide.md:165, if s := p.state(ctx); s != nil {' }] }, 8000), 240)).toBe(what)
    expect(inBrief(inWords({ landed: true, root_cause: 'The total is read too early.', filePath: 'cart.ts:4' }, 8000), 240)).toBe(
      'The total is read too early.',
    )
    expect(inBrief(inWords({ tried: [long], median: 'Four seconds against three.' }, 8000), 240)).toMatch(/^Method: the old writer .*outages\.$/)
    // The other fields were empty, or the first text stands without a label.
    expect(inBrief(inWords({ findings: [], tried: ['The old writer keeps up.'], open: [] }, 8000), 240)).toBe('The old writer keeps up.')
    expect(inBrief(inWords({ file: 'facts/drivers.md', wrong: [{ claim: 'The client retries twice.' }] }, 8000), 240)).toBe(
      'The client retries twice.',
    )
    expect(inBrief(inWords({ answer: 'All four are fine.', confidence: 'high' }, 8000), 240)).toBe('All four are fine.')
    // Nothing in it reads like a sentence: then the labels are all that explains it.
    expect(inBrief('landed: true; count: 3', 240)).toBe('landed: true; count: 3')
  })

  test('a sentence with a colon in it is left as it was', () => {
    for (const prose of ['note: see the log for what failed', 'Fixed: the total stops at zero; a test covers it', 'done: all of it\nnext: docs; then: tests']) {
      expect(inBrief(prose, 240)).toBe(prose)
    }
  })

  test('one without an end in reach is cut at a word', () => {
    const said = inBrief('word '.repeat(200), 60)

    expect(said.length <= 60).toBe(true)
    expect(said).toMatch(/word\u2026$/)
  })
})
