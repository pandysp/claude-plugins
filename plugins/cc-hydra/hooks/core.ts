// cc-hydra core: Written by Claude Code session 55072545, 2026-11-28
// Pure parts with no `$`: head files, the check prompts, answer parsing and
// the hydra tool's input. Prompt wording is ported from pi-hydra's Anthropic
// handoffs (utils.ts), where it was measured.

export type Head = {
  name: string
  description: string
  autostart: boolean
  instructions: string
  // null: the main assistant's own tools; []: judges, never acts.
  tools: string[] | null
  source: 'user' | 'project' | 'inline'
  path?: string
}

// One active head: from a file (ongoing, once, or until a condition), or
// written by the main assistant for a moment (inline: once or until).
export type Entry = { name: string; lifetime: 'ongoing' | 'once'; endsWhen?: string; inline?: Head }

export type HeadFileResult = { head: Head } | { error: string; path: string }

const KEYS = new Set(['name', 'description', 'tools', 'autostart'])
const NAME = /^[a-zA-Z0-9_.-]{1,64}$/

export function parseTools(raw: string | undefined): string[] | null | { error: string } {
  if (raw === undefined) return null
  const text = raw.trim()
  if (text === '[]') return []
  const list = text.replace(/^\[|\]$/g, '').split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
  if (!list.length) return { error: 'tools is empty: write tools: [] for a head that only judges' }
  const bad = list.filter(t => !/^[A-Za-z0-9_.-]+$/.test(t))
  if (bad.length) return { error: `tools has names that are not tool names: ${bad.join(', ')}` }
  return list
}

