# Add one custom tool

This example teaches the `worker.mjs` seam, not a reason to delegate arithmetic
to a model. A worker calls a pure `text_facts` tool, returns structured fields,
and the ordinary calling program checks those fields with Node. A separate
consumer check also requires the record only the tool writes.

There is no new worker loop, tool server or fixed role. `worker.mjs` is a Flue
custom hook: it mounts the tool with `useTool(defineTool(...))` for workers whose
`data` asks for it. The worker runs with `sandbox: false`, so it has no file or
shell tools and `text_facts` is its only way to measure. See the
[API contract](../../references/api.md#custom-tools-and-native-hooks).

## Run on non-sensitive sample text

Set `SKILL` to the installed skill directory and choose an unused `ROOT`.
The source directory can be empty. The tool appends one line per call to
`text-facts.jsonl` there; the worker itself reads and edits nothing.

```sh
SKILL=/absolute/path/to/skills/flue-workflows
ROOT=/absolute/new-flue-tool-example
mkdir "$ROOT"
mkdir "$ROOT/source"
cp -R "$SKILL/examples/custom-tool" "$ROOT/program"
printf '%s\n' '{"text":"café 🌱"}' > "$ROOT/args.json"
node "$SKILL/scripts/setup.mjs" "$ROOT/workflow-space"
node "$ROOT/workflow-space/flue.mjs" doctor --model openai-codex/gpt-6.2-sol --auth pi
node "$ROOT/workflow-space/flue.mjs" check "$ROOT/program/program.mjs"
node "$ROOT/workflow-space/flue.mjs" run "$ROOT/program/program.mjs" \
  --id text-1 --cwd "$ROOT/source" \
  --model openai-codex/gpt-6.2-sol --auth pi --access unrestricted \
  --args-file "$ROOT/args.json"
node "$ROOT/workflow-space/flue.mjs" inspect text-1 > "$ROOT/inspection.json"
node "$ROOT/program/verify.mjs" "$ROOT/inspection.json" "$ROOT/args.json" "$ROOT/source"
```

Authentication must already be valid. `--auth pi` selects the runner's read-only
pi subscription route, not the main host's login; see
[credential sources](../../references/api.md#cli-and-authentication). Do not
copy credentials, put keys in arguments or use secrets as the text to hash.
Hashing is not a substitute for keeping credentials out of artifacts.

The result is complete only if all three fields match the caller's computation;
it is failed if the worker fails or returns wrong facts. This single-item
example has no partial-success case or omitted work. The
[coding example](../../../../README.md#a-disposable-coding-example) demonstrates
partial outcomes, explicit omissions and a multi-item coverage ledger.
`verify.mjs` throws on an incomplete run, wrong values, or a missing tool record.
A valid JSON shape or model assertion alone does not pass it.

## Boundaries

- `data: { textFacts: true }` makes `worker.mjs` mount this tool; the runtime
  also supplies its structured final-result tool. This is not OS containment:
  custom tool code remains trusted JavaScript with host access.
- The tool's `input` schema (Valibot) is separate from the worker's result schema.
- Finished matching jobs are reused on `resume`. A pending worker re-attaches
  to its Flue submission. A tool call interrupted by a crash is not repeated
  automatically, but the worker may call it again, so a custom tool must be
  safe to run more than once.
- `check` is a syntax check, not live proof; `verify.mjs` is the consumer check.
