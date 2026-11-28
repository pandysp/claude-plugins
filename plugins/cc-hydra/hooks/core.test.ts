// cc-hydra core tests: Written by Claude Code session 55072545, 2026-11-28
import { expect, test } from 'claude-code/testing'
import { judgePrompt, parseDecision, parseHeadFile, parseToolInput, toolAllowed } from './core'
import type { Head } from './core'

const file = (front: string, body = 'Check things.') => `---\n${front}\n---\n${body}\n`

test('a judging head file parses; unknown keys and missing fields are refused with the reason', async () => {
  const ok = parseHeadFile(file('name: quality\ndescription: Correctness\ntools: []\nautostart: true'), '/h/q.md', 'user')
  expect('head' in ok && ok.head).toEqual({ name: 'quality', description: 'Correctness', autostart: true, instructions: 'Check things.', tools: [], source: 'user', path: '/h/q.md' })
  const unknown = parseHeadFile(file('name: q\ndescription: d\nmodel: haiku'), '/h/q.md', 'user')
  expect('error' in unknown && unknown.error).toContain('unknown key "model"')
  const noDesc = parseHeadFile(file('name: q\ntools: []'), '/h/q.md', 'user')
  expect('error' in noDesc && noDesc.error).toBe('description is missing')
  const none = parseHeadFile(file('name: none\ndescription: d'), '/h/n.md', 'user')
  expect('error' in none).toBe(true)
})

test('tools: omitted means the main tools, a list narrows, [] judges', async () => {
  const all = parseHeadFile(file('name: a\ndescription: d'), '/a.md', 'project')
  expect('head' in all && all.head.tools).toBe(null)
  const some = parseHeadFile(file('name: a\ndescription: d\ntools: read, grep, find'), '/a.md', 'project')
  expect('head' in some && some.head.tools).toEqual(['read', 'grep', 'find'])
  expect(toolAllowed(['read', 'find'], 'Read')).toBe(true)
  expect(toolAllowed(['read', 'find'], 'Glob')).toBe(true)
  expect(toolAllowed(['read'], 'Bash')).toBe(false)
  expect(toolAllowed(['read'], 'REPL')).toBe(true)
  expect(toolAllowed(null, 'Bash')).toBe(true)
  expect(toolAllowed(['hydra'], 'mcp__cc-hydra__hydra')).toBe(true)
})

test('answers: findings join into one steer, noop is none, a bad finding rejects all', async () => {
  expect(parseDecision('{"findings":[{"action":"steer","message":"a"},{"action":"steer","message":"b"}]}')).toEqual({ steer: 'a | b', done: false })
  expect(parseDecision('{"findings":[]}')).toEqual({ steer: null, done: false })
  expect(parseDecision('```json\n{"findings":[],"done":true}\n```')).toEqual({ steer: null, done: true })
  expect(parseDecision('{"action":"noop","reason":"","message":""}')).toEqual({ steer: null, done: false })
  expect(parseDecision('{"action":"steer","message":"x"}')).toEqual({ steer: 'x', done: false })
  expect('error' in parseDecision('{"findings":[{"action":"steer","message":"a"},{"action":"print","message":"b"}]}')).toBe(true)
  expect('error' in parseDecision('Sure! {"findings":[]}')).toBe(true)
})

test('the judging prompt carries the instructions, earlier feedback and the final reply', async () => {
  const head: Head = { name: 'q', description: 'd', autostart: false, instructions: 'LOOK FOR BUGS', tools: [], source: 'user' }
  const p = judgePrompt(head, { lastByThisHead: { head: 'q', message: 'old' }, pending: [] }, 'the final words', 'the PR is merged')
  expect(p).toContain('HEAD INSTRUCTIONS: LOOK FOR BUGS')
  expect(p).toContain('<final_reply>\nthe final words\n</final_reply>')
  expect(p).toContain('"message":"old"')
  expect(p).toContain('This head ends when: the PR is merged.')
  expect(judgePrompt(head, { lastByThisHead: null, pending: [] })).not.toContain('final_reply')
})

test('the hydra tool: a head without a file needs an end; file heads keep their tools', async () => {
  const heads = new Map<string, Head>([['q', { name: 'q', description: 'd', autostart: false, instructions: 'i', tools: [], source: 'user' }]])
  expect(parseToolInput({ operation: 'add', head: 'q' }, heads)).toEqual({ op: 'add', entry: { name: 'q', lifetime: 'ongoing' } })
  expect('error' in parseToolInput({ operation: 'add', head: 'new', instructions: 'x' }, heads)).toBe(true)
  expect('error' in parseToolInput({ operation: 'add', head: 'q', tools: ['Read'] }, heads)).toBe(true)
  const once = parseToolInput({ operation: 'add', head: 'new', instructions: 'x', lifetime: 'once', tools: [] }, heads)
  expect('op' in once && once.op === 'add' && once.entry.inline?.tools).toEqual([])
  expect('error' in parseToolInput({ operation: 'add', head: 'q', lifetime: 'once', ends_when: 'x' }, heads)).toBe(true)
  expect(parseToolInput({ operation: 'remove', head: 'q' }, heads)).toEqual({ op: 'remove', name: 'q' })
})
