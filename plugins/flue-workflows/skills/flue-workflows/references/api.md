# Workflow primitives: API

The assistant owns the task and writes ordinary JavaScript. The installed runner
loads that program and uses Flue for its workers. There is no supervisor model,
role catalog or prescribed sequence of phases.

## Files and entry point

Keep three separate directories:

| Directory | Contents |
|---|---|
| Source repository | The code or documents workers inspect; Git root required for snapshots |
| Program directory | `program.mjs`, local modules and fixed resources; no credentials or changing outputs |
| Workflow workspace | Installed runtimes, run records (each with its pinned program copy) and retained worker copies |

```js
export default async function (run, args) {
  const answer = await run.agent('Explain the public entry point. Do not edit.', {
    key: 'entry-point',
  });
  return { answer };
}
```

No `meta` export or top-level injected globals are required. Use `.mjs` for
unambiguous JavaScript modules; this is not a TypeScript compiler. The CLI
parses `--args`/`--args-file` as JSON and passes the resulting value to `args`.
The final return value must be finite, acyclic JSON: no `undefined`, `Date`,
`BigInt`, functions or class instances. Await every worker and composition call.

The runner copies the **whole program directory**, excluding `.git` and
`node_modules`, into `runs/<id>/program/`. Program symlinks must use relative
targets within that directory. File imports from the copy must stay within it;
package names (such as `@flue/runtime` and `valibot`) resolve from the pinned runtime's
dependencies. Node built-ins remain available. This import rule is not a
security sandbox: arbitrary filesystem reads, clocks, randomness and
external effects are still possible, and their state is not checkpointed.

## `await run.agent(prompt, options)`

One worker with a fresh task. With `schema`, returns a validated object; without
it, returns final text. A terminal worker failure/abort returns `null` and is
reported in the journal. Configuration, infrastructure, admission-limit and
run-cancellation failures reject rather than returning a pretend answer. Such a
failure stops the run even if the program catches it or never awaits the call.

