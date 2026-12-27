// `/swarm-brief demo`: an invented swarm that builds a small web shop, so that a
// person can see what the pane does without starting an agent. Pure: no clock.
//
// To change the story, edit the two tables below. Everything else follows.

import type { Agent, Call, Finding, Limits, Memo, Problem } from '../types'

import { buildBrief, swarmMark } from './brief'
import { findProblems } from './checks'
import { fingerprint } from './written'

/** How long the demo takes, in seconds. The last agent ends a little earlier. */
export const DEMO_SECONDS = 45

/** One second of the demo is this many seconds of the swarm's time. */
export const DEMO_SPEED = 20

// ---------------------------------------------------------------------------
// The story. Every time is in seconds of the demo.
// ---------------------------------------------------------------------------

/** One thing an agent does, from `at` until the next one starts. */
type Deed = {
  at: number
  /** Reads on after the agent's name: `writing the cart total`. */
  what: string
  /** The files it changes, counted once it is done. Two agents at work on the same file would clash. */
  edits?: string[]
  /** The command it runs, for one that fails. The same one three times in a row is a loop. */
  fails?: string
  /** What the person must allow first, and when they do. */
  asks?: { what: string; until: number }
}

type Role = {
  /** Its step and its part, the way hooks/parts.ts reads a name. */
  who: string
  from: number
  to: number
  does: Deed[]
  /** Its result in a few words, and what opening it adds. */
  says: string
  more: string
  /** Left out: it is done and all is well. */
  ends?: 'found a problem' | 'fixed it' | 'failed'
}

