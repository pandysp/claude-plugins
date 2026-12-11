// Flue 3 jobs: rewritten by pi session b48f52aa-4649-4269-8a38-3735e216332b, 2026-12-08.
import { mkdir, stat, realpath, rm } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { init } from '@flue/runtime';
import { conversationMessages } from '@flue/sdk';
import { readReviews } from 'pi-hydra/flue';
import { RunError } from './primitives.mjs';
import { hash, json } from './files.mjs';
import { snapshot, collect } from './workspace.mjs';
import { SUBMIT } from './workers.mjs';

// A job's id: its explicit key, or its inputs plus how often the same inputs
// were already requested in this program invocation.
export function jobId(namespace, descriptor, key, occurrences) {
  const identity = hash(json(descriptor));
  const occurrenceKey = `${namespace}:${identity}`;
  const occurrence = occurrences.get(occurrenceKey) ?? 0;
  occurrences.set(occurrenceKey, occurrence + 1);
  return { identity, id: 'worker-' + hash(key === undefined ? `${occurrenceKey}:${occurrence}` : `${namespace}:key:${key}`) };
}

async function workingDirectory(run, cwd) {
  cwd = await realpath(resolve(run.config.cwd, cwd));
  if (!(await stat(cwd)).isDirectory()) throw new RunError(`Working directory is not a directory: ${cwd}`);
  if (run.runtimeRoot.startsWith(cwd + sep) || run.dir.startsWith(cwd + sep)) throw new RunError('Working directories must not contain the workflow workspace.');
  return cwd;
}

// The claimed job, after the reuse/duplicate/admission rules. `undefined` means reuse.
function claim(run, { namespace, descriptor, key }) {
  const { state, config } = run;
  const { id, identity } = jobId(namespace, descriptor, key, run.occurrences);
  let job = state.jobs[id];
  if (job && job.identity !== identity) throw new RunError(`Key ${key} was reused with different inputs; use a distinct key.`);
  state.calls++;
  if (job && job.status !== 'pending') {
    state.reused++;
    run.emit({ type: 'worker-reused', id, label: descriptor.label, phase: descriptor.phase, status: job.status });
    return { job, reused: true };
  }
  if (!job) {
    if (Object.keys(state.jobs).length >= config.maxJobs) throw new RunError(`Run-wide worker limit ${config.maxJobs} reached; no new worker was admitted.`);
    job = state.jobs[id] = { id, key: key ?? null, identity, descriptor, status: 'pending', result: null, error: null, artifact: null, workspace: null };
  }
  return { job, reused: false };
}

// A structured worker's validated object: its final step must be exactly one successful submit_result call.
// Earlier rejected calls are fine; text after it, or another tool beside it, is not a result. The object is read
// from the conversation, which the read just settled, through Flue's public message projection.
const finalAnswer = view => conversationMessages(view).filter(message => message.type === 'assistant' && !message.streaming).at(-1);

// The whole conversation as a view. view() holds only a window over the newest entries (50 to 100), and a worker with
// heads can have submitted, and been reviewed, before it: the older entries are paged in (review-pr93, pi da09a258,
// 2026-12-11).
export async function wholeView(client) {
  const view = await client.view();
  if (view.before === undefined) return view;
  // A continued scan's cursor does not keep maxEntryId, so the paging stops at the window itself.
  const older = [];
  let page = await client.entries({ maxEntryId: view.before, order: 'ascending', limit: 200 });
  for (;;) {
    const items = page.items.filter(entry => entry.id <= view.before);
    older.push(...items);
    if (!page.next || items.length < page.items.length) break;
    page = await client.entries({ cursor: page.next, limit: 200 });
  }
  if (older.at(-1)?.id !== view.before) throw new Error(`Could not page in the entries before the view (up to ${view.before}).`);
  const { before: _before, ...rest } = view;
  return { ...rest, entries: [...older, ...view.entries] };
}

function submitted(view, reviewed) {
  if (reviewed) {
    // With heads the worker ends on text after its submission (see workers.mjs): the last successful submission
    // made on its own counts.
    const answers = conversationMessages(view).filter(message => message.type === 'assistant' && !message.streaming);
    if (answers.at(-1)?.tools?.length) throw new WorkerFailure(`Worker with heads did not end on a text answer after ${SUBMIT}.`);
    const step = answers.findLast(message => message.tools?.some(tool => tool.name === SUBMIT && tool.result && !tool.result.isError));
    if (!step || step.tools.length !== 1) throw new WorkerFailure(`Worker with heads made no successful ${SUBMIT} call on its own.`);
    return step.tools[0].args;
  }
  const [call, ...others] = finalAnswer(view)?.tools ?? [];
  if (call?.name !== SUBMIT || others.length || !call.result || call.result.isError) {
    throw new WorkerFailure(`Worker finished without a final step consisting of one successful ${SUBMIT} call.`);
  }
  return call.args;
}