| Option | Default | Contract |
|---|---|---|
| `key` | Derived identity plus occurrence | Stable nonempty string for this job in its program invocation; changing inputs under the same key is an error |
| `label` | Empty | Nonempty display label when supplied |
| `phase` | Current phase | Explicit progress group for this call |
| `schema` | `null` | JSON Schema with `type: 'object'` at the root; wrap arrays/scalars in an object |
| `model` | CLI model | `provider/model` from the pinned catalog, under the run's **same selected provider** |
| `effort` | CLI effort (`low`) | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`; the provider/model must support the requested behavior |
| `sandbox` | `true` | `true`: Pi's `read`, `write`, `edit` and `bash` in `cwd`. `false`: no file or shell tools (custom tools from `worker.mjs` still mount) |
| `cwd` | CLI working directory | Absolute path or path relative to CLI `--cwd` |
| `isolation` | `none` | `none` edits directly; `snapshot` creates an independent Git copy |
| `instructions` | Empty | Additional worker instructions; not inherited host instructions |
| `data` | `null` | JSON configuration available to the `worker.mjs` hook as `task.data` |
| `heads` | `[]` | Paths of review heads that check this worker's answer before it is returned ([Review heads](#review-heads)); relative paths resolve against the program's directory |

Inputs are copied when `run.agent()` is called, before waiting for a worker
slot. Later changes to `data` or `schema` do not change queued work.

Unknown options, unknown models and invalid schemas are refused. The Flue 2
option `tools` is refused with a hint (see
[Custom tools](#custom-tools-and-native-hooks)). The
schema validator uses Ajv's default JSON Schema dialect (draft-07), with formats
and strict keyword checking. This is not a generic proof that a schema is
satisfiable; providers may also impose their own tool-schema constraints.

```js
const result = await run.agent('Check the parser; cite a concrete test.', {
  key: 'parser-check', label: 'Parser', phase: 'Check',
  schema: {
    type: 'object',
    properties: {
      passed: { type: 'boolean' },
      evidence: { type: 'string' },
    },
    required: ['passed', 'evidence'], additionalProperties: false,
  },
});
if (result === null) {
  // Record a failed attempt, not an empty successful inspection.
}
```

Structured workers receive a `submit_result` tool in addition to their other
tools. Its arguments are validated against the schema, and a valid call ends
the worker. Invalid submissions are tool errors the worker can correct. The
result is the arguments of the worker's final step, which must be exactly one
successful `submit_result` call; anything else (no call, a text answer, another
tool called in the same step) records the worker as `failed` and returns `null`.
Chat text is never parsed as JSON. A validated value does **not** imply correct
facts or complete coverage.

### Review heads

Heads are optional; when to suggest them is in [SKILL.md](../SKILL.md#review-heads-optional-only-with-the-users-agreement).
A head is a pi-hydra head file: a Markdown file with a name, a description,
`tools: []` and instructions. When the worker yields an answer, each head checks
it from the worker's cached request and reports findings. Findings go back to the
worker as a user message, so it corrects itself before the answer is returned
([pi-hydra/flue](https://github.com/pandysp/pi-hydra#pi-durable-and-flue-3-agents)
does the checking).

```js
const review = await run.agent('Fix the date parser; cite the test you ran.', {
  key: 'parser', heads: ['heads/navigator.md'], // agreed with the user
});
```

- Put head files beside the program: relative paths resolve against the program's
  directory, which every run pins, so resumed runs use the same heads.
- Heads need a model on the Anthropic API (`anthropic/…`) and must not use tools.
  Other models, missing or invalid head files and duplicate paths are refused when
  `run.agent()` is called. Codex is refused because its heads caught too few wrong
  answers in pi-hydra's measurements.
- A text worker returns the final answer the heads left standing.
- A structured worker with heads ends differently: `submit_result` does not end
  its run, because heads only check an answer the model yields. The worker
  submits, then ends on a short text; the heads see the submission and that text.
  After a finding it submits again, and the last successful submission (made on
  its own, not beside other tools) is returned. This costs one extra short model
  turn per answer.
- Every check is a `head-check` event in the journal and the progress output,
  with the worker, head, round, the answer's entry id, outcome, findings and any
  error. After 3 rounds of findings, remaining findings are marked
  `unresolved: true` and the worker finishes; `outcome: "failed"` marks a check
  that could not run.
- When no head checked a worker's final answer (every check failed, or none ran),
  the worker still returns its answer, and the inspection summary lists it under
  `unchecked`: its `id`, `key`, `label`, `prompt`, the absolute paths of its
  `heads` and its `answer`. The run then exits 2. Check the listed answers
  yourself against those head files, or rerun the worker under a new key. Heads
  are advisory, not a gate.

### Identity and retries

- Reuse needs unchanged normalized prompt/options and an intact saved job. Use
  explicit keys when a job must remain recognizable across discovery or ordering
  changes. Without a key, repeated identical calls are distinguished by their
  occurrence in the program invocation.
- Do not launch the same pending key twice. Share and await its promise instead.
- Flue retries transient provider errors and continues an interrupted worker.
  A tool call that was running when the process stopped is not repeated: the
  worker sees it as interrupted and may run it again. `--timeout` is one
  wall-clock budget from the worker's first start, across interruptions. Write
  prompts that are safe to run again: a direct-edit worker (`isolation: 'none'`)
  may see its own earlier edits.
- A failed/aborted worker is final for that key. An
  intentional new attempt needs a distinct key, such as `check:item:attempt:2`.
- Child program invocations have separate key namespaces that include their
  invocation order. Stable keys do not restore changed child-call ordering.
- The run-wide limit reserves a job before any asynchronous preparation and
  counts it even if preparation or execution fails. Reusing an existing job
  does not create another admission.

## Composition

### `await run.parallel(thunks)`

Pass functions, **not already-started promises**:

```js
const results = await run.parallel(items.map(item => () => inspect(item)));
```

All thunks start; worker calls queue under the shared worker concurrency limit.
The result is an array in input order. This is a barrier: the call returns once
all ordinary item work has settled. An ordinary thrown item error is logged and
becomes `null`. Fatal configuration/safety/cancellation errors reject the call
and stop the run; this deliberately differs from an always-null-on-error API.
An empty list returns `[]`.

### `await run.pipeline(items, ...stages)`

```js
const checked = await run.pipeline(items,
  item => inspect(item),
  async (inspection, item, index) => {
    if (inspection === null) return null;
    return inspection.needsChange ? repairAndCheck(item, inspection, index) : inspection;
  },
);
```

- Every stage receives `(previousResult, originalItem, index)`.
- Each item advances independently; there is **no cross-item stage barrier**.
- Returned results stay in input order, not completion order.
- Explicit `null` reaches the next stage. Handle it there.
- An ordinary thrown stage error stops that item's remaining stages, logs the
  failure and yields `null` for that item. Fatal errors stop the run.
- No stages returns the original items. An empty input returns `[]`.

The concurrency limit applies to worker calls, not arbitrary promises, shell
commands or network requests the program starts itself. Keep those effects
bounded and owned; do not use plain JavaScript to evade worker limits.

### `await run.workflow(name, args)`

`name` is a module path relative to the **program root**, even when called from a
child. It is not a saved-workflow registry name or `{scriptPath}` object.

```js
const report = await run.workflow('checks/package.mjs', { package: 'parser' });
```

The child exports the same default function and receives its own `args` value
(default `null`). It shares admission limits, cancellation and retained-artifact
collection. Nested calls are ordinary program composition, not a new worker or
supervisor. There is no built-in one-level nesting rule; do not create recursive
cycles or assume arbitrary caller execution is durable.

Child failures are printed and saved as `workflow-failed` events before being
re-thrown. The parent may catch an ordinary child error and continue without a
forced failure exit. Fatal worker/configuration errors still stop the run.

## Progress, limits and outputs

| API | Meaning |
|---|---|
| `run.phase(title)` | Set a nonempty phase label in this async branch and emit a progress event |
| `run.log(value)` | Emit `String(value)` as a progress message; never include secrets |
| `run.budget.maxJobs` | Configured run-wide worker-admission ceiling |
| `run.budget.spent()` | Reserved jobs, including preparation and failures; not tokens, dollars or live workers |
| `run.budget.remaining()` | Admission slots remaining under that ceiling |
| `run.artifacts()` | References (`id`, `key`, `cwd`, `patch`) for every collected snapshot worker so far |
| `run.signal` | Run-level `AbortSignal`; pass it to caller-owned cancellable operations |

Parallel branches copy their current phase context rather than mutating one
global phase. Each child program has its own phase context; call `phase()` inside
the child to label its workers instead of relying on the parent's label.
Explicit `phase` per worker is still useful for readable pipelines. Labels do
not determine worker policy.

`budget` is **an admission counter, not token or cost accounting**. Checking it does not reserve
slots for later asynchronous work. Plan a batch before starting it; if you bound
coverage, name the omitted items and why. Crossing the hard admission limit is a
fatal error, not a silent truncation or a promise of a partial result file.

Progress is newline-delimited JSON on stderr; the durable journal is
`runs/<id>/events.jsonl`. Stdout ends with an inspection summary. The program's
returned value is saved separately as `runs/<id>/result.json` when it returns
successfully. An inspection result path does not guarantee that file exists
after a failed/cancelled run.

## Coding and artifact ownership

`isolation: 'snapshot'` requires a Git repository root with a commit. Each worker
gets a full independent local clone, not a linked worktree. The input snapshot
includes dirty tracked files, deletions and non-ignored untracked files;
executable bits and symlink targets are retained. Hooks/signing are disabled and
the source remote is removed. Ignored inputs, such as `node_modules`, are not
copied. Submodules and special files require a different explicit input plan.

These copies prevent ordinary relative-path edit collisions. They do **not**
contain shell commands, absolute paths, symlinks, network access or native hooks.
All workers remain unrestricted local processes. A tool list containing `bash`
is not read-only merely because it omits `write` and `edit`.

After a snapshot worker settles, its artifact in `state.json` includes:

| Field | Meaning |
|---|---|
| `cwd` | Retained worker directory |
| `base` | Input-snapshot commit |
| `head` | Worker HEAD when collected |
| `changed` | Paths changed relative to the input snapshot |
| `patch` | Binary-capable patch path |

Collection includes worker commits, dirty changes and non-ignored untracked
files without changing its index. Ignored outputs stay on disk but are not in
the patch. `isolation: 'none'` has no separate patch artifact: it works directly
in `cwd`. Do not mix competing writers there.

Use distinct keys to map candidates back to artifacts. Check the actual files
and run independent tests before delivery. A verifier can use
`cwd: candidate.cwd, isolation: 'snapshot'` to check a separate copy of the
candidate without modifying its retained output. Never automatically merge or
delete any successful, failed or cancelled workspace. Workers stopped by a
cancel or failure are collected again at shutdown, so their patch may include
late edits.

## Custom tools and native hooks

Put `worker.mjs` beside the entry module. Its synchronous default export is a
Flue custom hook: it runs inside every worker's render and receives a copy of
the task. Mount tools, instructions, Pi extensions, MCP connections or
subagents there with Flue's hooks. Import them from the pinned graph (package
names resolve from the runtime), never from another plugin's or the host's Flue
installation:

```js
import { defineTool, useInstruction, useTool } from '@flue/runtime';
import * as v from 'valibot';

