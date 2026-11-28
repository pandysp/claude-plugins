// cc-hydra: Written by Claude Code session 55072545, 2026-11-28; review fixes 2026-11-28
// Extra heads for Claude Code, after pi-hydra. Each active head checks the
// main assistant's work from the main thread's own prompt cache:
// - a head without tools forks the main thread's last request
//   ($.model.fork): the same request with one user message after it;
// - a head with tools is a forked subagent ($.agent.spawn, type fork),
//   which starts from the same conversation, system prompt and tools.
// Findings come back as steers: a row the next request of a running turn
// carries, or a turn of its own when the main assistant is idle.
//
// When a head checks (one queue per head; a newer check replaces a waiting
// one, so a busy head catches up instead of draining a backlog):
// - mid-run, as a step from the third on is about to go out. A fork then
//   sees the request before it, the newest one with a full answer; the first
//   step's is the one the last run-end check already saw.
// - at run end (turn.complete). The fork then holds the final reply too.
//
// A fork during a turn reads the cache up to the step before the newest and
// pays the newest step's input in full (measured: a 14.6k-token file read
// cost the next check 14.6k fresh tokens; at run end the fork read it all).
// So after a step that added more than BIG_STEP tokens, heads wait one step.
// A one-off head checks at the very next step or run end, whichever is first.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'
import type { HeadRow } from '../types'
import {
  actPrompt, cacheShare, judgePrompt, mergeHeads, MESSAGE_PREFIX, parseDecision, parseHeadFile, parseHeadSet,
  parseToolInput, sumUsage, TOOL_DESCRIPTION, TOOL_SCHEMA, toolAllowed, toolNamed,
} from './core'
import type { Delivered, Entry, Head, HeadFileResult, Usage } from './core'

// Turns in a row that heads may start while you are away; then steers wait
// for your next prompt, so two heads can't keep each other going.
const MAX_WAKES = 2
const SESSIONS_KEPT = 100
const CHECKS_KEPT = 200
const TOOL = 'mcp__cc-hydra__hydra'
const BIG_STEP = 4096
const PANE = 'cc-hydra-heads'
// The picker's rows. Change the tag when HeadRow changes: a reload keeps the old value.
const rows = atom({ plugin: 'cc-hydra', key: 'rows' } as const, [], { shape: 'rows-1' })
// A head with tools whose report never comes back fails after this long.
const REPORT_TIMEOUT_MS = 15 * 60 * 1000

type Snapshot = { kind: 'mid' | 'end'; turnId: string }
type Lane = { running: boolean; waiting: Snapshot | null }
type Outcome = 'steer' | 'noop' | 'failed' | 'skipped' | 'aborted'
// off: the head cannot check in this session and goes off, with a notice
// for the main assistant when there is one to give.
type Result = { outcome: Outcome; detail?: string; usage?: Usage; steer?: string; off?: { notice?: string } }
type Check = { head: string; kind: Snapshot['kind']; at: number; ms: number; outcome: Outcome; detail?: string; usage?: Usage; acting?: true }
type Saved = { active: Entry[]; checks: Check[]; at: number }
type Report = { status: string; text: string }

let heads = new Map<string, Head>()
let active: Entry[] = []
const armed = new Set<string>()
const lanes = new Map<string, Lane>()
let mainTurn: string | null = null
let wakes = 0
// A wake prompt is on its way and its turn has not started yet: later
// messages ride along with it instead of starting a turn each.
let waking = false
// The user cancelled the last turn: no head may start a new one until they prompt again.
let cancelled = false
// What the main thread's newest step added to the conversation, in tokens.
let lastStepAdded = 0
let bigStepSkips = 0
const lastByHead = new Map<string, Delivered>()
let pending: (Delivered & { via: 'append' | 'submit' })[] = []
let checks: Check[] = []
let sessionId = ''
const told = new Set<string>()
// The nearest project .claude/hydra folder, and the project heads you
// approved, per folder and name, with the tools they had when you did.
let projectDir: string | null = null
let approvals: Record<string, string> = {}
const agents = new Map<string, { head: Head; usage: Usage[]; done: (r: Report) => void }>()
// Head spawns that have not answered with their agent id yet: a subagent's
// first tool call or report can come before, and must wait to be recognised.
const spawning = new Set<Promise<unknown>>()
async function agentOf(id: string | undefined) {
  if (id === undefined) return undefined
  if (!agents.has(id) && spawning.size) await Promise.all(spawning)
  return agents.get(id)
}