class WorkerFailure extends Error {
  constructor(text, status = 'failed') { super(text); this.status = status; }
}

// Runs one worker call to a result, `null` for a failed/aborted worker, or a thrown fatal error
// (including the run's abort reason once the run is cancelled or failing).
// `run` holds the attempt's shared state: { dir, runtimeRoot, config, state, Worker, persist, emit, signal, clients, aborts, attempt, dispatched, occurrences }.
export async function job(run, { namespace, descriptor, key }) {
  descriptor.cwd = await workingDirectory(run, descriptor.cwd);
  const { job, reused } = claim(run, { namespace, descriptor, key });
  if (reused) return job.status === 'completed' ? structuredClone(job.result) : null;
  const { id } = job;
  const { label, phase } = descriptor;
  const client = init(run.Worker, { id });
  run.clients.set(id, client);
  let timer;
  try {
    if (descriptor.isolation === 'snapshot' && !job.workspace) {
      const cwd = join(run.dir, 'workspaces', id);
      await mkdir(join(run.dir, 'workspaces'), { recursive: true });
      await rm(cwd, { recursive: true, force: true });
      job.workspace = { cwd, commit: await snapshot(descriptor.cwd, cwd) };
    }
    // One --timeout budget from the worker's first start, across interruptions and resumes.
    job.deadline ??= Date.now() + run.config.timeoutMs;
    await run.persist();
    run.signal.throwIfAborted();
    const task = { ...descriptor, cwd: job.workspace?.cwd ?? descriptor.cwd };
    run.dispatched.add(id);
    // One message per worker instance: a repeated dispatch (resume) returns the original submission.
    const receipt = await client.dispatch({ message: task.prompt, initialData: structuredClone(task), requestId: 'workflow-job' });
    if (run.signal.aborted) await client.abort();
    run.emit({ type: 'worker-started', id, label, phase, workspace: task.cwd, submissionId: receipt.submissionId });
    // Past the deadline the running work is aborted; a reply that already settled still counts.
    let expired = false;
    timer = setTimeout(() => { expired = true; run.aborts.push(run.attempt(() => client.abort())); }, Math.max(0, job.deadline - Date.now()));
    const reply = await client.read(receipt);
    if (reply.status !== 'done') {
      if (run.signal.aborted) throw new WorkerFailure(`Worker ${reply.reason}`, 'aborted');
      if (expired) throw new WorkerFailure(`Worker exceeded its ${run.config.timeoutMs / 1000} s timeout.`);
      const detail = reply.detail === undefined ? '' : `: ${typeof reply.detail === 'string' ? reply.detail : JSON.stringify(reply.detail)}`;
      throw new WorkerFailure(`Worker ${reply.reason}${detail}`);
    }
    // A `length` stop can settle as done with no text (withastro/flue#963): that is no answer, not an empty one.
    if (descriptor.schema === null && !reply.text?.trim()) throw new WorkerFailure('Worker finished without a text answer.');
    const view = descriptor.heads.length ? await wholeView(client) : descriptor.schema === null ? null : await client.view();
    job.result = JSON.parse(json(descriptor.schema === null ? reply.text : submitted(view, descriptor.heads.length > 0)));
    // Every head check becomes a head-check event. The final answer counts as checked only if a review of it has
    // a head that ran; otherwise (every check failed, or none ran) the run lists it as unchecked and exits 2.
    if (descriptor.heads.length) {
      const answer = finalAnswer(view)?.entryId;
      const reviews = readReviews(view.entries);
      for (const { answer: checked, round, unresolved, heads } of reviews) {
        for (const { head, outcome, findings, errorKind, error } of heads) {
          run.emit({ type: 'head-check', id, head, round, answer: checked, outcome, findings, unresolved, errorKind, error });
        }
      }
      job.unchecked = !reviews.some(review => review.answer === answer && review.heads.some(head => head.outcome !== 'failed'));
    }
    if (job.workspace) job.artifact = await collect(job.workspace.cwd, job.workspace.commit, join(run.dir, `${id}.patch`));
    job.status = 'completed';
    await run.persist();
    run.emit({ type: 'worker-completed', id });
    return structuredClone(job.result);
  } catch (error) {
    if (!(error instanceof WorkerFailure)) throw error;
    job.status = error.status;
    job.error = error.message;
    await run.persist();
    run.emit({ type: 'worker-failed', id, outcome: error.status, message: job.error });
    // Aborted because the run is cancelled or failing: reject, so the program stops
    // instead of reading the empty worker as an ordinary failure.
    if (run.signal.aborted) throw run.signal.reason;
    return null;
  } finally {
    clearTimeout(timer);
    run.clients.delete(id);
  }
}
