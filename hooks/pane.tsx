// Draws the brief in the pane. The words are made in brief.ts: nothing here changes them.

import type { ElementTable, RenderElement } from 'claude-code'

import type { Brief, Mark, Part, Step } from '../types'

import { COMMAND_SIGN, earlierNote, settledNote, stoppedNote } from './brief'
import { rowsOf } from './text'

/** The elements the pane draws with: the table of every surface has these three. */
export type PaneElements = Pick<ElementTable, 'Box' | 'Text' | 'Button'>

/** Where the pane is drawn, which of its rows the person opened, and what an opened one says. */
export type PaneView = {
  surface: string
  /** Cells across the pane's body. */
  columns: number
  open: readonly string[]
  onToggle: (key: string) => unknown
  /** All there is to say of one agent. '' when it is not known any more. May hold line breaks. */
  detail: (agentId: string) => string
  /** Puts the agent on screen, or where that cannot be, a message about it in the main chat's prompt. */
  onGo: (agentId: string) => unknown
}

// The most rows a section shows until the person asks for the rest. What is in
// progress and fine is one line until then, and so is what was stopped on purpose.
const ROWS = { look: 12, progress: 0, stopped: 0, settled: 5, earlier: 0 } as const
// The most rows it ever shows, and the most agents of one part. One pane may
// draw 100,000 characters in all, and what stands last would be lost past it.
const MOST_ROWS = 100
const MOST_STEPS = 40
// The most rows open at once. The oldest closes by itself past it, for the same reason.
const MAX_OPEN = 10
// The rows a text takes until it is opened.
const CLOSED_ROWS = 2
// The rows a shell command takes in an opened row.
const COMMAND_ROWS = 2
// The widest the column of names gets.
const NAME_CELLS = 20
// The widest one agent's block in the strip gets.
const BLOCK_CELLS = 3

const MARKS = {
  needs: { sign: '!', color: 'warning' },
  wrong: { sign: '\u2715', color: 'error' },
  done: { sign: '\u2713', color: 'success' },
  working: { sign: '\u00b7', color: 'inactive' },
  stopped: { sign: '-', color: 'subtle' },
} as const satisfies Record<Mark, { sign: string; color: string }>

/** What a row is remembered by once it is opened: a part, one agent of it, or the rest of a section. */
export const partKey = (part: string): string => `part:${part}`
export const stepKey = (agentId: string): string => `step:${agentId}`
const allKey = (section: string): string => `all:${section}`

/** The opened rows after a press on one: opened, or closed again. */
export function toggled(open: readonly string[], key: string): string[] {
  if (open.includes(key)) {
    return open.filter(one => one !== key)
  }

  // A section that is shown whole does not count: it holds no text of its own.
  const isAll = (one: string) => one.startsWith('all:')

  return [...open.filter(isAll), ...open.filter(one => !isAll(one)).slice(isAll(key) ? -MAX_OPEN : 1 - MAX_OPEN), key]
}

/**
 * The pane's whole tree, top to bottom: how many agents on how many parts, the
 * counts, a strip with a block for each agent and the summary, which all stay
 * in sight while the groups of parts under them scroll, then the stale note
 * and the Caught up button beside the brief's own token use. A part opens on a click to the agents that worked on it, and an
 * agent to all it said.
 */