const headOf = (entry: Entry): Head | undefined => entry.inline ?? heads.get(entry.name)
const entryOf = (name: string): Entry | undefined => active.find(e => e.name === name)
const label = (e: Entry) => e.name + (e.lifetime === 'once' ? ' (once)' : '')

async function readDir($: any, dir: string, source: 'user' | 'project'): Promise<HeadFileResult[]> {
  if (!(await $.fs.exists(dir))) return []
  const entries = (await $.fs.list(dir)) as { name: string; kind: string }[]
  const files = entries.filter(f => f.kind !== 'directory' && f.name.endsWith('.md')).map(f => f.name).sort()
  return Promise.all(files.map(async name => {
    const path = `${dir}/${name}`
    try { return parseHeadFile(await $.fs.read(path), path, source) } catch (err) { return { error: `unreadable: ${String(err)}`, path } }
  }))
}

// User heads in ~/.claude/hydra, project heads in the nearest .claude/hydra
// above the working directory (below home). Re-read at every turn start and
// every /hydra-heads and hydra tool call.
async function discover($: any): Promise<void> {
  const home = ((await $.env.get('HOME')) ?? '').replace(/\/$/, '')
  projectDir = null
  for (let dir = String(await $.session.cwd()).replace(/\/$/, ''); dir && dir !== home; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    if (await $.fs.exists(`${dir}/.claude/hydra`)) { projectDir = `${dir}/.claude/hydra`; break }
  }
  const [user, project] = await Promise.all([readDir($, `${home}/.claude/hydra`, 'user'), projectDir ? readDir($, projectDir, 'project') : []])
  const merged = mergeHeads(user, project)
  heads = merged.heads
  approvals = ((await $.store.get('approvals')) ?? {}) as Record<string, string>
  for (const p of merged.problems) tell($, `skipped head file ${p}`)
  const fromProject = [...heads.values()].filter(h => h.source === 'project')
  if (fromProject.length) tell($, `project heads from ${projectDir}: ${fromProject.map(h => h.name + (h.tools === null ? ' (all tools)' : h.tools.length ? ` (tools: ${h.tools.join(', ')})` : '')).join(', ')}`)
  for (const h of fromProject) if (user.some(u => 'head' in u && u.head.name === h.name)) tell($, `the project's ${h.name} head replaces yours`)
  for (const e of active.filter(e => e.inline && heads.has(e.name))) tell($, `a head file named ${e.name} appeared; the head without a file keeps the name until it ends`)
  await update($, rows, () => headRows())
  const gone = active.filter(e => !headOf(e))
  if (gone.length) {
    active = active.filter(e => headOf(e))
    $.ui.log(`turned off ${gone.map(e => e.name).join(', ')}: the head file is gone or invalid`)
    for (const e of gone) await notice($, e.name, 'turned off: its head file is gone or invalid.')
    await save($)
  }
  // A project head whose tools line changed since you approved it.
  const unapproved = active.filter(e => !e.inline && !approved(heads.get(e.name)!))
  if (unapproved.length) {
    active = active.filter(e => !unapproved.includes(e))
    for (const e of unapproved) $.ui.log(`turned off ${waitingText(heads.get(e.name)!)}`)
    await save($)
  }
}

// A repo's head runs only once you have turned it on yourself, and again
// after its tools line changes: autostart, a saved set, CC_HYDRA_HEADS (a
// project's settings can set it) and the hydra tool can't approve it.
const toolsKey = (h: Head) => h.tools === null ? '*' : JSON.stringify([...h.tools].sort())
const approvalKey = (h: Head) => `${projectDir}\u0000${h.name}`
const approved = (h: Head) => h.source !== 'project' || approvals[approvalKey(h)] === toolsKey(h)
const toolsLabel = (h: Head) => h.tools === null ? 'all of yours' : h.tools.length ? h.tools.join(', ') : 'none'
const waitingText = (h: Head) => `project head ${h.name} (tools: ${toolsLabel(h)}): it waits for your approval. Turn it on with /hydra-heads ${h.name} or in the picker`

