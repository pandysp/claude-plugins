// Updated for Flue 3 by pi session b48f52aa-4649-4269-8a38-3735e216332b, 2026-12-08.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import { workers, validator } from '../lib/workers.mjs';
import { json } from '../lib/files.mjs';
import { message } from '../lib/primitives.mjs';

const config = { model: 'openai-codex/gpt-6.2-sol', effort: 'low', cwd: '/tmp', timeoutMs: 10_000 };
const { normalize } = workers({ config, provider: openaiCodexProvider() });

test('bad options/model/tool/schema fail locally rather than falling back', () => {
  assert.throws(() => normalize('hello', { models: 'other' }), /Unknown.*models/);
  assert.throws(() => normalize('hello', { model: 'anthropic/anything' }), /not available under the selected/);
  assert.throws(() => normalize('hello', { tools: ['read'] }), /tools option was removed.*sandbox: false.*worker\.mjs/);
  assert.throws(() => normalize('hello', { sandbox: 'no' }), /sandbox must be true or false/);
  assert.throws(() => normalize('hello', { heads: ['navigator.md'] }), /Review heads are not available on Flue 3 yet/);
  assert.deepEqual(normalize('hello', { heads: [] }).heads, [], 'heads are recorded (empty) so enabling them later keeps job identities');
  assert.throws(() => normalize('hello', { schema: { type: 'object', propreties: {} } }), error => {
    assert.match(message(error), /Invalid result schema:.*unknown keyword/);
    assert.equal(message(error).match(/propreties/g)?.length, 1, 'the cause is printed once');
    return true;
  });
  assert.throws(() => normalize('hello', { isolation: 'container' }), /isolation must be/);
});

test('model selection is validated during normalization, including the default', () => {
  const worker = workers({ config: { ...config, model: 'openai-codex/not-a-model' }, provider: openaiCodexProvider() });
  assert.throws(() => worker.normalize('hello', {}), /not available under the selected/);
  assert.throws(() => worker.normalize('hello', { model: 'openai-codex/also-missing' }), /not available under the selected/);
  assert.equal(worker.normalize('hello', { model: config.model }).model, config.model);
});

test('worker.mjs must be a synchronous function', () => {
  assert.throws(() => workers({ config, provider: openaiCodexProvider(), hook: async () => {} }), /synchronous/);
  assert.equal(normalize('work', {}).sandbox, true, 'workers get file and shell tools unless sandbox: false');
});

test('result schemas validate formats and exclusive unions, not a lossy translation', () => {
  const validate = validator({ type: 'object', properties: {
    address: { type: 'string', format: 'email' },
    value: { oneOf: [{ type: 'integer' }, { minimum: 0, type: 'number' }] },
  }, required: ['address', 'value'], additionalProperties: false });
  assert.equal(validate({ address: 'not an email', value: -1 }), false);
  assert.equal(validate({ address: 'a@example.invalid', value: 2 }), false);
  assert.equal(validate({ address: 'a@example.invalid', value: -1 }), true);
});

test('compiled result validators own the schema behind their content key', () => {
  const schema = { type: 'object', properties: { value: { enum: [{ stamp: 'original' }] } }, required: ['value'], additionalProperties: false };
  const key = json(schema);
  const validate = validator(schema);
  schema.properties.value.enum[0].stamp = 'changed';
  assert.equal(validate({ value: { stamp: 'original' } }), true);
  assert.equal(validate({ value: { stamp: 'changed' } }), false);
  assert.equal(validator(JSON.parse(key)), validate);
  const changed = validator(schema);
  assert.notEqual(changed, validate);
  assert.equal(changed({ value: { stamp: 'changed' } }), true);
  assert.equal(changed({ value: { stamp: 'original' } }), false);
  assert.equal(validate({ value: { stamp: 'original' } }), true);
});

test('per-call schemas and native-hook data are ordinary JSON, not predefined roles', () => {
  for (const field of ['discovered_file', 'another_shape']) {
    const task = normalize('work', { schema: { type: 'object', properties: { [field]: { type: 'string' } } }, data: { arbitrary: [42] } });
    assert(task.schema.properties[field]);
    assert.deepEqual(task.data, { arbitrary: [42] });
    assert.doesNotThrow(() => json(task));
  }
  assert.throws(() => json({ unsupported: undefined }), /JSON/);
  assert.throws(() => json({ unsupported: NaN }), /JSON/);
});

// verify-review head of pi session da09a258, 2026-12-08: Node fires a setTimeout over 2^31-1 ms at once,
// which would abort every worker as timed out; such a --timeout is refused instead.
test('a --timeout beyond what a Node timer can hold is refused, the largest one is accepted', async () => {
  const { main } = await import('../lib/cli.mjs');
  const args = timeout => ['doctor', '--model', 'openai-codex/gpt-6.2-sol', '--auth', 'env:FLUE_TIMEOUT_TEST_KEY_UNSET', '--timeout', String(timeout)];
  await assert.rejects(main('/tmp', args(2_147_484)), /timeout must be at most 2147483 seconds/);
  await assert.rejects(main('/tmp', args(2_147_483)), error => !/timeout must be at most/.test(error.message));
});