const SWARM: Role[] = [
  {
    who: 'build catalog',
    from: 0,
    to: 8,
    does: [
      { at: 0, what: 'drafting the product list', edits: ['catalog/list.tsx', 'catalog/products.json'] },
      { at: 4, what: 'adding photos and prices', edits: ['catalog/card.tsx', 'catalog/photo.tsx'] },
    ],
    says: 'Products show photos and prices',
    more: 'The list loads in pages. A product with no photo gets a plain tile.',
  },
  {
    who: 'build checkout',
    from: 0,
    to: 11,
    does: [
      { at: 0, what: 'writing the cart total', edits: ['cart/total.ts', 'cart/coupon.ts', 'cart/total.test.ts'] },
      { at: 6, what: 'adding the payment form', edits: ['cart/form.tsx', 'cart/pay.ts'] },
    ],
    says: 'Cart and payment form work',
    more: 'Totals include tax and coupons. A payment that is refused keeps the cart as it was.',
  },
  {
    who: 'build search',
    from: 2,
    to: 13,
    does: [
      { at: 2, what: 'indexing the product names', edits: ['search/index.ts', 'search/words.ts'] },
      { at: 8, what: 'putting the best match first', edits: ['search/rank.ts', 'search/box.tsx'] },
    ],
    says: 'Search finds products by name',
    more: 'It looks at names first and at descriptions after that.',
  },
  {
    who: 'build emails',
    from: 3,
    to: 10,
    does: [
      { at: 3, what: 'writing the receipt email', edits: ['emails/receipt.tsx', 'emails/layout.tsx'] },
      { at: 7, what: 'sending a test receipt', edits: ['emails/send.ts'] },
    ],
    says: 'Receipts go out once per order',
    more: 'A receipt that cannot be sent is tried again later.',
  },
  {
    who: 'build login',
    from: 5,
    to: 17,
    does: [
      { at: 5, what: 'building the sign-in form', edits: ['login/form.tsx', 'login/session.ts'] },
      { at: 11, what: 'adding the password reset', edits: ['login/reset.ts'] },
    ],
    says: 'Sign-in and password reset are built',
    more: 'Not tested against real accounts yet.',
  },
  {
    who: 'test catalog',
    from: 8,
    to: 14,
    does: [
      { at: 8, what: 'opening every product page' },
      { at: 11, what: 'checking prices on a small screen', edits: ['catalog/list.test.tsx'] },
    ],
    says: 'Every product page opens',
    more: 'Prices stay readable on a phone.',
  },
  {
    who: 'attack checkout (1)',
    from: 11,
    to: 18,
    does: [
      { at: 11, what: 'paying with an empty cart' },
      { at: 15, what: 'stacking coupons in the cart' },
    ],
    says: 'Two coupons push the total below zero',
    more: 'Add one cheap product, then two coupons. The shop would owe the customer money.',
    ends: 'found a problem',
  },
  {
    who: 'review emails',
    from: 17,
    to: 23,
    does: [
      { at: 17, what: 'reading the receipt out loud' },
      { at: 20, what: 'checking the links in the receipt' },
    ],
    says: 'Receipts read well, links work',
    more: 'The order number stands at the top, where people look for it.',
  },
  {
    who: 'test search',
    from: 13,
    to: 25,
    does: [
      { at: 13, what: 'searching with typos' },
      { at: 19, what: 'timing the slowest searches', edits: ['search/typos.test.ts'] },
    ],
    says: 'Typos still find the right product',
    more: 'The slowest search answered before the page had finished drawing.',
  },
  {
    who: 'test login',
    from: 17,
    to: 42,
    does: [
      { at: 17, what: 'writing the login tests', edits: ['login/login.test.ts'] },
      { at: 22, what: 'running the login tests', fails: 'npm test login' },
      { at: 25, what: 'running the login tests', fails: 'npm test login' },
      { at: 28, what: 'running the login tests', fails: 'npm test login' },
      { at: 31, what: 'running the login tests', fails: 'npm test login' },
      { at: 34, what: 'running the login tests', fails: 'npm test login' },
      { at: 38, what: 'looking for the test database' },
    ],
    says: 'no test database is running',
    more: 'The login tests need one to sign in against. Start it, then run npm test login again.',
    ends: 'failed',
  },
  {
    who: 'fix checkout',
    from: 21,
    to: 28,
    does: [
      { at: 21, what: 'reading the coupon code' },
      { at: 24, what: 'stopping the total at zero', edits: ['cart/coupon.ts', 'cart/coupon.test.ts'] },
    ],
    says: 'The total now stops at zero',
    more: 'A second coupon is refused with a short note. A new test covers it.',
    ends: 'fixed it',
  },
  {
    who: 'deploy',
    from: 23,
    to: 39,
    does: [
      { at: 23, what: 'packing the shop for staging', edits: ['deploy/staging.yml'] },
      {
        at: 28.5,
        what: 'pushing to staging',
        asks: { what: 'wants to run git push origin staging', until: 35 },
      },
      { at: 37, what: 'opening the shop on staging' },
    ],
    says: 'The shop is live on staging',
    more: 'The front page, the search and the checkout all open there.',
  },
]

// What the summary says from when on. Each must stay true until the next one
// starts, and name no part as fine that needs a look. No numbers.
const SUMMARIES: { at: number; says: string }[] = [
  { at: 0, says: 'The shop is being built part by part. Nothing needs you yet.' },
  { at: 18, says: 'An attack found a coupon bug in checkout. Catalog, search and emails are going well.' },
  { at: 29, says: 'Checkout is fixed. Deploy waits for your go-ahead, and login has yet to pass its tests.' },
  { at: 35, says: 'Nearly there. Deploy has your go-ahead, but the login tests keep failing.' },
  { at: 42, says: 'The shop is built and live on staging. The login tests still need a database.' },
]

// ---------------------------------------------------------------------------
// From the story to what the tracker would hold
// ---------------------------------------------------------------------------

const FOLDER = '/shop'
const NUMBER = 1

/**
 * The invented swarm `seconds` after the demo began. `start` is the time it
 * began, in ms. The brief of it is made at `start + seconds * 1000 * DEMO_SPEED`,
 * and its agents belong to swarm 1. Any second will do, in any order.
 */
