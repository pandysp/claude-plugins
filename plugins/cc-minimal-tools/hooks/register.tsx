// cc-minimal-tools 0.4.5: written by Claude Code session 7324203b, 2026-11-28
// Every main-loop turn is one line: "▸ 12 tool calls so far · ran 9 commands, …"
// while it runs, with only the call that is running drawn under it, and
// "▸ 23 tool calls · edited 3 files, …" once it ends. The line sits on the
// row of the turn's newest call, so it follows the work down the transcript;
// every other tool row of the turn is hidden.
// Clicking the line opens the turn as Claude Code draws it; ctrl+o shows all.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'
import type { Call, TurnEnd, TurnLog } from '../types'

const current = atom({ plugin: 'cc-minimal-tools', key: 'current' } as const, null)
const callTurn = { plugin: 'cc-minimal-tools', key: 'callTurn' } as const
const turnEnd = { plugin: 'cc-minimal-tools', key: 'turnEnd' } as const
const isOpen = { plugin: 'cc-minimal-tools', key: 'isOpen' } as const

// Code Mode wrappers: not counted (the calls they make are, one by one), but
// fullscreen puts them in its groups, so they are recorded all the same. They
// raise no tool.call; turn.step sees them as the model streams them.
const WRAPPERS = new Set(['REPL', 'Poll'])

// Rows that are the result itself (a chart, a question and its answer) stay
// drawn in a folded turn; they still count on the turn line.
const isKept = (tool: string) =>
  tool.startsWith('mcp__easel__') || tool === 'AskUserQuestion' || tool === 'ExitPlanMode'

// A command on one line, cut at the end.
const oneLine = (s: string, room: number) => {
  const flat = s.replace(/\s*\n\s*/g, ' ')
  return flat.length <= room ? flat : flat.slice(0, Math.max(room - 1, 8)) + '…'
}