export function drawPane(
  ui: PaneElements,
  brief: Brief | null,
  onCaughtUp: () => unknown,
  view: PaneView,
): RenderElement {
  const { Box, Text, Button } = ui

  if (brief === null || !brief.hasAgents) {
    return (
      <Box flexDirection="column">
        <Text dimColor>No subagents yet. The brief fills in when agents start.</Text>
      </Box>
    )
  }

  // One stored by an earlier version of the mod has none.
  const earlier = brief.earlier ?? []
  const isFolded = brief.settled.length > ROWS.settled && !view.open.includes(allKey('settled'))
  // One width for the names of every group, so that the texts line up.
  const named = [
    ...brief.look,
    ...(view.open.includes(allKey('progress')) ? brief.progress : []),
    ...(view.open.includes(allKey('stopped')) ? brief.stopped : []),
    ...(isFolded ? [] : brief.settled),
    ...(view.open.includes(allKey('earlier')) ? earlier : []),
  ]
  const longest = Math.max(0, ...named.map(part => Array.from(part.name).length))
  const width = Math.min(longest, NAME_CELLS, Math.max(8, Math.floor(view.columns * 0.3)))

  return (
    <Box flexDirection="column">
      <Text weight="bold" color={brief.isOver ? 'success' : undefined}>
        {brief.title}
      </Text>
      {brief.counts !== '' && <Text>{brief.counts}</Text>}
      {strip(ui, brief.strip, view.columns - 1)}
      {brief.summary !== '' && (
        <Box marginTop={1}>
          <Text>
            <Text weight="bold">Summary:</Text>
            {` ${brief.summary}`}
          </Text>
        </Box>
      )}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
        {brief.look.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text weight="bold" color="warning">
              {brief.isOver ? 'LEFT FOR YOU' : 'NEEDS A LOOK'}
            </Text>
            {rows(ui, view, 'look', brief.look, width)}
          </Box>
        )}
        {brief.progress.length > 0 && fold(ui, view, 'progress', 'IN PROGRESS', brief.healthy, brief.progress, width)}
        {brief.stopped.length > 0 &&
          fold(ui, view, 'stopped', 'STOPPED ON PURPOSE', stoppedNote(brief.stopped), brief.stopped, width)}
        {brief.settled.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text>
              <Text weight="bold" color="success">
                SETTLED
              </Text>
              <Text dimColor>{`  ${settledNote(brief.settled)}`}</Text>
            </Text>
            {isFolded ? folded(ui, view, brief.settled) : rows(ui, view, 'settled', brief.settled, width)}
          </Box>
        )}
        {earlier.length > 0 && fold(ui, view, 'earlier', 'FROM EARLIER TASKS', earlierNote(earlier), earlier, width)}
      </Box>
      {brief.stale !== null && (
        <Text dimColor color="warning">
          {brief.stale}
        </Text>
      )}
      <Box flexDirection="row" gap="md" marginTop={1}>
        <Button key="caught-up" label="Caught up" onPress={() => onCaughtUp()} />
        {brief.footer !== null && (
          <Text dimColor size="footnote">
            {brief.footer}
          </Text>
        )}
      </Box>
    </Box>
  )
}

/**
 * One block per agent, green for done, amber for who needs the person, red for
 * wrong, gray for at work and dark gray for stopped on purpose. Past the width of the pane it is drawn to scale,
 * and no kind that is there at all is left out.
 */
function strip({ Text }: PaneElements, counts: Brief['strip'], room: number): RenderElement | null {
  const kinds = (['done', 'needs', 'wrong', 'working', 'stopped'] as const).filter(kind => counts[kind] > 0)
  const total = kinds.reduce((sum, kind) => sum + counts[kind], 0)
  const width = Math.max(8, room)

  if (total === 0) {
    return null
  }

  // Each block and the gap after it. The last gap falls outside.
  const each = Math.min(BLOCK_CELLS + 1, Math.floor((width + 1) / total))
  const block = each >= 2 ? `${'\u2584'.repeat(each - 1)} ` : '\u2584'
  const scale = total > width ? (width - kinds.length) / total : 1

  return (
    <Text>
      {kinds.map(kind => (
        <Text color={MARKS[kind].color}>{block.repeat(Math.max(1, Math.floor(counts[kind] * scale)))}</Text>
      ))}
    </Text>
  )
}

/** A section that is one line until the person opens it. */
function fold(
  ui: PaneElements,
  view: PaneView,
  id: 'progress' | 'stopped' | 'earlier',
  heading: string,
  note: string,
  parts: readonly Part[],
  width: number,
): RenderElement {
  const { Box, Text, Button } = ui
  const isOpen = view.open.includes(allKey(id))
  const label = isOpen ? `\u25be ${heading}` : `\u25b8 ${note}`

  return (
    <Box flexDirection="column" marginTop={1}>
      <Button key={allKey(id)} label={label} plain onPress={() => view.onToggle(allKey(id))}>
        {isOpen ? (
          <Text weight="bold" color={id === 'progress' ? 'suggestion' : 'inactive'}>
            {label}
          </Text>
        ) : (
          <Text dimColor>{label}</Text>
        )}
      </Button>
      {isOpen && rows(ui, view, id, parts, width)}
    </Box>
  )
}