export function demoAt(
  seconds: number,
  start: number,
  limits: Limits,
): { agents: Agent[]; problems: Problem[]; memo: Memo } {
  const timeOf = (second: number) => start + second * 1000 * DEMO_SPEED
  const now = timeOf(seconds)
  // No real agent has an id like these.
  const cast = SWARM.map((role, index) => ({ role, id: `demo-${index + 1}` })).filter(
    ({ role }) => role.from <= seconds,
  )
  const agents = cast.map(({ role, id }) => agentOf(role, id, seconds, timeOf))
  // The real checks judge it, so the demo shows what the pane would really say.
  const problems = findProblems(agents, limits, now)
  const memo: Memo = {
    since: start,
    lookedAt: start,
    notified: [],
    tokens: { calls: 0, input: 0, output: 0 },
    written: null,
    writtenFor: null,
    told: Object.fromEntries(agents.map(agent => [agent.id, fingerprint(agent, '')])),
    finalFor: null,
    writeError: null,
  }
  const summary = SUMMARIES.filter(one => one.at <= seconds).at(-1)

  if (summary !== undefined) {
    const findings = cast.filter(({ role }) => role.to <= seconds && role.ends !== 'failed').map(findingOf)
    const input = { agents, swarm: NUMBER, problems, memo, limits, now }

    memo.written = { at: timeOf(summary.at), read: summary.says, findings, counts: '' }
    // As if written this very moment, or the pane would take it for an old one and
    // say something plainer. The table sees to it that what it says still holds.
    memo.written = { ...memo.written, counts: buildBrief(input).counts, mark: swarmMark(input) }
  }

  return { agents, problems, memo }
}

function findingOf({ role, id }: { role: Role; id: string }): Finding {
  return { agentIds: [id], text: role.says, isOpen: role.ends === 'found a problem', isFix: role.ends === 'fixed it' }
}

/** One agent of the story as the tracker would hold it at that second. */
function agentOf(role: Role, id: string, seconds: number, timeOf: (second: number) => number): Agent {
  const isOver = role.to <= seconds
  const begun = role.does
    .map((deed, index) => ({ ...deed, id: `${id}-call-${index + 1}`, until: role.does[index + 1]?.at ?? role.to }))
    .filter(deed => deed.at <= seconds)
  const past = begun.filter(deed => deed.until <= seconds)
  const latest = begun.at(-1)
  const callOf = (deed: (typeof begun)[number]): Call => ({
    id: deed.id,
    tool: deed.edits === undefined ? 'Bash' : 'Edit',
    sig: deed.fails ?? deed.what,
    summary: deed.fails ?? deed.what,
    about: deed.what,
    startedAt: timeOf(deed.at),
    ...(deed.until <= seconds ? { endedAt: timeOf(deed.until), failed: deed.fails !== undefined } : {}),
  })

  return {
    id,
    name: role.who,
    description: role.who,
    type: 'general-purpose',
    cwd: FOLDER,
    isListed: true,
    isWorkflow: false,
    state: !isOver ? 'running' : role.ends === 'failed' ? 'failed' : 'completed',
    startedAt: timeOf(role.from),
    lastActivityAt: timeOf(isOver ? role.to : (latest?.at ?? role.from)),
    tokenCount: 0,
    ...(latest === undefined ? {} : { doing: { what: latest.what, at: timeOf(latest.at) } }),
    running: begun.filter(deed => deed.until > seconds).map(callOf),
    recent: past.map(callOf),
    edited: Object.fromEntries(
      past.flatMap(deed => (deed.edits ?? []).map(file => [`${FOLDER}/${file}`, timeOf(deed.until)])),
    ),
    asks: begun.flatMap(({ id: call, at, asks }) =>
      asks !== undefined && seconds < asks.until ? [{ id: call, what: asks.what, since: timeOf(at) }] : [],
    ),
    ...(isOver ? { endedAt: timeOf(role.to), answer: `${role.says}\n\n${role.more}` } : {}),
    swarm: NUMBER,
  }
}
