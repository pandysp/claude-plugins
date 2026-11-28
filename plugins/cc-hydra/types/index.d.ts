// cc-hydra state contract: Written by Claude Code session 55072545, 2026-11-28
// One row per head as the picker pane draws it.
export type HeadRow = { name: string; description: string; where: string; tools: string; life: string; isOn: boolean }

declare module 'claude-code' {
  interface PluginState {
    'cc-hydra': { rows: Shaped<HeadRow[]> }
  }
}
