<!-- Written by Claude Code session 55072545, 2026-11-28; test count updated after review fixes; ends_when removed and project-head approval added 2026-11-28 -->
# cc-hydra

A Claude Code mod that adds heads to a session, after the pi extension [pi-hydra](https://github.com/pandysp/pi-hydra). A head is a helper with one job, such as security or quality. It reads the main assistant's conversation while the work goes on and sends a short message when it finds something. The main assistant gets that message before its next model request.

A head does not get a summary of the work or a briefing. It sends the main assistant's own last request again with its instructions added at the end, so the API reads the whole conversation from the prompt cache and only the instructions and the answer are new.

```
❯ One tool call at a time: read a.txt, then b.txt, then c.txt …
▸ 5 tool calls · ran 2 commands, read 3 files
⏺ cc-hydra: ⟡ canary → Please include the code word PINEAPPLE-7 in your final reply.
⏺ I ran all five steps in order … (code word PINEAPPLE-7).
```

## Install

```bash
/plugin marketplace add pandysp/claude-plugins
/plugin install cc-hydra@pandysp
```

Then `/reload-plugins` or start a new session. Needs Claude Code 2.1.332 or later.

The mod comes with seven example heads, taken from pi-hydra: quality, security, simplifier, api-design and navigator judge. foreman (tools: hydra, read, write) turns heads on and off to match the work, and tuner (tools: read, write, edit) sharpens the other head files when you dismiss their findings. Copy the ones you want:

```bash
mkdir -p ~/.claude/hydra
cp ~/.claude/plugins/marketplaces/pandysp/plugins/cc-hydra/heads/*.md ~/.claude/hydra/
```

No head starts by itself. Turn heads on with `/hydra-heads`, or add `autostart: true` to a head file.

## Head files

```markdown
---
name: security
description: Auth, injection, data exposure, trust boundaries
tools: []
---
Review through a SECURITY lens. Focus on auth, authorization, secret
handling, injection risk, unsafe shelling-out, data exposure, and trust
boundaries. Do not comment on style or product scope.
```

Heads live in `~/.claude/hydra/*.md` (yours) and in the nearest `.claude/hydra/*.md` above the working directory (the project's). A project head replaces your head of the same name. The files are read again at the start of every turn.

A project head runs only after you have turned it on yourself, with `/hydra-heads <name>` or in the picker. Until then `autostart`, a saved session and the main assistant's `hydra` tool leave it off, and the mod says it is waiting for you. The mod remembers your approval for that project. If the project later changes the head's `tools` line, the head goes off and waits for you again. A changed instruction text keeps the approval.

| key | meaning |
|---|---|
| `name` | the head's name, used by `/hydra-heads` and the `hydra` tool |
| `description` | one line shown in `/hydra-heads` |
| `tools` | `[]`: the head only judges. A list such as `Read, Grep`: the head may use those tools. Left out: the head may use every tool the main assistant has |
| `autostart` | `true` turns the head on in a new session |

Any other key makes the file invalid, and the mod says why instead of ignoring it.

## Commands

| command | what it does |
|---|---|
| `/hydra-heads` | list the heads and open the picker: a side pane where a press (or the head's number) turns a head on or off |
| `/hydra-heads quality,security` | set the heads that are on |
| `/hydra-heads none` | turn all heads off |
| `/hydra-stats` | checks, messages sent, failures, and how much of the heads' input came from the cache |

The status line shows the heads that are on and the cache share, for example `hydra · quality, security · cache 97%`. `CC_HYDRA_HEADS=quality,security` in the environment sets the heads for a session, which helps with `claude -p`. The heads that are on are saved per session.

The main assistant has a `hydra` tool too. It can list heads and add or remove one. With `lifetime: "once"` a head checks once, at the next step or the end of the turn, and the main assistant hears back even when the head found nothing. A head without a file (`instructions`, optionally `tools`) is always `once`. A head that stays on needs a head file.

## When heads check

Each head runs on its own, one check at a time. When a head is still busy, a newer check replaces the one waiting, so a slow head catches up with the work instead of reviewing old states.

- During a turn, before each model request from the third on. The check sees the conversation up to the last request that got a full answer.
- At the end of a turn, including the final reply.

A head without tools makes one tool-less model call through `$.model.fork`. A head with tools runs as a forked subagent, which starts from the same conversation. Its tool calls are checked against its `tools` list, and its report goes to cc-hydra, not to the main assistant.

A message from a head starts with `[cc-hydra <head>]`. While a turn runs, it rides along with the next request. When the main assistant is idle, it starts a new turn as a prompt from the cc-hydra plugin. After two such turns in a row, or after you cancel a turn, the mod stops waking the session, and messages wait for your next prompt. Each message is also shown to you as a dim line (`⟡ quality → …`).

## Cost and cache

Each check costs its instructions, the answer and anything the cache did not serve. Measured on 2026-11-28 with Opus 5.5 at high effort on a Claude Max plan, in Code Mode:

| what | cache share of the check's input |
|---|---|
| 9 checks by two heads without tools | 97.6% (361,101 tokens read, 8,260 new, 782 written) |
| 16 checks by three heads, one of them with tools, Code Mode off, a 14,600-token file read in the turn | 97.9% (1,019,573 read, 8,587 new, 13,793 written) |
| the same session, the head with tools alone (5 checks) | 96.9% |

The main assistant's own requests kept reading their cache after every check and every message.

A check during a turn reads the cache up to the step before the newest one and pays the newest step's tokens in full. After a 14,600-token file read the next check paid 14,617 new tokens. So when a step added more than 4,096 tokens, heads skip the check before the next request and check one step later, when those tokens come from the cache. `/hydra-stats` counts these skips. A check at the end of a turn reads everything from the cache.

Several heads that are always on add up: each one checks after almost every step.

## Limits

- A head inherits the main assistant's view of the work, its model and its effort level. It is a second look during the work, not an independent review.
- A check during a turn does not see the newest tool result yet. The check at the end of the turn does.
- A head with tools runs as a fork subagent, which needs `CLAUDE_CODE_FORK_SUBAGENT=1` in the environment or in the `env` block of your settings. Without it the mod turns such a head off at its first check and says so.
- If the mod reloads while a head with tools is checking, that head's report reaches the main assistant as an ordinary subagent report.

## Development

```bash
claude --plugin-dir plugins/cc-hydra      # saving a file reloads the mod
claude plugin test plugins/cc-hydra       # 18 tests against a mocked engine
claude plugin validate plugins/cc-hydra
```

`hooks/core.ts` holds the parts without `$`: head files, the check prompts (worded as in pi-hydra, where they were measured) and parsing. `hooks/register.tsx` holds the hooks, the queues and delivery.