async function approve($: any, names: string[]): Promise<void> {
  const fresh = names.map(n => heads.get(n)).filter((h): h is Head => !!h && h.source === 'project' && !approved(h))
  if (!fresh.length) return
  approvals = ((await $.store.get('approvals')) ?? {}) as Record<string, string>
  for (const h of fresh) approvals[approvalKey(h)] = toolsKey(h)
  await $.store.set('approvals', approvals)
}

// A problem is told once per session, not at every turn.
function tell($: any, line: string): void {
  if (told.has(line)) return
  told.add(line)
  $.ui.log(line)
}

async function load($: any): Promise<Saved | undefined> {
  const all = ((await $.store.get('sessions')) ?? {}) as Record<string, Saved>
  return all[sessionId]
}

async function save($: any): Promise<void> {
  const all = ((await $.store.get('sessions')) ?? {}) as Record<string, Saved>
  all[sessionId] = { active, checks: checks.slice(-CHECKS_KEPT), at: Date.now() }
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, SESSIONS_KEPT)
  await $.store.set('sessions', Object.fromEntries(kept))
  await update($, rows, () => headRows())
  status($)
}

function status($: any): void {
  if (!active.length) { $.ui.status(undefined); return }
  const used = checks.filter(c => c.usage).map(c => c.usage as Usage)
  const share = used.length ? ` · cache ${Math.round(cacheShare(sumUsage(used)) * 100)}%` : ''
  $.ui.status(`hydra · ${active.map(label).join(', ')}${share}`)
}

function schedule($: any, snap: Snapshot, names: string[]): void {
  for (const name of names) {
    const lane = lanes.get(name) ?? { running: false, waiting: null }
    lanes.set(name, lane)
    if (lane.running) lane.waiting = snap
    else void run($, name, snap).catch(err => $.ui.log(`${name}: check stopped: ${String(err)}`))
  }
}

// The heads a review point wakes: ongoing heads where the point counts for
// them (not a run's first two steps), one-off heads at the first point.
function due(isEarlyStep: boolean): string[] {
  const names = active.filter(e => armed.has(e.name) || (e.lifetime === 'ongoing' && !isEarlyStep)).map(e => e.name)
  for (const n of names) armed.delete(n)
  return names
}

async function run($: any, name: string, first: Snapshot): Promise<void> {
  const lane = lanes.get(name)!
  lane.running = true
  try {
    for (let snap: Snapshot | null = first; snap; snap = lane.waiting, lane.waiting = null) {
      const entry = entryOf(name)
      const head = entry && headOf(entry)
      if (!entry || !head) return
      await check($, entry, head, snap.kind)
    }
  } finally {
    lane.running = false
    lane.waiting = null
  }
}

async function check($: any, entry: Entry, head: Head, kind: Snapshot['kind']): Promise<void> {
  const context = { lastByThisHead: lastByHead.get(head.name) ?? null, pending: pending.map(p => ({ head: p.head, message: p.message })) }
  const t0 = Date.now()
  const acting = head.tools === null || head.tools.length > 0
  let r: Result
  try {
    r = acting ? await act($, head, context) : await judge($, head, context)
  } catch (err) {
    r = { outcome: 'failed', detail: `the check was refused: ${String(err)}` }
  }
  checks.push({ head: head.name, kind, at: t0, ms: Date.now() - t0, outcome: r.outcome, detail: r.detail ?? r.steer, usage: r.usage, ...(acting && { acting: true as const }) })
  if (r.outcome === 'failed') $.ui.log(`${head.name}: check failed: ${r.detail}`)
  if (r.steer) await deliver($, head.name, r.steer)
  if (r.off) {
    active = active.filter(e => e.name !== head.name)
    const said = r.off.notice ?? (entry.lifetime === 'once' ? `its one-off check failed (${r.detail}).` : undefined)
    if (said) await notice($, head.name, said)
  } else if (entry.lifetime === 'once') {
    active = active.filter(e => e !== entry)
    if (!r.steer) await notice($, head.name, {
      noop: 'its one-off check found nothing to report.',
      failed: `its one-off check failed (${r.detail}).`,
      aborted: 'its one-off check was interrupted before it finished.',
      skipped: `its one-off check did not run (${r.detail}).`,
      steer: '',
    }[r.outcome])
  }
  await save($)
}

