<!-- pi 556a8797 · 2026-11-23T18:48+01:00, revised 2026-11-23T18:53+01:00 after review -->
# Large parallel projects

Read this when many sessions work on one project at once, such as a rewrite, a
migration or a broad audit. Each rule comes with the reason it exists.

## Before fanning out

- **Make "done" checkable by a program**: tests against a reference, a compiler, a proof checker. Without an exact check, progress is a guess and parallel results can't be trusted.
- **List everything that has to exist** (commands, tools, adapters, platforms). Whether an item is done is decided only by the checker on the combined build; generate the status list from that, never keep it by hand. Status kept in two places drifts within hours.
- **Write down the few rules that must never break**, including behaviour that must not change. Otherwise sessions trade them away to make a test pass.
- **Enforce isolation with tools**: a sandboxed build command, private sockets, ports and profiles. Rules that exist only in a briefing get broken under pressure.
- **Arrange the code so sessions rarely edit the same files**, for example one file per command or tool, with stubs for what is still missing. Parallel writers in one file collide when their work is combined.

## Running it

- **Start with few roles**: one lead, the task list (see SKILL.md), the checker and a sandbox. This has worked for one strong model on a task with an exact checker, not yet on code. Add structure when a named problem appears.
- **Keep independent review from the start.** A session that did not write the change catches what its author missed.
- **The lead never combines work.** Sessions commit to their own branch, started from the current combined build; a script or one dedicated session merges in order, runs the full check and rejects failures. Set this up before fanning out: changes that pass alone often fail together, and a lead that merges becomes the bottleneck.
- **Add a file owner only for repeated conflicts.**
- **Add sessions only when finished work frees capacity, and count verified items, not busy sessions.** Rate limits arrive in waves, and a busy session is not necessarily making progress.
- **Ask for evidence behind both "infeasible" and "done".** Sessions misjudge difficulty and give up early, and they also declare success early.
- **Changes to behaviour, interfaces or scope go to the lead**, and to the user when they would notice.

## Pausing and finishing

- **Before sending a hold, check what is actually queued.** A message to a finished session starts a new turn.
- **Record paused assignments where the next session will look**, so nothing is lost on resume.
- **Re-read shared notes against the evidence from time to time and fix them.** Notes written mid-task are short-sighted and drift.
- **Report what the combined build can verifiably do, measured against the list**, not how busy the sessions were.