// One head file: frontmatter (name, description, tools, autostart) and a body.
// Anything this version can't honor makes the file invalid, with the reason.
export function parseHeadFile(text: string, path: string, source: 'user' | 'project'): HeadFileResult {
  const fail = (why: string): HeadFileResult => ({ error: why, path })
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) return fail('no frontmatter (--- name, description ---)')
  const fields = new Map<string, string>()
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)
    if (!kv) return fail(`unreadable frontmatter line: ${line}`)
    const [, key = '', val = ''] = kv
    if (!KEYS.has(key)) return fail(`unknown key "${key}" (known: name, description, tools, autostart)`)
    fields.set(key, val.trim().replace(/^["']|["']$/g, ''))
  }
  const name = fields.get('name') ?? ''
  if (!NAME.test(name)) return fail('name is missing or not a plain word (letters, digits, . _ -)')
  if (name === 'none') return fail('"none" is reserved: /hydra-heads none clears the heads')
  const description = fields.get('description') ?? ''
  if (!description) return fail('description is missing')
  const tools = parseTools(fields.get('tools'))
  if (tools !== null && !Array.isArray(tools)) return fail(tools.error)
  const auto = fields.get('autostart')
  if (auto !== undefined && auto !== 'true' && auto !== 'false') return fail('autostart must be true or false')
  const instructions = (m[2] ?? '').trim()
  if (!instructions) return fail('the file has no instructions under the frontmatter')
  return { head: { name, description, autostart: auto === 'true', instructions, tools, source, path } }
}

// Project heads shadow user heads of the same name; within one folder the
// first file (by name) wins and the duplicate is reported.
export function mergeHeads(user: HeadFileResult[], project: HeadFileResult[]): { heads: Map<string, Head>; problems: string[] } {
  const heads = new Map<string, Head>()
  const problems: string[] = []
  for (const group of [user, project]) {
    const seen = new Set<string>()
    for (const r of group) {
      if ('error' in r) { problems.push(`${r.path}: ${r.error}`); continue }
      if (seen.has(r.head.name)) { problems.push(`${r.head.path}: a second head named "${r.head.name}" in the same folder; the first is used`); continue }
      seen.add(r.head.name)
      heads.set(r.head.name, r.head)
    }
  }
  return { heads, problems }
}

// Code Mode's wrappers and ToolSearch carry no work of their own: the calls a
// script makes are checked one by one. find and ls are pi's names for Glob.
const ALWAYS = new Set(['repl', 'poll', 'toolsearch'])
const ALIASES: Record<string, string> = { find: 'glob', ls: 'glob', hydra: 'mcp__cc-hydra__hydra' }
export function toolAllowed(tools: string[] | null, tool: string): boolean {
  if (tools === null) return true
  const t = tool.toLowerCase()
  if (ALWAYS.has(t)) return true
  return tools.some(n => (ALIASES[n.toLowerCase()] ?? n.toLowerCase()) === t)
}

export type Delivered = { head: string; message: string }
export type DeliveryContext = { lastByThisHead: Delivered | null; pending: Delivered[] }

export const MESSAGE_PREFIX = (head: string) => `[cc-hydra ${head}]`

const OBSERVER_GUIDANCE =
  "You are reviewing the main assistant's work. You are not the main assistant; it keeps working on its own. Do not continue its task or answer for it. This head's instructions define what to check and how much to report. Follow them. The main assistant may have moved on since this copy of the conversation was taken. Do not repeat its plan or doubts, or suggest work it already plans to do unless the plan itself is the problem. Support each finding with a short quote or exact reference. If evidence is missing, say what is missing; that alone does not prove a problem."

// What steer does in Claude Code: a row before the next model request while a
// turn runs, or a turn of its own when the main assistant is idle.
const DELIVERY_GUIDANCE =
  'Use "steer" when the main assistant needs the feedback, even if it can wait. The message reaches it before its next model request without stopping its work; when it is idle, the message starts a new turn.'

const FOLLOW_UP_GUIDANCE =
  "Compare feedback about the same issue. Do not repeat feedback still waiting for delivery or a problem that is already fixed. A problem that remains does not prove the feedback was ignored. Follow up only with evidence that the problem still applies after checking the visible response, or with new evidence that changes the finding. Follow this head's rules on repeating feedback too."

const REPORTING_GUIDANCE =
  "Report only what the main assistant needs to know or act on, such as a project file you created or changed. Routine work you repeat on every check, such as keeping notes, logs or scores, is not news; don't report it."

const FINDINGS_SHAPE = '{"findings":[{"action":"steer","reason":"≤120 chars","message":"≤240 chars"}]}'
const SINGLE_SHAPE = '{"action":"noop|steer","reason":"≤120 chars","message":"≤240 chars, empty if noop"}'

function endNote(endsWhen: string | undefined): string {
  return endsWhen === undefined ? '' : ` This head ends when: ${endsWhen}. If that is true now, add "done": true to the JSON object; otherwise leave done out.`
}

function earlierFeedback(context: DeliveryContext): string {
  const visible = {
    lastByThisHead: context.lastByThisHead && { recipient: 'agent', message: context.lastByThisHead.message },
    pending: context.pending.map(p => ({ head: p.head, recipient: 'agent', message: p.message })),
  }
  return `Earlier feedback: ${JSON.stringify(visible)}. lastByThisHead is this head's last delivered message; recipient says who received it. Messages in pending have not reached the main assistant yet. ${FOLLOW_UP_GUIDANCE}`
}

// A judging check's final reply is in no request the main thread sent, so it
// rides in the check's own tail; the cached prefix stays the main thread's.
function finalReply(answer: string | undefined): string {
  if (answer === undefined) return ''
  const cut = answer.length > 20000 ? answer.slice(0, 20000) + '\n[… cut at 20000 characters]' : answer
  return `The main assistant has just ended its turn. Its final reply, which the conversation above does not show yet:
<final_reply>
${cut}
</final_reply>

`
}

// A head without tools: one tool-less fork of the main thread's last request.
export function judgePrompt(head: Head, context: DeliveryContext, answer?: string, endsWhen?: string): string {
  return `<system-reminder>${finalReply(answer)}${OBSERVER_GUIDANCE}

HEAD INSTRUCTIONS: ${head.instructions}

${earlierFeedback(context)}

Reply with one JSON object, nothing else:
${FINDINGS_SHAPE}

Return one entry for each finding you choose to report under this head's instructions, or an empty findings array if there are none.${endNote(endsWhen)} ${DELIVERY_GUIDANCE} You cannot use tools, even if their definitions are visible. You get one model call, with no retry or further turn. Do not start message with ${MESSAGE_PREFIX(head.name)}.</system-reminder>`
}

// A head with tools: a forked subagent, which holds the conversation itself.
export function actPrompt(head: Head, context: DeliveryContext, endsWhen?: string): string {
  const allowance = head.tools === null ? 'the available tools' : `only these tools: ${head.tools.join(', ')}`
  return `<system-reminder>${OBSERVER_GUIDANCE} You may use ${allowance} to check facts or do the work this head's instructions ask for; any other tool call is refused. The main assistant does not see your tool calls or their results. ${REPORTING_GUIDANCE} ${earlierFeedback(context)}

HEAD INSTRUCTIONS: ${head.instructions}

When finished, reply with one JSON object, nothing else:
${SINGLE_SHAPE}

Use noop when there is nothing to report.${endNote(endsWhen)} ${DELIVERY_GUIDANCE} Do not start message with ${MESSAGE_PREFIX(head.name)}.</system-reminder>`
}

export type Decision = { steer: string | null; done: boolean } | { error: string }

// A head's answer: one JSON object (a json fence around it is accepted), in
// the findings shape (judging) or the single shape (acting). One bad finding
// rejects the whole answer.
export function parseDecision(text: string): Decision {
  const fenced = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  let value: unknown
  try { value = JSON.parse((fenced?.[1] ?? text).trim()) } catch { return { error: 'the answer must be one JSON object' } }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { error: 'the answer must be one JSON object' }
  const v = value as { findings?: unknown; action?: unknown; message?: unknown; done?: unknown }
  if (v.done !== undefined && typeof v.done !== 'boolean') return { error: 'done must be true or false' }
  const done = v.done === true
  if (!('findings' in v)) {
    if (v.action === 'noop') return { steer: null, done }
    if (v.action !== 'steer') return { error: `action ${JSON.stringify(v.action)} is neither "steer" nor "noop"` }
    const message = typeof v.message === 'string' ? v.message.trim().slice(0, 500) : ''
    return message ? { steer: message, done } : { error: 'a steer needs a message' }
  }
  if (!Array.isArray(v.findings)) return { error: 'findings must be an array' }
  const messages: string[] = []
  for (const [i, f] of v.findings.entries()) {
    const c = f as { action?: unknown; message?: unknown } | null
    if (c === null || typeof c !== 'object') return { error: `finding ${i + 1} is not an object` }
    if (c.action !== 'steer') return { error: `finding ${i + 1} has action ${JSON.stringify(c.action)}, not "steer"` }
    const message = typeof c.message === 'string' ? c.message.trim().slice(0, 500) : ''
    if (!message) return { error: `finding ${i + 1} has no message` }
    messages.push(message)
  }
  return { steer: messages.length ? messages.join(' | ') : null, done }
}

export type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

export const ZERO: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

// Share of the check's input the prompt cache served.
export function cacheShare(u: Usage): number {
  const all = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
  return all === 0 ? 0 : u.cache_read_input_tokens / all
}

export function sumUsage(list: readonly Usage[]): Usage {
  const z = { ...ZERO }
  for (const u of list) {
    z.input_tokens += u.input_tokens ?? 0; z.output_tokens += u.output_tokens ?? 0
    z.cache_read_input_tokens += u.cache_read_input_tokens ?? 0; z.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0
  }
  return z
}

// "quality, security" or "none" into names; unknown names are an error.
export function parseHeadSet(args: string, known: ReadonlySet<string>): { names: string[] } | { error: string } {
  const raw = args.split(/[\s,]+/).filter(Boolean)
  if (raw.length === 1 && raw[0] === 'none') return { names: [] }
  const unknown = raw.filter(n => !known.has(n))
  if (unknown.length) return { error: `no head named ${unknown.map(n => `"${n}"`).join(', ')}; nothing changed` }
  return { names: [...new Set(raw)] }
}

export const TOOL_DESCRIPTION = `Manage cc-hydra heads: reviewers that read this conversation from the prompt cache while you work and send you feedback before your next model request, as messages that start with [cc-hydra <head>]. They are not the user.
operation "list": the heads and which are active.
operation "add": head is a head file's name, or a new name with instructions for a head without a file. lifetime "ongoing" (the default) checks after every step until removed; "once" checks once, at your next step or turn end, and you hear back either way. ends_when is a condition after which the head turns itself off. tools: [] for a head that only judges, a list of tool names, or leave it out for your own tools; only for a head without a file. A head without a file needs lifetime "once" or ends_when.
operation "remove": head is the name to turn off.`

export const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    operation: { type: 'string', enum: ['list', 'add', 'remove'] },
    head: { type: 'string', description: 'the head name' },
    lifetime: { type: 'string', enum: ['ongoing', 'once'] },
    ends_when: { type: 'string', description: 'a condition after which the head turns itself off' },
    instructions: { type: 'string', description: 'for a head without a file: what to check and how much to report' },
    tools: { type: 'array', items: { type: 'string' }, description: 'for a head without a file: [] judges only; names narrow; leave out for your tools' },
  },
  required: ['operation'],
}

