// Runs the real CLI, runtime, Flue and SQLite. Only the model transport is
// scripted (pi-ai's faux provider) and the network is forbidden.
//
//   node native-worker-child.mjs WORKSPACE run|resume PROGRAM TRACE
//
// FLUE_FIXTURE_RESPONSE   structured (default) | text | invalid-first (an invalid
//                         submit_result, then a valid one) | tool-error-first (a
//                         call to the program's `broken` tool, then a valid result) |
//                         tool-twice (two `broken` calls, then a valid result)
//                         submit-beside-tool (submit_result and `broken` in one step) |
//                         effect (`broken` until a tool result is in the context, then a valid result) |
//                         empty (a final answer with no text, as a `length` stop can leave)
// FLUE_FIXTURE_TIMEOUT    --timeout in seconds
// FLUE_FIXTURE_MAX_JOBS   --max-jobs (default 5)
// FLUE_FIXTURE_BLOCK      hold the first model call open until the process is
//                         signalled or killed (cancel/crash/deadline tests)
// Updated for Flue 3 by pi session b48f52aa-4649-4269-8a38-3735e216332b, 2026-12-08.
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';

const [workspace, mode, program, trace] = process.argv.slice(2);
const record = value => appendFileSync(trace, JSON.stringify(value) + '\n');
let syntaxChecks = 0;
const { execFileSync } = childProcess;
childProcess.execFileSync = (file, args, options) => {
  if (file === process.execPath && args[0] === '--check') syntaxChecks++;
  return execFileSync(file, args, options);
};
syncBuiltinESMExports();
const faux = fauxProvider({ provider: 'openai', api: 'flue-fixture', models: [{ id: 'flue-fixture' }] });
const toolUse = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });
let replies = 0;
const reply = context => {
  const mode = process.env.FLUE_FIXTURE_RESPONSE ?? 'structured';
  const first = replies++ === 0;
  if (mode === 'text') return fauxAssistantMessage('checked text');
  if (mode === 'empty') return fauxAssistantMessage('');
  if (mode === 'invalid-first' && first) return toolUse('submit_result', { answer: 'not a number' });
  if (mode === 'tool-error-first' && first) return toolUse('broken', {});
  if (mode === 'tool-twice' && replies <= 2) return toolUse('broken', {});
  if (mode === 'effect') return context.messages.some(m => m.role === 'toolResult') ? toolUse('submit_result', { answer: 42 }) : toolUse('broken', {});
  if (mode === 'submit-beside-tool') return first ? fauxAssistantMessage([fauxToolCall('submit_result', { answer: 42 }), fauxToolCall('broken', {})], { stopReason: 'toolUse' }) : fauxAssistantMessage('done');
  return toolUse('submit_result', { answer: 42 });
};
let blocked = false;
const respond = async (context, options, _state, model) => {
  faux.appendResponses([respond]); // every call re-queues itself: unlimited scripted replies
  record({ event: 'model-call' });
  const block = async () => {
    blocked = true;
    record({ event: 'model-blocked' });
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
    record({ event: 'model-aborted' });
  };
  if (process.env.FLUE_FIXTURE_BLOCK && !blocked) await block();
  return reply(context);
};
faux.setResponses([respond]);
let fetchCalls = 0;
globalThis.fetch = () => { fetchCalls++; throw new Error('Network forbidden in the fixture'); };
process.env.FLUE_FIXTURE_KEY = 'not-a-credential';

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/lib/provider.mjs') && specifier === '@earendil-works/pi-ai/providers/openai') return { url: 'flue-fixture:provider', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'flue-fixture:provider') return { format: 'module', source: 'export const openaiProvider = () => globalThis.__flueFixtureProvider;', shortCircuit: true };
    return next(url, context);
  },
});
globalThis.__flueFixtureProvider = faux.provider;

const { cli } = await import('../../lib/cli.mjs');
await cli(workspace, mode === 'run'
  ? ['run', program, '--id', 'fixture', '--cwd', dirname(program), '--model', 'openai/flue-fixture', '--auth', 'env:FLUE_FIXTURE_KEY',
    '--access', 'unrestricted', '--effort', 'off', '--concurrency', process.env.FLUE_FIXTURE_CONCURRENCY ?? '2', '--max-jobs', process.env.FLUE_FIXTURE_MAX_JOBS ?? '5',
    ...(process.env.FLUE_FIXTURE_TIMEOUT ? ['--timeout', process.env.FLUE_FIXTURE_TIMEOUT] : [])]
  : ['resume', 'fixture']);
record({ event: 'finished', exitCode: process.exitCode ?? 0, modelCalls: faux.state.callCount, fetchCalls, syntaxChecks });
