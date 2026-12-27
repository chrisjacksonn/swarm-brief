// Draws the brief in the pane. The words are made in brief.ts: nothing here changes them.

import type { ElementTable, RenderElement } from 'claude-code'

import type { Brief, Line } from '../types'

import { headed } from './brief'

/** The elements the pane draws with: the table of every surface has these three. */
export type PaneElements = Pick<ElementTable, 'Box' | 'Text' | 'Button'>

/**
 * The pane's whole tree, top to bottom: the counts, each section that has
 * lines, the read, the stale note, then the Caught up button beside the
 * brief's own token use. With no agents yet, one dim line.
 */
export function drawPane(
  ui: PaneElements,
  brief: Brief | null,
  onCaughtUp: () => unknown,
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
          {section(ui, needsTitle, brief.needs)}
          {section(ui, problemsTitle, brief.problems)}
          {section(ui, workingTitle, brief.working, 1)}
          {section(ui, sinceTitle, brief.since)}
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

/** One section: its header and a row per line. Nothing at all when it is empty. */
function section(ui: PaneElements, title: RenderElement, lines: readonly Line[], rows = 2): RenderElement[] {
  if (lines.length === 0) {
    return []
  }

  return [title, ...lines.map(line => row(ui, line, rows))]
}

/** One line: who in bold, then what is said. A row or two at most, so a narrow pane stays short. */
function row({ Text }: PaneElements, line: Line, rows: number): RenderElement {
  return (
    <Text maxLines={rows}>
      <Text weight="bold">{line.who}</Text>
      {`: ${line.text}`}
    </Text>
  )
}
