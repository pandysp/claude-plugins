// Updated for Flue 3 by pi session b48f52aa-4649-4269-8a38-3735e216332b, 2026-12-08.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { local } from '@flue/runtime/node';
import { recordCommands, liveCommandGroups, killGroup } from '../lib/commands.mjs';

// Pi's ExecutionEnv reads only the abort signal from a call's context.
const context = { abortSignal: new AbortController().signal };
async function run(sandbox, command) {
  let stdout = '';
  const result = await sandbox.exec(command, { onOutput: (text, _context, info) => { if (info.stream === 'stdout') stdout += text; } }, context);
  if (!result.ok) throw result.error;
  return { exitCode: result.value.exitCode, stdout };
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('shell commands run by Flue are recorded; git and other helpers are not', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flue-commands-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pids = [];
  const recorder = recordCommands(pid => pids.push(pid), error => { throw error; });
  t.after(recorder.stop);
  const sandbox = local({ cwd: dir }).createSandbox({ id: 'test' });
  const result = await run(sandbox, 'echo $$');
  assert.equal(result.exitCode, 0);
  await new Promise((resolve, reject) => spawn('git', ['--version']).on('exit', resolve).on('error', reject));
  assert.deepEqual(pids, [Number(result.stdout.trim())]);
});

// Flue 3 (Pi's NodeExecutionEnv) kills a command's process group only on abort or timeout. A background
// child of a command that exited normally keeps running unless the recorder kills it.
for (const recorded of [false, true]) {
  test(recorded ? 'the recorder kills a background child its finished command left behind' : 'without the recorder, a background child outlives its finished command', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'flue-commands-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const recorder = recorded ? recordCommands(() => {}, error => { throw error; }) : null;
    t.after(() => recorder?.stop());
    const { stdout } = await run(local({ cwd: dir }).createSandbox({ id: 'test' }), 'sleep 30 >/dev/null 2>&1 & echo $!');
    const child = Number(stdout.trim());
    t.after(() => { try { process.kill(child, 'SIGKILL'); } catch {} });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(alive(child), !recorded);
  });
}

test('a recorded process group that is still alive is reported until it exits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flue-commands-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  await new Promise(resolve => child.once('spawn', resolve));
  await writeFile(join(dir, 'events.jsonl'), JSON.stringify({ type: 'command', pid: child.pid, at: new Date().toISOString() }) + '\n' + JSON.stringify({ type: 'log' }) + '\n');
  assert.deepEqual(await liveCommandGroups(dir), [child.pid]);
  process.kill(-child.pid, 'SIGKILL');
  await new Promise(resolve => child.once('exit', resolve));
  assert.deepEqual(await liveCommandGroups(dir), []);
  assert.deepEqual(await liveCommandGroups(join(dir, 'missing')), []);
});

test('a recorded pid now used by an unrelated, newer process is not reported', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flue-commands-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  await new Promise(resolve => child.once('spawn', resolve));
  // Same pid, but journaled an hour before this process started: the pid was reused.
  await writeFile(join(dir, 'events.jsonl'), JSON.stringify({ type: 'command', pid: child.pid, at: new Date(Date.now() - 3_600_000).toISOString() }) + '\n');
  assert.deepEqual(await liveCommandGroups(dir), []);
});

test('a group whose members have all exited but are not yet reaped counts as stopped', async t => {
  // The parent forks a child that leads its own group and exits at once. The parent
  // never reaps it, so the group holds only a zombie (macOS then answers kill with EPERM).
  const dir = await mkdtemp(join(tmpdir(), 'flue-commands-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const parent = spawn('perl', ['-e', '$| = 1; my $c = fork; if (!$c) { setpgrp(0, 0); exit 0 } sleep 1; print "$c\\n"; sleep 30'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => parent.kill('SIGKILL'));
  const zombie = Number(await new Promise(resolve => parent.stdout.once('data', data => resolve(String(data).trim()))));
  assert.ok(zombie > 0);
  assert.doesNotThrow(() => killGroup(zombie));
  await writeFile(join(dir, 'events.jsonl'), JSON.stringify({ type: 'command', pid: zombie, at: new Date().toISOString() }) + '\n');
  assert.deepEqual(await liveCommandGroups(dir), []);
});