async function judge($: any, head: Head, context: Parameters<typeof judgePrompt>[1]): Promise<Result> {
  const r = await $.model.fork({ prompt: judgePrompt(head, context) })
  if (!r.isAnswered) {
    if (r.reason === 'nothing-to-fork') return { outcome: 'skipped', detail: 'nothing to fork yet' }
    if (r.reason === 'aborted') return { outcome: 'aborted', detail: 'the turn was interrupted', usage: r.usage }
    if (r.reason === 'api-error') return { outcome: 'failed', detail: `API error ${r.status ?? 'without a response'} (${r.error})`, usage: r.usage }
    return { outcome: 'failed', detail: 'the head answered with no text', usage: r.usage }
  }
  return decide(r.text, r.usage)
}

// A head with tools runs as a forked subagent; its report comes back through
// agent.report, which takes it before the main assistant sees it.
async function act($: any, head: Head, context: Parameters<typeof actPrompt>[1]): Promise<Result> {
  if (head.tools) {
    const have = ((await $.tool.list()) as { name: string }[]).map(t => t.name)
    // In Code Mode the tools live inside REPL scripts, not in this list.
    const codeMode = have.some(n => n.toLowerCase() === 'repl')
    const missing = codeMode ? [] : head.tools.filter(t => !have.some(n => toolNamed(t, n)))
    if (missing.length) {
      return { outcome: 'failed', detail: `the main assistant has no ${missing.join(', ')}; the head is off`, off: { notice: `turned off: the main assistant has no ${missing.join(', ')} tool.` } }
    }
  }
  const usage: Usage[] = []
  let done!: (r: Report) => void
  const report = new Promise<Report>(resolve => { done = resolve })
  // The agent is known (agents) before the spawn counts as answered, so the
  // tool guard and the report hand-off never miss its first call.
  const starting = (async () => {
    const s = await $.agent.spawn({ subagentType: 'fork', description: `cc-hydra ${head.name}`, prompt: actPrompt(head, context) })
    if (s && typeof s === 'object' && 'agentId' in s && s.agentId) agents.set(s.agentId, { head, usage, done })
    return s
  })()
  spawning.add(starting)
  let spawned: Awaited<typeof starting>
  try { spawned = await starting } finally { spawning.delete(starting) }
  if (!spawned || typeof spawned !== 'object' || !('agentId' in spawned) || !spawned.agentId) {
    const why = String((spawned as { deny?: unknown })?.deny ?? 'no agent id')
    // Fork subagents are off in this session: every later check would fail
    // the same way, so the head goes off once, saying how to turn them on.
    if (/type 'fork' not found/i.test(why)) {
      return { outcome: 'failed', detail: `a head with tools runs as a fork subagent, and this session has none: set CLAUDE_CODE_FORK_SUBAGENT=1 and start a new session. ${head.name} is off`, off: {} }
    }
    return { outcome: 'failed', detail: `the head's subagent did not start: ${why}` }
  }
  // The agent stays in agents until its report arrives (agent.report removes
  // it): after a timeout it may still run, and its tools stay limited and its
  // late report stays the mod's.
  const stop = new AbortController()
  const timeout = $.clock.sleep(REPORT_TIMEOUT_MS, { signal: stop.signal }).then(() => ({ status: 'timeout', text: '' }), () => ({ status: 'cancelled', text: '' }))
  const r = await Promise.race([report, timeout])
  stop.abort()
  if (r.status === 'timeout') return { outcome: 'failed', detail: `no report from the head's subagent after ${REPORT_TIMEOUT_MS / 60000} minutes; it may still run, limited to its tools, and a late report is dropped`, usage: sumUsage(usage) }
  const used = sumUsage(usage)
  if (r.status === 'stopped') return { outcome: 'aborted', detail: 'the head was stopped', usage: used }
  if (r.status !== 'completed') return { outcome: 'failed', detail: `the head's run ${r.status}: ${r.text.slice(0, 160)}`, usage: used }
  return decide(r.text, used)
}

