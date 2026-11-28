<!-- Written by Claude Code session 7324203b, 2026-11-28; updated for 0.4.5 -->
# cc-minimal-tools

A Claude Code mod that keeps the transcript calm, in the spirit of the pi extension [pi-minimal-tools](https://github.com/pandysp/pi-minimal-tools).

Every turn's tool rows become one line. The line sits at the newest work, so it moves down the transcript as the turn goes on, right above the agent's latest text. While the turn runs, the line counts up and only the call that is running right now is shown under it:

```
▸ 4 tool calls so far · edited 1 file, wrote 1 file, ran 1 command, read 1 file

● Running…
  └  $ ls -la ~/scratch/demo
```

Reads, writes, edits and shell commands run inside a Code Mode script are drawn the same way (`● Editing…` over the full `~/…` path) instead of Claude Code's doubled `Editing x.md` over `Update(x.md)`. A finished call is not kept on screen; it is in the count. When the turn ends, only the line is left:

```
▸ 11 tool calls · edited 2 files, wrote 2 files, ran 5 commands, read 2 files
```

The agent's text between calls stays visible, as do Claude Code's notices about background commands (they are not tool calls).

- Click the line to open the turn: every call is shown in full. Click again to close it.
- Ctrl+O still shows everything.
- Rows that are the result itself stay drawn: easel charts, questions (AskUserQuestion) and plans (ExitPlanMode). They still count on the line.
- The counts come from the calls themselves, so in Code Mode 5 calls show as 5 (the REPL and Poll wrappers are not counted).

Made for the fullscreen renderer (`/tui fullscreen`). It also folds in classic mode; clicks there are untested (they did nothing in an earlier spike).

## Limits of 0.4.5

- Failed calls fold like the rest; nothing marks them, and a failed edit still counts as "edited".
- Turns from before a resume or restart stay unfolded (the mod only knows the calls it saw).
- Subagent calls are not counted.
- The Code Mode script itself (`REPL`, `Poll`) is not counted; the calls it makes are (Claude Code hides its row too).
- A Code Mode script that makes no calls (it only computes or waits) shows nothing under the line; the spinner says it is running.

## Install

```bash
/plugin marketplace add pandysp/claude-plugins
/plugin install cc-minimal-tools@pandysp
```

Then `/reload-plugins` or start a new session. Needs Claude Code 2.1.332 or later (mods: plugins with a hooks module).

To work on it, run `claude --plugin-dir plugins/cc-minimal-tools`: saving a file reloads the mod.
