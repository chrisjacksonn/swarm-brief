// Draws the brief in the pane. The words are made in brief.ts: nothing here changes them.

import type { ElementTable, RenderElement } from 'claude-code'

import type { Brief, Line } from '../types'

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

  const needsTitle = (
    <Text weight="bold" color="warning">
      NEEDS YOU
    </Text>
  )
  const problemsTitle = (
    <Text weight="bold" color="error">
      LOOKS WRONG
    </Text>
  )
  const sinceTitle = <Text weight="bold">{brief.sinceTitle.toUpperCase()}</Text>

  return (
    <Box flexDirection="column">
      <Text weight="bold">{brief.counts}</Text>
      {section(ui, needsTitle, brief.needs, brief.moreNeeds)}
      {section(ui, problemsTitle, brief.problems, brief.moreProblems)}
      {section(ui, sinceTitle, brief.since, brief.moreSince)}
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

/** One section: its header, a row per line, how many more. Nothing at all when it is empty. */
function section(
  ui: PaneElements,
  title: RenderElement,
  lines: readonly Line[],
  more: number,
): RenderElement[] {
  const { Text } = ui

  if (lines.length === 0) {
    return []
  }

  const rows = [title, ...lines.map(line => row(ui, line))]

  if (more > 0) {
    rows.push(<Text dimColor>{`+${more} more`}</Text>)
  }

  return rows
}

/** One line: who in bold, then what is said. Two rows at most, so a narrow pane stays short. */
function row({ Text }: PaneElements, line: Line): RenderElement {
  return (
    <Text maxLines={2}>
      <Text weight="bold">{line.who}</Text>
      {`: ${line.text}`}
    </Text>
  )
}