function decide(text: string, usage: Usage): Result {
  const d = parseDecision(text)
  if ('error' in d) return { outcome: 'failed', detail: `${d.error}: ${JSON.stringify(text.slice(0, 160))}`, usage }
  return d.steer === null ? { outcome: 'noop', usage } : { outcome: 'steer', steer: d.steer, usage }
}

// Hydra speaks for a head only when the head cannot: an end it did not say.
async function notice($: any, head: string, what: string): Promise<void> {
  await deliver($, head, `automatic notice: ${what}`)
}

// While a turn runs, the steer is a row its next request carries. When the
// main assistant is idle, it is a prompt of the plugin's: a turn of its own.
async function deliver($: any, head: string, message: string): Promise<void> {
  const text = `${MESSAGE_PREFIX(head)} ${message}`
  $.ui.log(`⟡ ${head} → ${message}`)
  if (mainTurn === null && !waking && wakes < MAX_WAKES && !cancelled) {
    wakes++
    waking = true
    const item = { head, message, via: 'submit' as const }
    pending.push(item)
    const r = await $.prompt.submit({ text })
    if (!(r && typeof r === 'object' && 'drop' in r && r.drop !== undefined)) return
    waking = false
    pending = pending.filter(p => p !== item)
    $.ui.log(`${head}: the wake prompt was refused (${String(r.drop)}); this message waits for your next prompt`)
  } else if (mainTurn === null && !waking) $.ui.log(cancelled ? 'you cancelled the last turn; this message waits for your next prompt' : `heads started ${MAX_WAKES} turns in a row; this message waits for your next prompt`)
  const r = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  if (r && typeof r === 'object' && 'deny' in r) {
    $.ui.log(`${head}: message refused: ${String((r as { deny: unknown }).deny)}`)
    return
  }
  pending.push({ head, message, via: 'append' })
}

function delivered(via: 'append' | 'submit'): void {
  for (const p of pending.filter(p => p.via === via)) lastByHead.set(p.head, { head: p.head, message: p.message })
  pending = pending.filter(p => p.via !== via)
}

function headRows(): HeadRow[] {
  const names = [...new Set([...heads.keys(), ...active.map(e => e.name)])].sort()
  return names.map(n => {
    const e = entryOf(n)
    const h = (e && headOf(e)) ?? heads.get(n)!
    return {
      name: n,
      description: h.description,
      where: h.source === 'project' ? (approved(h) ? 'project' : 'project · needs your approval') : h.source === 'inline' ? 'no file' : '',
      tools: h.tools === null ? "the main assistant's tools" : h.tools.length ? h.tools.join(', ') : '',
      life: e?.lifetime === 'once' ? 'once' : '',
      isOn: !!e,
    }
  })
}

// The picker's press: a head with a file goes on or off; a head without a
// file only goes off (it has no file to come back from).
async function toggle($: any, name: string): Promise<void> {
  if (entryOf(name)) { active = active.filter(e => e.name !== name); armed.delete(name) }
  else if (heads.has(name)) { await approve($, [name]); active = [...active, { name, lifetime: 'ongoing' }] }
  await save($)
}

