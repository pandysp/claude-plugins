# Flue workflows

Author dynamic JavaScript programs from Claude Code, Codex or pi. The main
assistant owns the task, program and conversation; [Flue](https://flueframework.com/)
runs the workers. No supervisor model, workflow catalog or prescribed phases.

## What it provides

- Per-call prompts, JSON result schemas, model/effort, file and shell tools on or
  off, and working directory. Custom tools and Flue hooks in `worker.mjs`.
- Parallel barriers, overlapping per-item pipelines and child programs.
- Independent Git copies for parallel edits, retained as reviewable patches.
- Optional review heads ([pi-hydra](https://github.com/pandysp/pi-hydra)) that check
  a worker's answer before it is returned; Anthropic models only
  ([Review heads](skills/flue-workflows/references/api.md#review-heads)).
- Explicit authentication, a pinned program and runtime per run, a journal,
  `inspect`, `cancel` and `resume` with keyed reuse of finished workers.

Workers have **unrestricted host access** after explicit approval. A Git copy
prevents edit collisions; it is not a security sandbox.

| Resource | Purpose |
|---|---|
| [Skill](skills/flue-workflows/SKILL.md) | Authoring workflow and operating rules |
| [API](skills/flue-workflows/references/api.md) | Exact primitives, options, operation and recovery contract |
| [Patterns](skills/flue-workflows/references/patterns.md) | Choosing dependencies, checks and coverage rules |
| [Claude comparison](skills/flue-workflows/references/claude-parity.md) | What differs from Claude Code's Workflow tool |
| [Coding example](skills/flue-workflows/examples/coding/program.mjs) | Discovery, conditional repair, parallel pipelines and independent checks |
| [Custom-tool example](skills/flue-workflows/examples/custom-tool/README.md) | A tool mounted in `worker.mjs`, a result schema and a consumer check |

Prerequisites: Node 22.19+, npm, Git, macOS/Linux. CI runs the runtime and
example tests on both platforms with Node 22.19 and 26.5, using real Flue,
SQLite and Git with scripted model replies. Live runs below were started from a
shell; authoring programs from inside Claude Code or Codex has not been tried.

## A disposable coding example

The example creates its own repository and refuses an existing destination.
It includes two broken functions, one correct function, dirty/untracked inputs
and an external-access case the program deliberately skips.

```sh
SKILL=/absolute/path/to/skills/flue-workflows
ROOT=/absolute/new-flue-example
mkdir "$ROOT"
cp -R "$SKILL/examples/coding" "$ROOT/program"
node "$ROOT/program/create-fixture.mjs" "$ROOT/source" > "$ROOT/baseline.json"
node "$SKILL/scripts/setup.mjs" "$ROOT/workflow-space"
node "$ROOT/workflow-space/flue.mjs" doctor --model openai-codex/gpt-6.2-sol --auth pi
echo '{"source": "'"$ROOT"'/source", "include": ["identity", "slug", "sum"]}' > "$ROOT/args.json"
node "$ROOT/workflow-space/flue.mjs" check "$ROOT/program/program.mjs"
node "$ROOT/workflow-space/flue.mjs" run "$ROOT/program/program.mjs" \
  --id coding-1 --cwd "$ROOT/source" \
  --model openai-codex/gpt-6.2-sol --auth pi --access unrestricted \
  --args-file "$ROOT/args.json"
node "$ROOT/workflow-space/flue.mjs" inspect coding-1 > "$ROOT/inspection.json"
node "$ROOT/program/verify.mjs" "$ROOT/inspection.json" "$ROOT/baseline.json" "$ROOT/args.json"
```

`--auth pi` reads an existing OpenAI or Claude subscription login from pi's auth
store; the runner never logs in, refreshes or copies credentials. `--auth
env:VARIABLE` selects API-key billing instead. All credential sources are listed
in the [API reference](skills/flue-workflows/references/api.md#cli-and-authentication).

`verify.mjs` is the consumer-side check: it reruns the fixture's checks against
each retained candidate and confirms the original files, HEAD and index are
unchanged. A finished run, a valid schema or a worker saying "tests passed" is
not that check.

| Args besides `source` | Expected coverage |
|---|---|
| `"include": ["identity", "slug", "sum"]` | Complete; the external case is out of scope |
| No selection filter | Partial; the external case is omitted with a reason |
| `"include": ["sum"], "injectFailure": ["sum"]` | Failed; a deliberate stage exception |
| `"maxCases": 1` | Explicitly limited; unattempted selected cases are reported |

Use a new run id for changed arguments. `inspect`, `cancel` and `resume` are
described in the [API reference](skills/flue-workflows/references/api.md#operate-and-re-enter).

## Live verification

2026-12-08, macOS, Node 26.13, Flue 3.0.0-beta.1 and pi-ai 1.8.0, via `--auth pi`,
from a fresh `setup.mjs` install, once with `openai-codex/gpt-6.2-sol`
(ChatGPT subscription) and once with `anthropic/claude-opus-5-5` (Claude
subscription):

- The coding example above: four workers (two repairs in separate Git copies,
  two independent verifiers) completed in under 30 s; `verify.mjs` reported
  `complete` for `identity`, `slug` and `sum` with the original source, HEAD
  and index unchanged; `resume` reused all four with no new worker dispatches.
- The [custom-tool example](skills/flue-workflows/examples/custom-tool/README.md):
  `verify.mjs` passed, including the record only the `text_facts` tool writes.
- No token appeared in any run file.

2026-12-11, macOS, Node 26.14, Flue 3.0.0-beta.3, with `anthropic/claude-opus-5-5`
via `--auth pi`, from a fresh `setup.mjs` install:

- The coding example: `verify.mjs` reported `complete`; `resume` reused all workers.
- A run hard-killed while pending under 0.4.0 (Flue 3.0.0-beta.1) finished after
  `setup.mjs` installed 0.4.1 beside it: `resume` used the run's own beta.1
  runtime, and `verify.mjs` reported `complete`.
- A small deep-research job finished with all 7 workers completed.

Hard kills, `SIGTERM`, deadlines across a crash, a kill during a tool call and
100 workers under a 256 open-file limit are covered by the automated real-Flue
suite, not these trials.

2026-12-11, macOS, Node 26.14, Flue 3.0.0-beta.3 and pi-hydra 0.2.0, with
`anthropic/claude-opus-5-5` via `--auth pi`, from a fresh `setup.mjs` install
(pi session da09a258):

- Review heads: a worker told to report a `multiply` tool's result, which was
  off by 9, submitted the wrong product; an `arithmetic` judge head reported it
  (round 0), the worker submitted again, and the head found nothing (round 1).
  The run returned the correct product, with no `unchecked` answers. A text
  worker with the same head and a worker without heads completed too.
- A run hard-killed while pending under 0.4.1 finished after `setup.mjs`
  installed 0.5.0 beside it: `resume` used the run's own 0.4.1 runtime.

2026-12-11, macOS, Node 26.14, Flue 3.0.0-beta.4 and pi-hydra 0.2.1, with
`anthropic/claude-opus-5-5` via `--auth pi`, from a fresh `setup.mjs` install
(pi session da09a258):

- Review heads: the same `multiply` worker submitted 127128556 (the tool's
  wrong result); the `arithmetic` head reported it (round 0), the worker
  submitted 127128547, and the head found nothing (round 1).
- A run hard-killed while pending under 0.5.0 finished after `setup.mjs`
  installed 0.5.1 beside it: `resume` used the run's own 0.5.0 runtime
  (Flue 3.0.0-beta.3, pi-hydra 0.2.0).