/** The names of the settled parts in one block, the new ones in bold. A click gives each a row of its own. */
function folded({ Text, Button, Box }: PaneElements, view: PaneView, parts: readonly Part[]): RenderElement {
  const shown = parts.slice(0, MOST_ROWS)
  const names = (some: readonly Part[]) => some.map(part => part.name).join(', ')
  // They come first, so two texts are enough.
  const fresh = shown.filter(part => part.isNew)
  const rest = shown.filter(part => !part.isNew)
  const between = fresh.length > 0 && rest.length > 0 ? ', ' : ''

  return (
    <Button
      key={allKey('settled')}
      label={canDraw(view) ? 'Show all settled' : names(shown)}
      plain
      onPress={() => view.onToggle(allKey('settled'))}
    >
      <Box>
        <Text maxLines={3}>
          <Text weight="bold">{names(fresh)}</Text>
          {`${between}${names(rest)}`}
        </Text>
      </Box>
    </Button>
  )
}

/** The rows of a section, and a last one that shows the rest of them or folds them again. */
function rows(
  ui: PaneElements,
  view: PaneView,
  id: keyof typeof ROWS,
  parts: readonly Part[],
  width: number,
): RenderElement[] {
  const { Text, Button } = ui
  const isAll = view.open.includes(allKey(id))
  const shown = parts.slice(0, isAll ? MOST_ROWS : ROWS[id])
  const more = parts.length - shown.length
  const drawn = shown.flatMap(part => partRows(ui, view, part, width))

  if (more > 0 && isAll) {
    // More than one pane can draw. Never seen in practice.
    drawn.push(<Text dimColor>{` +${more} more`}</Text>)
  } else if (ROWS[id] > 0 && parts.length > ROWS[id]) {
    drawn.push(
      <Button
        key={allKey(id)}
        label={isAll ? 'show less' : `+${more} more`}
        plain
        dimColor
        onPress={() => view.onToggle(allKey(id))}
      />,
    )
  }

  return drawn
}

/** VS Code and the mobile apps draw a button's label alone, not what stands in it. */
function canDraw(view: PaneView): boolean {
  return view.surface === 'terminal' || view.surface === 'desktop'
}

/** One part: its row, and once it is opened the agents that worked on it. */
function partRows(ui: PaneElements, view: PaneView, part: Part, width: number): RenderElement[] {
  const { Box, Text } = ui
  const only = part.steps.length === 1 ? part.steps[0] : undefined
  const key = partKey(part.key)
  const isOpen = view.open.includes(key)
  const name = isOpen ? (part.fullName ?? part.name) : part.name

  if (only !== undefined) {
    // One agent: what it said comes straight under the row.
    const hasMore = only.hasMore || part.fullName !== undefined

    const detail = detailOf(view, only, isOpen)

    return [row(ui, view, { key, mark: part.mark, name, width, text: part.text, detail, hasMore, go: isOpen ? only : undefined })]
  }

  const text = isOpen ? (part.full ?? part.text) : part.text
  // Opened, it says at once what is wrong and offers the way to the agent it is about.
  const lead = isOpen ? part.steps.find(step => step.id === part.lead) : undefined
  const more = lead === undefined ? [] : view.detail(lead.id).split('\n').filter(line => line !== '' && !text.includes(line))
  const detail = isOpen ? [text, ...more].join('\n') : null
  const drawn = [row(ui, view, { key, mark: part.mark, name, width, text, detail, hasMore: true, go: lead })]

  if (isOpen) {
    const steps = part.steps.slice(0, MOST_STEPS)
    const stepWidth = Math.min(Math.max(...steps.map(step => Array.from(step.who).length)), NAME_CELLS)

    drawn.push(
      <Box flexDirection="column" paddingLeft={2}>
        {steps.map(step =>
          row(ui, view, {
            key: stepKey(step.id),
            mark: step.mark,
            name: step.who,
            width: stepWidth,
            text: step.text,
            detail: detailOf(view, step, view.open.includes(stepKey(step.id))),
            hasMore: step.hasMore,
            // The one the part is about has its button right under the part.
            go: view.open.includes(stepKey(step.id)) && step !== lead ? step : undefined,
          }),
        )}
        {part.steps.length > steps.length && <Text dimColor>{` +${part.steps.length - steps.length} more`}</Text>}
      </Box>,
    )
  }

  return drawn
}