function headsText(): string {
  const names = [...new Set([...heads.keys(), ...active.map(e => e.name)])].sort()
  if (!names.length) return 'No heads found. Put head files in ~/.claude/hydra/ (yours) or .claude/hydra/ (the project\'s): see the cc-hydra README.'
  const width = Math.max(...names.map(n => n.length))
  const rows = names.map(n => {
    const e = entryOf(n)
    const h = (e && headOf(e)) ?? heads.get(n)!
    const tools = h.tools === null ? ' · tools: the main assistant\'s' : h.tools.length ? ` · tools: ${h.tools.join(', ')}` : ''
    const life = e?.lifetime === 'once' ? ' · once' : ''
    const where = h.source === 'project' ? (approved(h) ? ' (project)' : ' (project, needs your approval)') : h.source === 'inline' ? ' (no file)' : ''
    return `${e ? '●' : '○'} ${n.padEnd(width)}  ${h.description}${where}${tools}${life}`
  })
  return rows.join('\n')
}

function statsText(): string {
  if (!checks.length) return `No checks yet. Active heads: ${active.map(label).join(', ') || 'none'}.`
  const count = (o: Outcome, list = checks) => list.filter(c => c.outcome === o).length
  const used = (list: Check[]) => sumUsage(list.filter(c => c.usage).map(c => c.usage as Usage))
  const pct = (u: Usage) => `${(cacheShare(u) * 100).toFixed(1)}%`
  const fmt = (n: number) => n.toLocaleString('en-US')
  const u = used(checks)
  const lines = [
    `Active heads: ${active.map(label).join(', ') || 'none'}`,
    `Checks: ${checks.length} (${checks.filter(c => c.kind === 'mid').length} mid-run, ${checks.filter(c => c.kind === 'end').length} at run end) · ${count('steer')} steered · ${count('noop')} found nothing · ${count('failed')} failed · ${count('aborted')} interrupted · ${count('skipped')} skipped`,
    `Cache: ${pct(u)} of check input read from cache (${fmt(u.cache_read_input_tokens)} read · ${fmt(u.input_tokens)} fresh · ${fmt(u.cache_creation_input_tokens)} written) · ${fmt(u.output_tokens)} output tokens`,
    ...(bigStepSkips ? [`Mid-run checks put off one step because the step before added over ${fmt(BIG_STEP)} tokens: ${bigStepSkips}`] : []),
    '',
  ]
  const names = [...new Set(checks.map(c => c.head))].sort()
  const width = Math.max(...names.map(n => n.length))
  for (const n of names) {
    const mine = checks.filter(c => c.head === n)
    const ms = mine.map(c => c.ms).sort((a, b) => a - b)
    lines.push(`  ${n.padEnd(width)}  ${mine.length} checks · ${count('steer', mine)} steered · ${count('failed', mine)} failed · cache ${pct(used(mine))} · median ${((ms[Math.floor(ms.length / 2)] ?? 0) / 1000).toFixed(1)}s`)
  }
  lines.push('', 'Recent:')
  for (const c of checks.slice(-6)) {
    const t = new Date(c.at).toTimeString().slice(0, 8)
    lines.push(`  ${t} ${c.head} (${c.kind === 'end' ? 'run end' : 'mid-run'}) ${c.outcome}${c.detail ? ': ' + c.detail.slice(0, 120) : ''}${c.usage ? ` · cache ${pct(c.usage)}` : ''}`)
  }
  lines.push('', 'Token counts are what the API reported for each check.')
  return lines.join('\n')
}

