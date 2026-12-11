// pi session da09a258 (head review-pr93), 2026-12-11: a worker with heads can submit, get a finding and work on
// past the view's window; its submission and earlier reviews must still be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { init, useModel, useTool } from '@flue/runtime';
import { memory, start } from '@flue/runtime/node';
import { conversationMessages } from '@flue/sdk';
import * as v from 'valibot';
import { wholeView } from '../lib/jobs.mjs';

test('wholeView pages in the entries before the view window, also past one page', async t => {
  const steps = 300;
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'm' }] });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('submit_result', { value: 42 }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('Submitted.')),
    ...Array.from({ length: steps }, (_, n) => fauxAssistantMessage(fauxToolCall('look', { n }), { stopReason: 'toolUse' })),
    fauxAssistantMessage(fauxText('42 stands.')),
  ]);
  function Agent() {
    useModel('faux/m');
    useTool({ name: 'submit_result', description: 'Submit.', input: v.object({ value: v.number() }), run: () => 'Result accepted.' });
    useTool({ name: 'look', description: 'Look.', input: v.object({ n: v.number() }), run: () => 'nothing' });
    return 'Work.';
  }
  const flue = await start({ agents: [Agent], db: memory(), providers: [faux.provider] });
  t.after(() => flue.stop());
  const agent = init(Agent, { id: 'whole-view' });
  await agent.read(await agent.dispatch('go'));
  await agent.read(await agent.dispatch('A head finding: check again.'));
  const submissions = view => conversationMessages(view).flatMap(message => message.tools ?? []).filter(tool => tool.name === 'submit_result');
  const window = await agent.view();
  assert.ok(window.before !== undefined && submissions(window).length === 0, 'the submission lies before the window');
  const whole = await wholeView(agent);
  assert.equal(whole.before, undefined);
  assert.deepEqual(submissions(whole).map(tool => tool.args), [{ value: 42 }]);
  const ids = whole.entries.map(entry => entry.id);
  assert.deepEqual(ids, [...new Set(ids)].sort((a, b) => a - b), 'entries are unique and in order');
  assert.equal(conversationMessages(whole).filter(message => message.type === 'assistant').length, steps + 3);
});
