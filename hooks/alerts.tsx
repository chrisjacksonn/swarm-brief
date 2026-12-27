// The row above the prompt: who needs the person or just went wrong, and a way
// to that agent. A popup cannot be clicked, so this is the part that can. Pure.

import type { ElementTable, RenderElement } from 'claude-code'

import type { Alert } from '../types'

import { inShort } from './text'

type BandElements = Pick<ElementTable, 'Box' | 'Text' | 'Button'>

export type AlertHandlers = {
  onGo: (alert: Alert) => unknown
  onDismiss: (alert: Alert) => unknown
  onBack: () => unknown
}

// Rows of the band, so that it never crowds the prompt.
const MOST_ROWS = 3
// The most alerts held at once.
const MOST_HELD = 20

/**
 * The alerts after a look: the ones held that still stand, then the new ones.
 * An ask stands until it is answered. A problem stands until it is over or its
 * time is up.
 */
export function keepAlerts(
  held: readonly Alert[],
  added: readonly Alert[],
  live: ReadonlySet<string>,
  now: number,
): Alert[] {
  const standing = held.filter(alert => live.has(alert.key) && (alert.until === null || now < alert.until))
  const known = new Set(standing.map(alert => alert.key))

  return [...standing, ...added.filter(alert => !known.has(alert.key))].slice(-MOST_HELD)
}

/** The band, or null when there is nothing to say in it. `viewing` is the agent on screen, if one is. */
export function drawAlerts(
  { Box, Text, Button }: BandElements,
  alerts: readonly Alert[],
  viewing: string | undefined,
  columns: number,
  on: AlertHandlers,
): RenderElement | null {
  // The agent on screen speaks for itself.
  const rows = alerts.filter(alert => alert.agentId !== viewing)
  const shown = rows.slice(0, MOST_ROWS)

  if (shown.length === 0 && viewing === undefined) {
    return null
  }

  return (
    <Box flexDirection="column">
      {shown.map(alert => {
        const text = inShort(alert.text)
        const go = alert.isWorkflow ? 'Show details' : 'Go to agent'
        // The words, both buttons with their brackets, and the gaps between them.
        const isWide = alert.who.length + text.length + go.length + 'Dismiss'.length + 12 <= columns

        return (
          <Box flexDirection={isWide ? 'row' : 'column'} columnGap={1}>
            <Button key={`open:${alert.key}`} label={alert.who} plain onPress={() => on.onGo(alert)}>
              <Text weight="bold" color={alert.isAsk ? 'warning' : 'error'}>
                {alert.who}
              </Text>
              {` ${text}`}
            </Button>
            <Box flexDirection="row" gap={1}>
              <Button key={`go:${alert.key}`} label={go} onPress={() => on.onGo(alert)} />
              <Button key={`dismiss:${alert.key}`} label="Dismiss" dimColor onPress={() => on.onDismiss(alert)} />
            </Box>
          </Box>
        )
      })}
      {rows.length > shown.length && <Text dimColor>{`+${rows.length - shown.length} more in /swarm-brief`}</Text>}
      {viewing !== undefined && <Button key="back" label="Back to main" onPress={() => on.onBack()} />}
    </Box>
  )
}