async function toolRun($: any, input: Record<string, unknown>, by: string): Promise<{ result: string } | { deny: string }> {
  await discover($)
  const op = parseToolInput(input, heads)
  if ('error' in op) return { deny: `cc-hydra: ${op.error}. Nothing changed.` }
  if (op.op === 'list') return { result: headsText() }
  if (op.op === 'remove') {
    if (!entryOf(op.name)) return { deny: `cc-hydra: ${op.name} is not active. Nothing changed.` }
    active = active.filter(e => e.name !== op.name)
    armed.delete(op.name)
    await save($)
    $.ui.log(`${by} turned off ${op.name}`)
    return { result: `${op.name} is off.\n\n${headsText()}` }
  }
  const file = op.entry.inline ? undefined : heads.get(op.entry.name)
  if (file && !approved(file)) return { deny: `cc-hydra: ${waitingText(file)}. Only the user can approve it. Nothing changed.` }
  const lane = lanes.get(op.entry.name)
  const current = entryOf(op.entry.name)
  if (op.entry.lifetime === 'once' && current && current.lifetime === 'ongoing') return { deny: `cc-hydra: ${op.entry.name} is already on and checks after your steps; a one-off check would turn it off. Remove it first, or pick another name. Nothing changed.` }
  if (lane?.running || lane?.waiting) return { deny: `cc-hydra: a check of ${op.entry.name} is still running; add it again once that has finished. Nothing changed.` }
  active = [...active.filter(e => e.name !== op.entry.name), op.entry]
  if (op.entry.lifetime === 'once') armed.add(op.entry.name)
  await save($)
  $.ui.log(`${by} turned on ${label(op.entry)}`)
  const when = op.entry.lifetime === 'once'
    ? 'It checks once, at your next step or turn end, and you hear back either way.'
    : 'It checks after your steps and at turn end until it is removed.'
  return { result: `${op.entry.name} is on. ${when}\n\n${headsText()}` }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const out = await next(e)
    sessionId = await $.session.id()
    await $.command.register({ name: 'hydra-heads', description: 'List the cc-hydra heads, or set them: /hydra-heads quality,security · /hydra-heads none', argumentHint: '[heads|none]' })
    await $.command.register({ name: 'hydra-stats', description: 'cc-hydra checks, steers and how much of their input the prompt cache served' })
    // Registered once, with a fixed description: the tool list is part of
    // the prompt prefix every check reuses.
    await $.tool.register({ name: 'hydra', description: TOOL_DESCRIPTION, inputSchema: TOOL_SCHEMA })
    await discover($)
    const saved = await load($)
    const fromEnv = (await $.env.get('CC_HYDRA_HEADS'))?.trim()
    let wanted: Entry[]
    if (fromEnv) wanted = fromEnv === 'none' ? [] : fromEnv.split(/[\s,]+/).filter(Boolean).map(name => ({ name, lifetime: 'ongoing' as const }))
    else if (saved) wanted = saved.active.filter(e => e.lifetime === 'ongoing')
    else wanted = [...heads.values()].filter(h => h.autostart).map(h => ({ name: h.name, lifetime: 'ongoing' as const }))
    const missing = wanted.filter(e => !headOf(e))
    if (missing.length) $.ui.log(`no head named ${missing.map(e => e.name).join(', ')}; left out`)
    const waiting = wanted.filter(e => headOf(e) && !approved(headOf(e)!))
    for (const e of waiting) $.ui.log(waitingText(headOf(e)!))
    active = wanted.filter(e => headOf(e) && !waiting.includes(e))
    checks = saved?.checks ?? []
    await save($)
    return out
  })

  on('prompt.submit', async ($, e, next) => {
    const o = e.origin as { kind: string; name?: string }
    if (!(o.kind === 'plugin' && o.name === 'cc-hydra')) { wakes = 0; cancelled = false }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      mainTurn = e.turnId
      waking = false
      delivered('submit')
      await discover($)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      delivered('append')
      const big = e.index >= 2 && lastStepAdded > BIG_STEP
      if (big && active.some(x => x.lifetime === 'ongoing')) bigStepSkips++
      const names = due(e.index < 2 || big)
      if (names.length) schedule($, { kind: 'mid', turnId: e.turnId }, names)
      const out = yield* next(e)
      lastStepAdded = out.usage ? out.usage.input_tokens + out.usage.cache_creation_input_tokens : 0
      return out
    }
    const out = yield* next(e)
    // Looked up after the step: a subagent's first step can start before
    // its spawn has answered with the agent id.
    const agent = agents.get(e.agentId)
    if (agent && out.usage) agent.usage.push(out.usage)
    return out
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId === undefined) {
      mainTurn = null
      cancelled = e.reason === 'aborted'
      if (cancelled) for (const lane of lanes.values()) lane.waiting = null
      else {
        // A message that landed during the last request has no request left
        // to ride with: wake the main assistant to read it.
        const parked = [...new Set(pending.filter(p => p.via === 'append').map(p => p.head))]
        if (parked.length && !waking && wakes < MAX_WAKES) {
          wakes++
          waking = true
          void $.prompt.submit({ text: `${MESSAGE_PREFIX(parked.join(', '))} automatic notice: the head message above arrived as your turn ended.` })
            .then((r: unknown) => {
              if (!(r && typeof r === 'object' && 'drop' in r && (r as { drop?: unknown }).drop !== undefined)) return
              waking = false
              $.ui.log(`the wake prompt was refused (${String((r as { drop: unknown }).drop)}); head messages wait for your next prompt`)
            }, (err: unknown) => { waking = false; $.ui.log(`the wake prompt failed: ${String(err)}`) })
        }
        if (e.reason === 'answer') {
          const names = due(false)
          if (names.length) schedule($, { kind: 'end', turnId: e.turnId }, names)
        }
      }
    }
    return out
  })

  // A head's subagent may use only the tools its head lists.
  on('tool.call', async ($, e, next) => {
    const agent = await agentOf(e.agentId)
    if (agent && !toolAllowed(agent.head.tools, e.tool)) {
      return { deny: `cc-hydra: the ${agent.head.name} head may use only ${agent.head.tools?.join(', ')}` }
    }
    return next(e)
  }).catch(($, e, next) => next.called || e.agentId === undefined || !agents.has(e.agentId) ? next(e) : { deny: 'cc-hydra: the head tool check failed' })

  on('agent.report', async ($, e, next) => {
    const agent = await agentOf(e.agentId)
    if (!agent) return next(e)
    agent.done({ status: e.status, text: e.text })
    agents.delete(e.agentId)
    return { consumed: `cc-hydra delivers the ${agent.head.name} head's findings itself` }
  }).catch(($, e, next) => next.called || !agents.has(e.agentId) ? next(e) : { consumed: 'cc-hydra: a head report could not be handled' })

  on('tool.run', { tool: new RegExp(`^${TOOL}$`) }, async ($, e) => {
    const head = e.agentId === undefined ? undefined : (await agentOf(e.agentId))?.head.name
    return toolRun($, e as unknown as Record<string, unknown>, head ? `the ${head} head` : 'the main assistant')
  })
    .catch(() => ({ deny: 'cc-hydra: the hydra tool failed; see the debug log' }))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, rows)
    return (
      <Box flexDirection="column">
        {list.length === 0 && <Text dimColor>No heads found. Put head files in ~/.claude/hydra/ or .claude/hydra/.</Text>}
        {list.map((r, i) => (
          <Button key={`head-${r.name}`} {...(i < 9 && { hotkey: String(i + 1) })} onPress={() => { void toggle($, r.name) }}>
            {i < 9 ? `${i + 1} ` : '  '}{r.isOn ? '● ' : '○ '}{r.name} <Text dimColor>{[r.description, r.where, r.tools && `tools: ${r.tools}`, r.life].filter(Boolean).join(' · ')}</Text>
          </Button>
        ))}
        <Text dimColor>Press a head, or its number, to turn it on or off.</Text>
      </Box>
    )
  })

  on('command.run', { command: 'hydra-heads' }, async ($, e) => {
    await discover($)
    const args = e.args.trim()
    if (!args) {
      const { isPlaced } = await $.ui.open({ id: PANE, title: 'cc-hydra heads', focus: true })
      return { text: headsText() + (isPlaced ? '\n\nPick heads in the cc-hydra pane, or set them with /hydra-heads quality,security · /hydra-heads none' : '\n\nSet them with /hydra-heads quality,security · clear with /hydra-heads none') }
    }
    const set = parseHeadSet(args, new Set(heads.keys()))
    if ('error' in set) return { text: `cc-hydra: ${set.error}\n\n${headsText()}` }
    await approve($, set.names)
    active = set.names.map(name => ({ name, lifetime: 'ongoing' as const }))
    armed.clear()
    await save($)
    return { text: headsText() }
  })

  on('command.run', { command: 'hydra-stats' }, async () => ({ text: statsText() }))
}