export type ToolOp = { op: 'list' } | { op: 'remove'; name: string } | { op: 'add'; entry: Entry }

// The hydra tool's input into one operation, or why not; nothing is changed
// for an input it can't honor.
export function parseToolInput(input: Record<string, unknown>, heads: ReadonlyMap<string, Head>): ToolOp | { error: string } {
  const op = input.operation
  if (op === 'list') return { op: 'list' }
  const name = typeof input.head === 'string' ? input.head.trim() : ''
  if (op !== 'add' && op !== 'remove') return { error: 'operation must be list, add or remove' }
  if (!NAME.test(name) || name === 'none') return { error: 'head must be a plain name (letters, digits, . _ -), not "none"' }
  if (op === 'remove') return { op: 'remove', name }
  const lifetime = input.lifetime ?? 'ongoing'
  if (lifetime !== 'ongoing' && lifetime !== 'once') return { error: 'lifetime must be "ongoing" or "once"' }
  const endsWhen = typeof input.ends_when === 'string' && input.ends_when.trim() ? input.ends_when.trim() : undefined
  if (input.ends_when !== undefined && endsWhen === undefined) return { error: 'ends_when must be a non-empty condition' }
  if (lifetime === 'once' && endsWhen) return { error: 'a once head ends after its check; leave ends_when out' }
  const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : ''
  if (!instructions) {
    if (input.tools !== undefined) return { error: 'tools are set in the head file; leave tools out for a head with a file' }
    if (!heads.has(name)) return { error: `no head file named "${name}"; give instructions for a head without a file` }
    return { op: 'add', entry: { name, lifetime, ...(endsWhen && { endsWhen }) } }
  }
  if (heads.has(name)) return { error: `a head file named "${name}" exists; leave instructions out to use it, or pick another name` }
  if (lifetime === 'ongoing' && !endsWhen) return { error: 'a head without a file needs lifetime "once" or ends_when' }
  let tools: string[] | null = null
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.some(t => typeof t !== 'string')) return { error: 'tools must be a list of tool names' }
    const parsed = parseTools(input.tools.length ? input.tools.join(', ') : '[]')
    if (parsed !== null && !Array.isArray(parsed)) return { error: parsed.error }
    tools = parsed
  }
  const inline: Head = { name, description: 'added by the main assistant', autostart: false, instructions, tools, source: 'inline' }
  return { op: 'add', entry: { name, lifetime, ...(endsWhen && { endsWhen }), inline } }
}