export default function (task) {
  useInstruction('Distinguish observed evidence from inference.');
  if (!task.data?.wordCount) return; // choose per worker through agent({ data })
  useTool(defineTool({
    name: 'word_count',
    description: 'Count whitespace-separated words in literal text.',
    input: v.object({ text: v.string() }),
    run: ({ data: { text } }) => String(text.trim() ? text.trim().split(/\s+/u).length : 0),
  }));
}
```

- A tool's `input` is any Standard Schema (Valibot is installed with the runtime).
  `run` returns text, or Pi's tool result; a throw is a tool error the worker sees.
  `sandbox: true` on a tool gives `run` the worker's `sandbox` (Pi's `ExecutionEnv`:
  `readTextFile`, `exec`, … take the call's `context` and return a `Result`).
  See Flue's [tools guide](https://beta.flueframework.com/docs/guide/tools/).
- Names cannot collide with Pi's tools or `submit_result`.
- A hook that throws, or returns anything but `undefined` (a promise included),
  fails the run: Flue renders the worker before it admits the message. An async
  or generator export is refused before the run starts.
- A Flue 2 `tools.mjs` (factories of raw Pi tools) is refused with a hint. Move
  each tool into `worker.mjs` as above.
- Read-only roles: give the worker `sandbox: false` and mount only the tools it
  needs, such as a reader for named files. A worker with `bash` is never read-only.

Prefer `agent.instructions` for a simple extra instruction. The kit does not
automatically provide web search, host MCP connections, custom host agent types
or their credentials. Tools and subagents mounted here run outside the kit's job
accounting (`budget` counts top-level workers only) and effect tracking.
Interrupted tool calls are not rerun automatically; a tool that must finish can
declare Pi's `replay: 'safe'` (see Flue's [durability guide](https://beta.flueframework.com/docs/guide/durability/#replay-safe-tools)).

## Operate and re-enter

Use the workspace launcher, not a file inside the plugin cache:

```sh
node /absolute/workflow-space/flue.mjs inspect audit-1
node /absolute/workflow-space/flue.mjs cancel audit-1
node /absolute/workflow-space/flue.mjs resume audit-1
```

- `inspect` prints saved status, whether the owner is alive, worker counts,
  live shell process groups, errors and artifact paths. It starts nothing.
- `cancel` discards the run's in-flight work: it sends `SIGUSR2` to the live
  owner, waits for it to exit, then prints the inspection. The owner aborts every
  live worker through Flue, records them as `aborted`, and kills any command
  they left running before it collects their patches. `cancel` fails if a
  recorded command is still alive afterwards.
- `SIGINT`/`SIGTERM` (Ctrl-C, a host timeout) only stop the owner: it kills the
  attempt's running commands and exits at once, in-flight jobs stay `pending`,
  `inspect` shows `execution: interrupted`, and `resume` re-attaches them at
  once.
- When a worker's shell exits (finished, timed out or aborted), anything left in
  its process group is killed. A process that starts its own process group or
  session is not tracked; workers are told not to leave such work behind.
- `--timeout` counts from a worker's first start, across crashes and
  interruptions (the deadline is saved in `state.json` before the first
  dispatch). Past it, the worker's running work is aborted and the worker
  fails alone; the run continues. A reply that settled before the deadline
  still counts. Resume an interrupted run within that budget, or give runs that
  may sit unattended a larger `--timeout`; a worker past it fails on resume.
- `resume` uses the saved configuration and the runtime that created the run.
  It re-enters the pinned program from its start and reuses any job whose key
  and inputs match a saved one: `completed` returns the saved result, `failed`
  and `aborted` return `null`, `pending` dispatches the same keyed request and
  Flue returns the existing submission (or runs it if it was never admitted).
- `resume` refuses to start when the pinned program changed, a retained
  snapshot workspace is missing, or a shell command from the previous attempt
  is still running (its process group and start time are journaled at spawn).
  Stop such commands yourself; do not edit the journal.
- The journal records workers, phases, logs, failures and shell commands, not
  individual tool calls.
- Only the owner opens Flue's storage (`runs/<id>/flue/`): Flue does not allow
  two processes on one worker at a time, so `inspect` reads `state.json` and the
  journal instead.
- `prune` deletes runtime installations that neither the current setup nor any
  saved run uses. `setup.mjs`, `prune` and the creation step of `run` take turns
  through a workspace lock (waiting up to two minutes), so prune never removes a
  runtime a new run is pinning. A run directory without a manifest is an
  interrupted creation; prune refuses until it is removed. Prune also removes
  leftovers of setups that failed or crashed. After installing a
  new version of this plugin, set up a fresh workspace rather than reusing one
  an earlier draft created.
- Keep the whole run directory intact; a deleted `flue/` directory makes
  pending work run again. What survives inside a worker is Flue's contract, see its
  [durability guide](https://beta.flueframework.com/docs/guide/durability/).

## CLI and authentication

| Command | Purpose |
|---|---|
| `check /path/program.mjs` | Syntax-check its program directory; no program or model execution |
| `doctor --model … --auth …` | Validate local runtime/config/credentials; no model request |
| `run /path/program.mjs --id … --cwd … --model … --auth … --access unrestricted` | Create a new run; existing IDs are refused |
| `inspect ID` / `cancel ID` / `resume ID` | Operate the saved run; no configuration overrides |
| `prune` | Remove runtime installations no run uses |

Run options: `--effort low`, `--concurrency 6`, `--max-jobs 1000`, `--timeout 600`
(seconds per worker, one budget from its first start), and either `--args JSON` or `--args-file PATH`. IDs are
1–48 lowercase letters/digits/hyphens, starting with a letter or digit. Always
quote JSON supplied in shell arguments.

| Explicit choice | Credential source |
|---|---|
| `--model openai-codex/gpt-6.2-sol --auth pi` | Existing valid OpenAI (ChatGPT/Codex subscription) OAuth record at `~/.pi/agent/auth.json` |
| `--model anthropic/MODEL --auth pi` | Existing valid Anthropic (Claude Pro/Max subscription) OAuth record at `~/.pi/agent/auth.json`; requests are sent as pi-ai builds them, with nothing added |
| Same plus `--auth-file /absolute/auth.json` | Deliberately selected existing pi-format file; never make a credential copy for this |
| `--model openai/MODEL --auth env:VARIABLE` | Only that API-key environment variable; explicitly selects API billing |
| `--model anthropic/MODEL --auth env:VARIABLE` | Only that API-key environment variable; explicitly selects API billing |
| `--model openai-codex/MODEL --auth env:VARIABLE` | Refused: Codex models need `--auth pi`; use `openai/MODEL` with an API key |

The provider resolves the selected credential read-only. Expired/missing OAuth
requires the user to log in/refresh through pi separately; the runner cannot do
it and has no paid-key fallback. Claude/Codex login alone does not supply this
pi credential. No host model/context/settings/auth inheritance is implied.
Do not put keys in arguments, programs, `args`, reports, tool results or logs.

| Exit | Meaning |
|---|---|
| `0` | Command succeeded; `run`/`resume` had no counted worker/composition failures. Inspect the **domain result** separately |
| `2` | Counted terminal worker/composition failures, or answers whose review heads did not check them (summary `unchecked`); possibly with a useful result file |
| `1` | Fatal failure or refusal; a cancelled or interrupted `run`/`resume` also exits `1` |

A successful `cancel` command exits `0` to confirm shutdown, not task success;
its owner process may exit `1` for cancellation. Inspect worker outcomes separately.

A program can return `{status: 'failed'}` with exit `0`: domain status is authored
policy, not a runner exit-code convention. Tool failures are reported separately
and may be followed by successful worker repair. Neither exit `0` nor
`execution: 'finished'` proves task correctness or completeness.
