// cc-minimal-tools: written by Claude Code session 7324203b, 2026-11-28
/** One tool call of the main loop, as tool.call saw it. */
export type Call = { id: string; tool: string; path?: string; cmd?: string }
/** The main loop's turn while it runs. */
export type TurnLog = { turnId: string; calls: Call[] }
/**
 * How a turn is drawn: the call whose row carries the turn line, the line's
 * text, and while the turn runs the newest call, whose row shows while it runs.
 * `done` absent means finished (values stored by 0.1.0).
 */
export type TurnEnd = { anchor: string; summary: string; newest?: string | null; done?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'cc-minimal-tools': {
      current: TurnLog | null
      callTurn: StateFamily<string>
      turnEnd: StateFamily<TurnEnd>
      isOpen: StateFamily<boolean>
    }
  }
}