const pathOf = (input: unknown): string | undefined => {
  const i = input as { file_path?: unknown; notebook_path?: unknown }
  const p = i.file_path ?? i.notebook_path
  return typeof p === 'string' ? p : undefined
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export const summarize = (calls: readonly Call[], running: boolean): string => {
  const files = (tools: string[]) =>
    new Set(calls.filter(c => tools.includes(c.tool)).map(c => c.path ?? c.id)).size
  const n = (tools: string[]) => calls.filter(c => tools.includes(c.tool)).length
  const known = ['Edit', 'MultiEdit', 'NotebookEdit', 'Write', 'Bash', 'Read', 'Grep', 'Glob', 'Agent', 'Task', 'WebFetch', 'WebSearch']
  const parts: string[] = []
  const edited = files(['Edit', 'MultiEdit', 'NotebookEdit'])
  const written = files(['Write'])
  if (edited) parts.push('edited ' + count(edited, 'file', 'files'))
  if (written) parts.push('wrote ' + count(written, 'file', 'files'))
  if (n(['Bash'])) parts.push('ran ' + count(n(['Bash']), 'command', 'commands'))
  if (n(['Read'])) parts.push('read ' + count(files(['Read']), 'file', 'files'))
  if (n(['Grep', 'Glob'])) parts.push(count(n(['Grep', 'Glob']), 'search', 'searches'))
  if (n(['Agent', 'Task'])) parts.push('ran ' + count(n(['Agent', 'Task']), 'agent', 'agents'))
  if (n(['WebFetch', 'WebSearch'])) parts.push(count(n(['WebFetch', 'WebSearch']), 'web lookup', 'web lookups'))
  const rest = new Map<string, number>()
  for (const c of calls) if (!known.includes(c.tool)) rest.set(c.tool, (rest.get(c.tool) ?? 0) + 1)
  for (const [tool, k] of rest) parts.push(`${tool.replace(/^mcp__/, '')} ×${k}`)
  const total = count(calls.length, 'tool call', 'tool calls') + (running ? ' so far' : '')
  return `${total} · ${parts.join(', ')}`
}

// The turn's drawing from its calls, or null while it has nothing to count.
// The line sits on the newest call, a wrapper included: a script that has made
// no call yet is still where the work is, and the line must not stay behind
// on the script before it as well (it was drawn twice).
function viewOf(turn: TurnLog, running: boolean): TurnEnd | null {
  const counted = turn.calls.filter(c => !WRAPPERS.has(c.tool))
  const foldable = counted.filter(c => !isKept(c.tool))
  const last = turn.calls.filter(c => !isKept(c.tool)).at(-1)
  if (!last || !foldable.length) return null
  return {
    anchor: last.id,
    summary: summarize(counted, running),
    newest: running ? (foldable.at(-1)?.id ?? null) : null,
    done: !running,
  }
}

type Fold = { turnId: string; view: TurnEnd; open: boolean }

// The turn a row belongs to and how it is drawn, or null for a call this mod
// never saw (one from before a resume, a subagent's).
async function foldOf($: EngineInterface, id: string | undefined): Promise<Fold | null> {
  if (!id) return null
  const { value: turnId } = await $.state.get({ ...callTurn, id })
  if (!turnId) return null
  const { value: view } = await $.state.get({ ...turnEnd, id: turnId })
  if (!view) return null
  const { value: open = false } = await $.state.get({ ...isOpen, id: turnId })
  return { turnId, view, open }
}

// The turn line; a click opens or closes the turn.
function line($: EngineInterface, e: RenderInput, f: Fold) {
  const { Button, Text } = $.ui.resolve(e)
  const toggle = async () => {
    const ref = { ...isOpen, id: f.turnId }
    const { value = false } = await $.state.get(ref)
    await $.state.set(ref, !value)
  }
  return (
    <Button key={'cmt:' + f.turnId} plain onPress={toggle}>
      <Text dimColor>{f.open ? '▾' : '▸'} {f.view.summary}</Text>
    </Button>
  )
}

// Edits and writes are drawn as one line (Claude Code draws an edit's whole
// diff): "⏺ Edited ~/dev/x/src/a.ts · +20 −20". Opening the turn or ctrl+o
// shows the diff; a failed call keeps Claude Code's drawing and its error.
const SHORT = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

type Patch = { lines: string[] }[]

const tilde = (p: string) => p.replace(/^\/(Users|home)\/[^/]+/, '~')

// Cut in the middle, keeping the start and the file name.
function fit(path: string, room: number): string {
  if (path.length <= room) return path
  const name = path.slice(path.lastIndexOf('/') + 1)
  const head = Math.max(room - name.length - 2, 4)
  return path.slice(0, head) + '…/' + name
}

type ShortCall = { tool: string; input: unknown; output?: unknown; isRunning: boolean }

function shortRow($: EngineInterface, e: RenderInput<'ToolUse'>, p: ShortCall) {
  const { Box, Text } = $.ui.resolve(e)
  const out = p.output as { type?: 'create' | 'update'; filePath?: string; content?: string; structuredPatch?: Patch } | undefined
  const path = tilde(out?.filePath ?? pathOf(p.input) ?? '?')
  const isWrite = p.tool === 'Write'
  let verb: string
  let suffix = ''
  if (p.isRunning || !out) verb = isWrite ? 'Writing' : 'Editing'
  else {
    verb = isWrite ? 'Wrote' : 'Edited'
    const lines = (out.structuredPatch ?? []).flatMap(h => h.lines)
    const plus = lines.filter(l => l.startsWith('+')).length
    const minus = lines.filter(l => l.startsWith('-')).length
    suffix = isWrite && out.type === 'create'
      ? ` · ${count(out.content?.split('\n').filter((l, i, a) => i < a.length - 1 || l !== '').length ?? 0, 'line', 'lines')}`
      : ` · +${plus} −${minus}`
  }
  const room = (e.viewport?.columns ?? 120) - verb.length - suffix.length - 6
  return (
    <Box>
      <Text color={p.isRunning ? 'inactive' : 'success'}>⏺ </Text>
      <Text>{verb} </Text>
      <Text bold>{fit(path, room)}</Text>
      <Text dimColor>{p.isRunning ? '…' : suffix}</Text>
    </Box>
  )
}

// While a Code Mode script runs, Claude Code draws its current call in two
// lines that, for file tools, say the same thing ("Writing x.md" over
// "Write(x.md)"). Drawn instead like its own read rows: what, then the path.
// Only a call made since the wrapper started counts: one from the script
// before it is finished, not running.
const LIVE: Record<string, string> = { Write: 'Writing', Edit: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing', Read: 'Reading', Bash: 'Running' }

async function liveRow($: EngineInterface, e: RenderInput<'ToolUse' | 'ToolGroup'>, wrapperId: string | undefined) {
  const calls = (await read($, current))?.calls ?? []
  const from = calls.findIndex(c => c.id === wrapperId)
  const call = from < 0 ? undefined : calls.slice(from + 1).filter(c => !WRAPPERS.has(c.tool)).at(-1)
  const verb = call && LIVE[call.tool]
  const detail = call?.tool === 'Bash' ? (call.cmd && '$ ' + call.cmd) : call?.path && tilde(call.path)
  if (!call || !verb || !detail) return null
  const room = (e.viewport?.columns ?? 120) - 6
  const { Box, Text } = $.ui.resolve(e)
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text><Text color="inactive">⏺ </Text>{verb}…</Text>
      <Text>  ⎿  {call.tool === 'Bash' ? oneLine(detail, room) : fit(detail, room)}</Text>
    </Box>
  )
}

// Adds a call of the main loop to its turn and moves the turn line onto it.
async function record($: EngineInterface, call: Call) {
  let turn: TurnLog | null = null
  await update($, current, cur => {
    // One call can raise tool.call more than once; count it once.
    turn = cur && !cur.calls.some(c => c.id === call.id) ? { ...cur, calls: [...cur.calls, call] } : cur
    return turn
  })
  const t = turn as TurnLog | null
  if (!t) return
  await $.state.set({ ...callTurn, id: call.id }, t.turnId)
  const view = viewOf(t, true)
  if (view) await $.state.set({ ...turnEnd, id: t.turnId }, view)
}

export const register: Register = on => {
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await update($, current, () => ({ turnId: e.turnId, calls: [] }))
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined) {
      const cmd = (e as { command?: unknown }).command
      await record($, { id: e.tool_use_id, tool: e.tool, path: pathOf(e), cmd: typeof cmd === 'string' ? cmd : undefined })
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const it = next(e)[Symbol.asyncIterator]()
    for (;;) {
      const r = await it.next()
      if (r.done) return r.value
      const c = r.value
      if (e.agentId === undefined && c.kind === 'tool' && WRAPPERS.has(c.name)) await record($, { id: c.id, tool: c.name })
      yield c
    }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      let done: TurnLog | null = null
      await update($, current, cur => {
        done = cur?.turnId === e.turnId ? cur : null
        return done ? null : cur
      })
      const d = done as TurnLog | null
      const view = d && viewOf(d, false)
      if (d && view) await $.state.set({ ...turnEnd, id: d.turnId }, view)
    }
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.isExpanded || isKept(e.props.tool)) return next(e)
    const f = await foldOf($, e.props.tool_use_id)
    if (WRAPPERS.has(e.props.tool) && e.props.isRunning && !f?.open) {
      const live = (await liveRow($, e, e.props.tool_use_id)) ?? (await next(e))
      if (!f || f.view.anchor !== e.props.tool_use_id) return live
      const { Box } = $.ui.resolve(e)
      return (
        <Box flexDirection="column" marginTop={1}>
          {line($, e, f)}
          {live}
        </Box>
      )
    }
    const isShort = SHORT.has(e.props.tool) && !e.props.isErrored && !f?.open
    // A row before its tool.call (still streaming) or outside any turn.
    if (!f) return isShort ? shortRow($, e, e.props) : next(e)
    const { Box } = $.ui.resolve(e)
    const isAnchor = f.view.anchor === e.props.tool_use_id
    // Only what is running shows; a finished call is in the count.
    const shows = f.open || (f.view.newest === e.props.tool_use_id && e.props.isRunning)
    const row = shows ? (isShort ? shortRow($, e, e.props) : await next(e)) : null
    if (!isAnchor) return row ?? <Box />
    return (
      <Box flexDirection="column" marginTop={1}>
        {line($, e, f)}
        {row}
      </Box>
    )
  })

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (e.props.isExpanded) return next(e)
    // A group of one turn's calls; the Code Mode wrappers in it (REPL, Poll) may
    // have no tool.call of their own, so look for the first call this mod saw.
    let f: Fold | null = null
    for (const c of e.props.calls) if (!f) f = await foldOf($, c.tool_use_id)
    if (!f) return next(e)
    const { Box } = $.ui.resolve(e)
    const view = f.view
    // A live group whose last entry is a running Code Mode script is the newest
    // work too: it shows the script's live display and carries the line (its
    // calls are listed only once the script has finished).
    const isLiveScript = e.props.isActive && WRAPPERS.has(e.props.calls.at(-1)?.tool ?? '')
    const isAnchor = isLiveScript || e.props.calls.some(c => c.tool_use_id === view.anchor)
    // An open turn shows its groups unfolded: a group Claude Code draws folded
    // takes the click on its rows, so the turn line could not close it again.
    const drawn = f.open
      ? await next({ ...e, props: { ...e.props, isExpanded: true } })
      : isLiveScript
        ? (await liveRow($, e, e.props.calls.at(-1)?.tool_use_id)) ?? await next(e)
        : e.props.calls.some(c => c.tool_use_id === view.newest && c.isRunning)
          ? await next(e)
          : null
    if (!isAnchor) return drawn ?? <Box />
    return (
      <Box flexDirection="column" marginTop={1}>
        {line($, e, f)}
        {drawn}
      </Box>
    )
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.props.isExpanded || isKept(e.props.tool)) return next(e)
    const f = await foldOf($, e.props.tool_use_id)
    // An edit's or write's diff: its one-line row says enough.
    if (SHORT.has(e.props.tool) && !e.props.isErrored && !f?.open) {
      const { Box } = $.ui.resolve(e)
      return <Box />
    }
    if (!f || f.open) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
