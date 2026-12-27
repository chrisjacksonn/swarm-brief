// Draws the brief in the pane. The words are made in brief.ts: nothing here changes them.

import type { ElementTable, RenderElement } from 'claude-code'

import type { Brief, Line } from '../types'

import { headed } from './brief'
import { inShort, rowsOf } from './text'

/** The elements the pane draws with: the table of every surface has these three. */
export type PaneElements = Pick<ElementTable, 'Box' | 'Text' | 'Button'>

/** Where the pane is drawn, and which of its lines the person opened. */
export type PaneView = {
  surface: string
  /** Cells across the pane's body. */
  columns: number
  open: readonly string[]
  onToggle: (key: string) => unknown
}

// The rows a line takes until it is opened.
const CLOSED_ROWS = 2
// The most lines open at once. The oldest closes by itself past it: one pane
// may draw 100,000 characters in all, and an opened answer can hold 4,000.
const MAX_OPEN = 10

/** The opened lines after a press on one: opened, or closed again. */
export function toggled(open: readonly string[], key: string): string[] {
  return open.includes(key) ? open.filter(one => one !== key) : [...open, key].slice(-MAX_OPEN)
}

/**
 * The pane's whole tree, top to bottom: the counts, each section that has
 * lines, the read, the stale note, then the Caught up button beside the
 * brief's own token use. With no agents yet, one dim line. A line too long
 * for its two rows opens in full on a click, and closes on the next.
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

  // A header says how many more there are than its section shows, which saves a row each.
  const needsTitle = (
    <Text weight="bold" color="warning">
      {headed('NEEDS YOU', brief.moreNeeds)}
    </Text>
  )
  const problemsTitle = (
    <Text weight="bold" color="error">
      {headed('LOOKS WRONG', brief.moreProblems)}
    </Text>
  )
  const sinceTitle = (
    <Text weight="bold" color="success">
      {headed(brief.sinceTitle.toUpperCase(), brief.moreSince)}
    </Text>
  )
  const workingTitle = (
    <Text weight="bold" color="suggestion">
      {headed('WORKING ON', brief.moreWorking)}
    </Text>
  )

  const hasLines = brief.needs.length + brief.problems.length + brief.working.length + brief.since.length > 0

  return (
    <Box flexDirection="column">
      <Text weight="bold">{brief.counts}</Text>
      {hasLines && (
        // The part that scrolls when a large swarm does not fit. What stands
        // above and below it stays in place.
        <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
          {section(ui, view, 'needs', needsTitle, brief.needs)}
          {section(ui, view, 'problems', problemsTitle, brief.problems)}
          {section(ui, view, 'working', workingTitle, brief.working)}
          {section(ui, view, 'since', sinceTitle, brief.since)}
        </Box>
      )}
      {brief.read !== null && <Text>{brief.read}</Text>}
      {brief.stale !== null && (
        <Text dimColor color="warning">
          {brief.stale}
        </Text>
      )}
      <Box flexDirection="row" gap="md">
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

/** One section: its header and its lines. Nothing at all when it is empty. */
function section(
  ui: PaneElements,
  view: PaneView,
  id: string,
  title: RenderElement,
  lines: readonly Line[],
): RenderElement[] {
  if (lines.length === 0) {
    return []
  }

  const seen = new Map<string, number>()

  return [
    title,
    ...lines.map(line => {
      // One agent may have two lines in a section, and each needs a key of its own.
      const count = (seen.get(line.who) ?? 0) + 1

      seen.set(line.who, count)

      return row(ui, view, `${id}:${line.who}${count > 1 ? `:${count}` : ''}`, line)
    }),
  ]
}

/** What a line says until it is opened: a few words, ending in an ellipsis when there is more. */
function closedText(line: Line): string {
  const short = inShort(line.text)

  return short === line.text && line.full !== undefined
    ? `${short.replace(/[\s.\u2026]+$/, '')}\u2026`
    : short
}

/** One line: who in bold, then what is said. One that does not fit is a button that opens it. */
function row({ Box, Text, Button }: PaneElements, view: PaneView, key: string, line: Line): RenderElement {
  const words = (who: string, text: string, maxLines?: number) => (
    <Text maxLines={maxLines}>
      <Text weight="bold">{who}</Text>
      {`: ${text}`}
    </Text>
  )

  // The other surfaces draw a button's label alone, so there a line shows all of its text at once.
  if (view.surface !== 'terminal' && view.surface !== 'desktop') {
    return words(line.who, line.text)
  }

  const closed = closedText(line)
  // Three cells at the right are the scrollbar's, one at the left is the
  // button's own mark. One to spare: a line that may be cut can be opened.
  const isCut =
    closed !== line.text ||
    line.fullWho !== undefined ||
    rowsOf(`${line.who}: ${closed}`, view.columns - 5) > CLOSED_ROWS

  if (!isCut) {
    return <Box paddingLeft={1}>{words(line.who, closed, CLOSED_ROWS)}</Box>
  }

  // A drawn text may not hold a line break, so each line of an answer is its own.
  const [first = '', ...rest] = (line.full ?? line.text).split('\n')

  // Without a label of its own a button counts its whole text twice.
  return (
    <Button key={key} label={line.who} plain onPress={() => view.onToggle(key)}>
      <Box flexDirection="column">
        {view.open.includes(key)
          ? [words(line.fullWho ?? line.who, first), ...rest.map(more => <Text>{more}</Text>)]
          : words(line.who, closed, CLOSED_ROWS)}
      </Box>
    </Button>
  )
}
