// Updated for Flue 3 by pi session b48f52aa-4649-4269-8a38-3735e216332b, 2026-12-08.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [inspectionPath, argsPath, source] = process.argv.slice(2);
if (!inspectionPath || !argsPath || !source) throw new Error('Usage: node verify.mjs INSPECTION.json ARGS.json SOURCE_DIR');
const inspection = JSON.parse(await readFile(inspectionPath, 'utf8'));
const args = JSON.parse(await readFile(argsPath, 'utf8'));
assert.equal(typeof args.text, 'string', 'args.text must be literal text');
assert.equal(inspection.execution, 'finished');
assert.equal(inspection.ownerAlive, false);
assert.equal(inspection.compositionErrors, 0);
const report = JSON.parse(await readFile(inspection.result, 'utf8'));
assert.equal(report.status, 'complete');
assert.deepEqual(report.omitted, []);
const expected = {
  utf8Bytes: Buffer.byteLength(args.text, 'utf8'),
  codePoints: [...args.text].length,
  sha256: createHash('sha256').update(args.text, 'utf8').digest('hex'),
};
assert.deepEqual(report.result, expected);
const job = inspection.jobs.find(item => item.key === 'text-facts');
assert.ok(job, 'The text-facts worker must be recorded');
assert.equal(job.status, 'completed');
// The worker had no file or shell tools, so only a real text_facts call can have written this record.
const records = (await readFile(join(source, 'text-facts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
assert.ok(records.some(record => JSON.stringify(record) === JSON.stringify(expected)), 'A text_facts call must have recorded these facts; a plausible answer alone is not enough');
console.log('PASS: actual custom-tool completion and independently checked text facts');
