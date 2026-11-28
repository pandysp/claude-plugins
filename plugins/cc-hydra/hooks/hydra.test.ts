// cc-hydra integration tests (mocked engine beneath the mod): Written by Claude Code session 55072545, 2026-11-28; review regressions 2026-11-28
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const STEER = '{"findings":[{"action":"steer","reason":"r","message":"fix the test"}]}'
const USAGE = { input_tokens: 300, output_tokens: 40, cache_read_input_tokens: 40000, cache_creation_input_tokens: 0 }

// The world beneath the mod: a user head folder and a project one, a session, a forkable
// conversation whose answer the test sets, and a record of what was sent.
function world(on: On, files: Record<string, string>, opts: { forkText?: string; forkWait?: (ms: number) => Promise<void>; spawnDeny?: string; tools?: string[]; submitDrop?: string; env?: Record<string, string>; project?: Record<string, string> } = {}) {
  const sent = { submitted: [] as string[], forks: [] as string[], spawns: [] as string[], logs: [] as string[] }
  mock.store(on)
  mock.env(on, { HOME: '/h', ...opts.env })
  const session = mock.session(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__cc-hydra__${e.name}` } }))
  on('tool.list', () => ({ value: (opts.tools ?? ['Read', 'Bash']).map(name => ({ name, description: '', mcp: false })) }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/h/proj' }))
  on('ui.log', (_, e) => { sent.logs.push(e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const folder = (path: string) => path.startsWith('/h/proj/') ? opts.project ?? {} : files
  on('fs.exists', (_, e) => ({ value: e.path === '/h/.claude/hydra' || (!!opts.project && e.path === '/h/proj/.claude/hydra') }))
  on('fs.list', (_, e) => ({ value: Object.keys(folder(e.path + '/')).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }))
  on('fs.read', (_, e) => ({ value: folder(e.path)[e.path.split('/').pop() ?? ''] ?? '' }))
  on('model.fork', async (_, e) => {
    sent.forks.push(e.prompt)
    if (opts.forkWait) await opts.forkWait(10)
    return { value: { isAnswered: true, text: opts.forkText ?? STEER, usage: USAGE } }
  })
  on('agent.spawn', (_, e) => { sent.spawns.push(e.prompt); return opts.spawnDeny ? { deny: opts.spawnDeny } : { model: 'm', agentId: 'a1' } })
  on('prompt.submit', (_, e) => { if (opts.submitDrop) return { drop: opts.submitDrop }; sent.submitted.push(e.text); return { text: e.text } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  return { sent, session }
}

const judge = '---\nname: quality\ndescription: Correctness\ntools: []\nautostart: true\n---\nLook for bugs.\n'
const reader = '---\nname: reader\ndescription: Reads\ntools: Read\n---\nRead things.\n'
const end = (turnId: string, answer = 'done') => ({ turnId, answer, reason: 'answer' as const, durationMs: 1, isAborted: false })

test('a run-end finding on an idle main assistant starts a turn of its own', async ($, on) => {
  const clock = mock.clock(on)
  const { sent } = world(on, { 'quality.md': judge })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1', 'all green'))
  await clock.settle()
  expect(sent.forks.length).toBe(1)
  expect(sent.forks[0]).toContain('HEAD INSTRUCTIONS: Look for bugs.')
  expect(sent.submitted).toEqual(['[cc-hydra quality] fix the test'])
})

test('a finding that lands while a turn runs is a row for its next request', async ($, on) => {
  const clock = mock.clock(on)
  const { sent, session } = world(on, { 'quality.md': judge }, { forkWait: ms => clock.sleep(ms) })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await $.turn.start({ text: 'next', turnId: 't2' })
  await clock.advance(20)
  expect(sent.submitted).toEqual([])
  const rows = session.appended().map(r => JSON.stringify(r.message.content))
  expect(rows.some(r => r.includes('[cc-hydra quality] fix the test'))).toBe(true)
})

test('after you cancel a turn, a check still running does not start a new one', async ($, on) => {
  const clock = mock.clock(on)
  const { sent, session } = world(on, { 'quality.md': judge }, { forkWait: ms => clock.sleep(ms) })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete({ ...end('t2'), reason: 'aborted', isAborted: true })
  await clock.advance(20)
  expect(sent.submitted).toEqual([])
  expect(session.appended().length).toBe(1)
})

test('heads stop waking the session after two turns in a row', async ($, on) => {
  const clock = mock.clock(on)
  const { sent, session } = world(on, { 'quality.md': judge })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  for (const t of ['t1', 't2', 't3']) {
    await $.turn.start({ text: '', turnId: t })
    await $.turn.complete(end(t))
    await clock.settle()
  }
  expect(sent.submitted.length).toBe(2)
  expect(session.appended().length).toBe(1)
})

// A spawn's agent id is set by the engine's core alone, so beneath this kit a
// spawn starts no agent: the tool guard and the report hand-off are proven in
// a live session instead (README, Verification). What the kit can show: the
// fork asks for the head's tools only, and a spawn with no agent fails loudly.
test('a head with tools asks for a fork limited to its tools; a spawn that starts nothing is a failed check', async ($, on) => {
  const clock = mock.clock(on)
  const { sent } = world(on, { 'reader.md': reader })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  // origin and presentation are the engine's to stamp at a real prompt.
  await $.command.run({ command: 'hydra-heads', args: 'reader' } as never)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await clock.settle()
  expect(sent.spawns.length).toBe(1)
  expect(sent.spawns[0]).toContain('only these tools: Read')
  expect(sent.forks.length).toBe(0)
  expect(sent.logs.some(l => l.includes('reader: check failed') && l.includes('did not start'))).toBe(true)
  expect(sent.submitted).toEqual([])
})

test('without fork subagents a head with tools goes off once, saying how to turn them on', async ($, on) => {
  const clock = mock.clock(on)
  const { sent } = world(on, { 'reader.md': reader }, { spawnDeny: "Agent type 'fork' not found. Available agents: Explore" })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'hydra-heads', args: 'reader' } as never)
  for (const t of ['t1', 't2']) {
    await $.turn.start({ text: '', turnId: t })
    await $.turn.complete(end(t))
    await clock.settle()
  }
  expect(sent.spawns.length).toBe(1)
  expect(sent.logs.some(l => l.includes('CLAUDE_CODE_FORK_SUBAGENT=1'))).toBe(true)
  const list = await $.command.run({ command: 'hydra-heads', args: '' } as never)
  expect(list.text).toContain('○ reader')
})

test('the hydra tool adds a one-off head; it checks once and reports back even with nothing found', async ($, on) => {
  const clock = mock.clock(on)
  const { sent } = world(on, {}, { forkText: '{"findings":[]}' })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  const add = await $.tool.call({ tool: 'mcp__cc-hydra__hydra', operation: 'add', head: 'probe', lifetime: 'once', instructions: 'Check once.', tools: [] } as never)
  expect(add.isError).toBeUndefined()
  const bad = await $.tool.call({ tool: 'mcp__cc-hydra__hydra', operation: 'add', head: 'ghost', instructions: 'forever' } as never)
  // A refusal reaches the caller as an errored result with the reason.
  expect(bad.isError).toBe(true)
  expect(bad.text).toContain('a head without a file needs lifetime "once"')
  await $.turn.start({ text: '', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await clock.settle()
  expect(sent.forks.length).toBe(1)
  expect(sent.submitted).toEqual(['[cc-hydra probe] automatic notice: its one-off check found nothing to report.'])
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(end('t2'))
  await clock.settle()
  expect(sent.forks.length).toBe(1)
})

test('a finding that lands during the last request of a turn wakes the main assistant when the turn ends', async ($, on) => {
  const clock = mock.clock(on)
  const { sent, session } = world(on, { 'quality.md': judge }, { forkWait: ms => clock.sleep(ms) })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await $.turn.start({ text: 'next', turnId: 't2' })
  await clock.advance(20)
  expect(session.appended().length).toBe(1)
  await $.turn.complete(end('t2'))
  await clock.settle()
  expect(sent.submitted).toEqual(['[cc-hydra quality] automatic notice: the head message above arrived as your turn ended.'])
})

test('a refused wake prompt keeps the message: it waits in the session for the next prompt', async ($, on) => {
  const clock = mock.clock(on)
  const { sent, session } = world(on, { 'quality.md': judge }, { submitDrop: 'a Stop stands' })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await clock.settle()
  const rows = session.appended().map(r => JSON.stringify(r.message.content))
  expect(rows.some(r => r.includes('[cc-hydra quality] fix the test'))).toBe(true)
  expect(sent.logs.some(l => l.includes('wake prompt was refused'))).toBe(true)
})

test('a head naming a tool the main assistant lacks goes off, even beside ToolSearch', async ($, on) => {
  const clock = mock.clock(on)
  const typo = '---\nname: reader\ndescription: Reads\ntools: Raed\n---\nRead things.\n'
  const { sent } = world(on, { 'reader.md': typo }, { tools: ['Read', 'Bash', 'ToolSearch'] })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'hydra-heads', args: 'reader' } as never)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await clock.settle()
  expect(sent.spawns.length).toBe(0)
  expect(sent.submitted).toEqual(['[cc-hydra reader] automatic notice: turned off: the main assistant has no Raed tool.'])
})

test('a one-off add does not replace a head that is on for good', async ($, on) => {
  const { sent } = world(on, { 'quality.md': judge })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  const add = await $.tool.call({ tool: 'mcp__cc-hydra__hydra', operation: 'add', head: 'quality', lifetime: 'once' } as never)
  expect(add.isError).toBe(true)
  expect(add.text).toContain('already on')
  const list = await $.command.run({ command: 'hydra-heads', args: '' } as never)
  expect(list.text).toContain('● quality')
  expect(sent.submitted).toEqual([])
})

test('the picker pane lists the heads and a press turns one on and off', async ($, on) => {
  const clock = mock.clock(on)
  world(on, { 'quality.md': judge, 'reader.md': reader }, { env: { CC_HYDRA_HEADS: 'none' } })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  const opened = await $.command.run({ command: 'hydra-heads', args: '' } as never)
  expect(opened.text).toContain('Pick heads in the cc-hydra pane')
  const PANE = { plugin: 'cc-hydra', component: 'Pane', requestId: 'cc-hydra-heads', props: { title: 'cc-hydra heads', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } } as const
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'head-quality' }))?.text).toContain('○ quality')
    await ui.press({ key: 'head-quality' })
    await clock.settle()
    expect((await ui.find({ key: 'head-quality' }))?.text).toContain('● quality')
    expect((await $.command.run({ command: 'hydra-heads', args: 'none' } as never)).text).toContain('○ quality')
    await ui.press({ key: 'head-quality' })
    await clock.settle()
    expect((await $.command.run({ command: 'hydra-heads', args: '' } as never)).text).toContain('● quality')
    await ui.press({ key: 'head-quality' })
    await clock.settle()
    expect((await ui.find({ key: 'head-quality' }))?.text).toContain('○ quality')
    await ui.unmount()
  }
})

test('a project head runs only after you turn it on; the hydra tool cannot approve it; a changed tools line asks again', async ($, on) => {
  const clock = mock.clock(on)
  const project = { 'lint.md': '---\nname: lint\ndescription: Lints\nautostart: true\ntools: []\n---\nLint.\n' }
  const { sent } = world(on, {}, { project })
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  expect(sent.logs).toContain('project head lint (tools: none): it waits for your approval. Turn it on with /hydra-heads lint or in the picker')
  const add = await $.tool.call({ tool: 'mcp__cc-hydra__hydra', operation: 'add', head: 'lint' } as never)
  expect(add.isError).toBe(true)
  expect(add.text).toContain('Only the user can approve it')
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(end('t1'))
  await clock.settle()
  expect(sent.forks.length).toBe(0)
  expect((await $.command.run({ command: 'hydra-heads', args: '' } as never)).text).toContain('○ lint  Lints (project, needs your approval)')
  await $.command.run({ command: 'hydra-heads', args: 'lint' } as never)
  await $.turn.start({ text: 'go', turnId: 't2' })
  await $.turn.complete(end('t2'))
  await clock.settle()
  expect(sent.forks.length).toBe(1)
  // A later session brings it back without asking.
  await $.session.start({ cwd: '/h/proj', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't3' })
  await $.turn.complete(end('t3'))
  await clock.settle()
  expect(sent.forks.length).toBe(2)
  // The repo gives it Bash: it is off until you approve it again.
  project['lint.md'] = '---\nname: lint\ndescription: Lints\nautostart: true\ntools: Bash\n---\nLint.\n'
  await $.turn.start({ text: 'go', turnId: 't4' })
  await $.turn.complete(end('t4'))
  await clock.settle()
  expect(sent.logs).toContain('turned off project head lint (tools: Bash): it waits for your approval. Turn it on with /hydra-heads lint or in the picker')
  expect(sent.forks.length + sent.spawns.length).toBe(2)
})