/** What an opened row says, or null while it is closed or when nothing is known of the agent any more. */
function detailOf(view: PaneView, step: Step, isOpen: boolean): string | null {
  const detail = isOpen ? view.detail(step.id) : ''

  return detail === '' ? null : detail
}

type Row = {
  key: string
  mark: Mark
  name: string
  width: number
  text: string
  detail: string | null
  hasMore: boolean
  /** The agent to offer a way to, under an opened row. Only one there is something to do about gets it. */
  go?: Step
}

/** The way to an agent, or for one that cannot be talked to, to the main chat. */
function goButton({ Box, Button }: PaneElements, view: PaneView, { go }: Row): RenderElement | null {
  if (go?.go === undefined) {
    return null
  }

  return (
    <Box paddingLeft={5}>
      <Button
        key={`go:${go.id}`}
        label={go.go === 'agent' ? 'Go to agent' : 'Ask in chat'}
        onPress={() => view.onGo(go.id)}
      />
    </Box>
  )
}

/** One row: its mark, the name in a column of its own, then a few words. A button wherever a click shows more. */
function row(ui: PaneElements, view: PaneView, one: Row): RenderElement {
  const { Box, Text, Button } = ui
  // Opened, the first line takes the place of the few words and the rest comes
  // under it. A drawn text may not hold a line break, so each line is its own.
  const [text = one.text, ...lines] = one.detail === null ? [one.text] : one.detail.split('\n')
  const { sign, color } = MARKS[one.mark]

  if (!canDraw(view)) {
    const words = `${sign} ${one.name}: ${text}`

    return (
      <Box flexDirection="column">
        {one.hasMore ? (
          <Button key={one.key} label={words} plain onPress={() => view.onToggle(one.key)} />
        ) : (
          <Text>{words}</Text>
        )}
        {lines.map(line => (
          <Text>{line}</Text>
        ))}
        {goButton(ui, view, one)}
      </Box>
    )
  }

  // Beside the name: three cells at the right are the scrollbar's, one at the
  // left the button's own, and the mark takes two.
  const room = Math.max(8, view.columns - one.width - 8)
  const isCut = rowsOf(one.text, room) > CLOSED_ROWS
  const words = (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Box width={2} flexShrink={0}>
          <Text weight="bold" color={color}>
            {sign}
          </Text>
        </Box>
        <Box width={one.width + 2} flexShrink={0} paddingRight={2}>
          <Text weight="bold">{one.name}</Text>
        </Box>
        <Box flexShrink={1}>
          <Text maxLines={one.detail === null ? CLOSED_ROWS : undefined}>{text}</Text>
        </Box>
      </Box>
      {lines.length > 0 && (
        <Box flexDirection="column" paddingLeft={4}>
          {lines.map(line => (
            <Text maxLines={line.startsWith(COMMAND_SIGN) ? COMMAND_ROWS : undefined}>{line}</Text>
          ))}
        </Box>
      )}
    </Box>
  )

  if (!one.hasMore && !isCut) {
    return <Box paddingLeft={1}>{words}</Box>
  }

  // Without a label of its own a button counts its whole text twice.
  const button = (
    <Button key={one.key} label={one.name} plain onPress={() => view.onToggle(one.key)}>
      {words}
    </Button>
  )
  const go = goButton(ui, view, one)

  return go === null ? (
    button
  ) : (
    <Box flexDirection="column">
      {button}
      {go}
    </Box>
  )
}
