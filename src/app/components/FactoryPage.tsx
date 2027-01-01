'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Task } from '@/lib/taskStore'
import type { LiveSessionInfo } from '@/hooks/useTerminal'
import type { Pipeline } from '@/lib/pipelines'
import { STAGES, workItems, isDone, type Stage, type StageState, type WorkItem } from '@/lib/factoryView'
import { shortPr, shipPlan, type AutoSteps } from '@/lib/pipelineView'
import type { FactoryConfig } from '@/lib/factory'
import type { SlackChannel } from '@/lib/slackBridge'
import { AutoPresets, AUTO_ROWS } from './AutomateDialog'
import { SlackChannelPicker } from './SlackChannelPicker'
import { DecisionInbox, type StepCard } from './DecisionInbox'
import type { Decision, DecisionKind } from '@/lib/factoryDecisions'

type Decisions = { open: Decision[]; auto: Decision[]; check?: Decision[]; stats?: Record<DecisionKind, { n: number; agreed: number }> }

// Layout after Linear / GitHub Mission Control: a nav, dense one-line rows where
// the words carry the state, and the full pipeline only in the detail panel.
// Stage colours are semantic; the one accent (indigo) is for focus and primary actions.
const TEXT: Record<StageState, string> = { done: 'text-[#4CB782]', active: 'text-[#5B9DF0]', 'needs-you': 'text-[#E2B340]', failed: 'text-[#E5534B]', todo: 'text-[#9A9DA5]', skipped: 'text-[#63666E]' }
const SEG: Record<StageState, string> = { done: 'bg-[#4A4D55]', active: 'bg-[#5B9DF0]', 'needs-you': 'bg-[#E2B340]', failed: 'bg-[#E5534B]', todo: 'border border-[#34363C]', skipped: 'border border-dashed border-[#25272C]' }

type View = 'inbox' | 'active' | 'queue' | 'shipped'
type Filter = 'all' | 'needs-you' | 'failed' | 'queued' | 'building' | 'waiting' | 'stuck'
const STUCK_MS = 12 * 3600_000

const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }

// One glyph per row state: dashed = queued, partial ring = running, ring+dot = needs you, ✕ = failed, ✓ = shipped
function Glyph({ state, queued }: { state: StageState | 'shipped'; queued?: boolean }) {
  const box = 'inline-block w-3.5 h-3.5 shrink-0 rounded-full'
  if (state === 'shipped' || state === 'done') return <span className={`${box} bg-[#4CB782] grid place-items-center text-[9px] leading-none font-bold text-[#0E0F11]`}>✓</span>
  if (state === 'failed') return <span className={`${box} bg-[#E5534B] grid place-items-center text-[9px] leading-none font-bold text-[#0E0F11]`}>✕</span>
  if (state === 'needs-you') return <span className={`${box} border-[1.5px] border-[#E2B340] grid place-items-center`}><span className="w-1.5 h-1.5 rounded-full bg-[#E2B340]" /></span>
  if (state === 'active' && !queued) return <span className={`${box} border-[1.5px] border-[#5B9DF0] border-r-transparent motion-safe:animate-[spin_2.4s_linear_infinite]`} />
  return <span className={`${box} border-[1.5px] border-dashed border-[#63666E]`} />
}

// Seven 10×4 segments; a PR lane starts at the PR segment
function Bar({ stages }: { stages: Stage[] }) {
  const pad = STAGES.length - stages.length
  return (
    <span className="flex gap-[2px]" title={stages.map(s => `${s.label}: ${s.detail || s.state}`).join('\n')}>
      {Array.from({ length: pad }, (_, i) => <span key={i} className="h-1 w-2.5" />)}
      {stages.map(s => <span key={s.id} className={`h-1 w-2.5 rounded-[1px] ${SEG[s.state]}`} />)}
    </span>
  )
}

export function FactoryPage({ orgId, folders, liveSessions, pipelines, ws, demoTasks, demoActivity, initialPanel, demoDecisions, initialInbox, initialSel, onOpenSession, onReview, onAutomate, onAct }: {
  orgId: string
  folders: string[]
  liveSessions: LiveSessionInfo[]
  pipelines: Pipeline[]
  ws?: WebSocket | null // live activity, replies to agents
  demoTasks?: Task[] // /demo only
  demoActivity?: Record<string, string> // /demo only
  initialPanel?: 'pipeline' | 'sources' | null // /demo only
  demoDecisions?: Decisions // /demo only
  initialInbox?: boolean // /demo only
  initialSel?: string | null // /demo only
  onOpenSession: (liveId: string) => void
  onReview: (liveId: string) => void
  onAutomate: (liveId: string) => void
  onAct: (pipelineId: string, liveId: string, prUrl: string | null) => void
}) {
  const [fetched, setTasks] = useState<Task[]>([])
  const tasks = demoTasks ?? fetched
  const [goal, setGoal] = useState('')
  const [cwd, setCwd] = useState(folders[0] ?? 'general')
  const [epic, setEpic] = useState('')
  const [sel, setSel] = useState<string | null>(initialSel ?? null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [view, setView] = useState<View>(initialInbox ? 'inbox' : 'active')
  const [show, setShow] = useState<Filter>('all')
  const [epicPick, setEpicPick] = useState<string | null>(null)
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [panel, setPanel] = useState<'pipeline' | 'sources' | null>(initialPanel ?? null)
  const [cfg, setCfg] = useState<FactoryConfig | null>(null)
  const [fetchedDec, setDec] = useState<Decisions>({ open: [], auto: [] })
  const dec = demoDecisions ?? fetchedDec
  const composer = useRef<HTMLInputElement>(null)
  const loadDec = useCallback(() => { if (demoDecisions) return; fetch('/api/factory/decisions').then(r => r.json()).then(setDec).catch(() => {}) }, [demoDecisions])
  useEffect(() => { loadDec(); const t = setInterval(loadDec, 15000); return () => clearInterval(t) }, [loadDec])
  const loadCfg = useCallback(() => { fetch('/api/factory').then(r => r.json()).then(setCfg).catch(() => {}) }, [])
  useEffect(() => { loadCfg(); const t = setInterval(loadCfg, 15000); return () => clearInterval(t) }, [loadCfg])
  const load = useCallback(() => { if (demoTasks) return; fetch('/api/tasks').then(r => r.json()).then(setTasks).catch(() => {}) }, [demoTasks])
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t) }, [load])
  // Push: any session change (status, new session, alert) refreshes at once; the poll is only a fallback
  useEffect(() => { const t = setTimeout(() => { load(); loadDec() }, 150); return () => clearTimeout(t) }, [liveSessions, load, loadDec])
  const [liveActivity, setActivity] = useState<Record<string, string>>({})
  const activity = demoActivity ?? liveActivity
  const [toast, setToast] = useState<{ text: string; action?: [string, () => void] } | null>(null)
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t) }, [toast])
  useEffect(() => {
    if (!ws) return
    const on = (e: MessageEvent) => {
      try {
        const m = JSON.parse(e.data)
        if (m.type === 'factory-activity') setActivity(m.activity)
        else if (m.type === 'factory-replied') setToast({ text: 'Sent. The agent reads it after its current step.' })
      } catch { /* not JSON */ }
    }
    ws.addEventListener('message', on)
    return () => ws.removeEventListener('message', on)
  }, [ws])

  const inOrg = (id: string | null) => orgId === 'all' || (liveSessions.find(s => s.id === id)?.orgId ?? 'default') === orgId
  const items = useMemo(() => workItems(tasks.filter(t => orgId === 'all' || t.orgId === orgId), liveSessions, pipelines.filter(p => inOrg(p.liveId))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, liveSessions, pipelines, orgId])
  const active = items.filter(w => !isDone(w))
  const done = items.filter(isDone)
  const week = Date.now() - 7 * 86400_000
  const queued = (w: WorkItem) => !!w.task?.queued && !w.liveId
  const kind = (w: WorkItem): Filter => w.current.state === 'failed' ? 'failed'
    : w.current.state === 'needs-you' ? 'needs-you'
    : queued(w) ? 'queued'
    : w.current.state === 'active' && Date.now() - w.updatedAt > STUCK_MS ? 'stuck'
    : w.current.id === 'build' && w.current.state === 'active' ? 'building'
    : w.current.state === 'active' ? 'waiting' : 'all'
  const count = (f: Filter) => active.filter(w => kind(w) === f).length
  const needsYou = active.filter(w => w.current.state === 'needs-you' || w.current.state === 'failed')
  const max = cfg?.defaults.maxParallel ?? 10
  const limitAt = Math.min(...liveSessions.filter(s => s.limitResetAt && active.some(w => w.liveId === s.id)).map(s => s.limitResetAt!), Infinity)
  const asked = new Set(dec.open.map(d => d.liveId))
  const stepCards: StepCard[] = needsYou.filter(w => !(w.liveId && asked.has(w.liveId)) && !(w.current.id === 'build' && w.current.detail === 'Agent asks you something')).flatMap(w => {
    const a = action(w)
    return a ? [{ id: w.id, title: w.title, stage: w.current.label, detail: w.current.detail, since: w.updatedAt, label: a[0], act: a[1], open: w.liveId ? () => onOpenSession(w.liveId!) : undefined }] : []
  })
  const toDecide = dec.open.filter(d => d.status === 'open').length + stepCards.length + (dec.check?.length ?? 0)
  const epics = Array.from(new Set(items.map(w => w.epic).filter(Boolean))) as string[]
  // Something new needs you: one toast (bursts combine) and a count in the tab title
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (seen.current !== null && toDecide > seen.current && view !== 'inbox')
      setToast({ text: `${toDecide - seen.current} new ${toDecide - seen.current === 1 ? 'item needs' : 'items need'} you`, action: ['Open inbox', () => setView('inbox')] })
    seen.current = toDecide
  }, [toDecide, view])
  // Re-applied every render: Next.js can reset the title after we set it
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '')
    const want = toDecide ? `(${toDecide}) ${base}` : base
    if (document.title !== want) document.title = want
  })
  useEffect(() => () => { document.title = document.title.replace(/^\(\d+\) /, '') }, [])
  const groupOf = (w: WorkItem) => w.epic ?? w.project

  const base = view === 'shipped' ? done : view === 'queue' ? active.filter(queued) : active
  const visible = base.filter(w =>
    (view !== 'active' || show === 'all' || kind(w) === show) && (!epicPick || w.epic === epicPick) &&
    (!q || `${w.title} ${w.epic ?? ''} ${w.project} ${w.lanes.map(l => l.label).join(' ')}`.toLowerCase().includes(q.toLowerCase())))
  // Epics first, then the group with the most that needs you
  const groups = Array.from(new Set(visible.map(groupOf))).sort((a, b) =>
    Number(!epics.includes(a)) - Number(!epics.includes(b)) || needsYou.filter(w => groupOf(w) === b).length - needsYou.filter(w => groupOf(w) === a).length)
  // While the pointer is on the list, rows keep their order; new ones go to the end
  const hovering = useRef(false)
  const order = useRef<Map<string, number>>(new Map())
  const [, rerender] = useState(0)
  if (hovering.current) visible.sort((a, b) => (order.current.get(a.id) ?? 1e9) - (order.current.get(b.id) ?? 1e9))
  else order.current = new Map(visible.map((w, i) => [w.id, i]))
  // A row whose stage or state just changed flashes once
  const prevState = useRef<Map<string, string>>(new Map())
  const [flash, setFlash] = useState<Set<string>>(new Set())
  useEffect(() => {
    const changed = items.filter(w => { const k = `${w.current.id}:${w.current.state}`, p = prevState.current.get(w.id); return p !== undefined && p !== k }).map(w => w.id)
    prevState.current = new Map(items.map(w => [w.id, `${w.current.id}:${w.current.state}`]))
    if (!changed.length) return
    setFlash(new Set(changed))
    const t = setTimeout(() => setFlash(new Set()), 1200)
    return () => clearTimeout(t)
  }, [items])
  const flat = groups.flatMap(g => folded.has(g) ? [] : visible.filter(w => groupOf(w) === g))
  const picked = items.find(w => w.id === sel) ?? null
  const reply = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || view === 'inbox') return
      const at = flat.findIndex(w => w.id === sel)
      if (e.key === 'c') { e.preventDefault(); composer.current?.focus() }
      else if (e.key === 'i') setView('inbox')
      else if (e.key === 'Escape') { setSel(null); setPanel(null) }
      else if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const w = flat[Math.min(at + 1, flat.length - 1)]; if (w) setSel(w.id) }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const w = flat[Math.max(at - 1, 0)]; if (w) setSel(w.id) }
      else if (picked && e.key === 'Enter') { e.preventDefault(); action(picked)?.[1]() }
      else if (picked?.liveId && e.key === 'o') onOpenSession(picked.liveId)
      else if (picked?.liveId && e.key === 'r') { e.preventDefault(); reply.current?.focus() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  async function setPaused(paused: boolean) {
    if (!cfg) return
    await fetch('/api/factory', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaults: { ...cfg.defaults, paused } }) })
    loadCfg()
  }

  async function start() {
    const title = goal.trim()
    if (!title) return
    const general = cwd === 'general'
    const r = await fetch('/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, details: '', cwd, epic, worktree: !general, ship: !general, queued: true, orgId: orgId === 'all' ? 'default' : orgId }) })
    if (!r.ok) { setError((await r.json().catch(() => ({}))).error ?? 'Could not start'); return }
    setGoal(''); setError(null); load()
  }

  // The one click that moves an item forward, if there is one
  function action(w: WorkItem): [string, () => void] | null {
    const lid = w.liveId
    const patch = (body: object) => fetch('/api/tasks', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: w.task!.id, ...body }) }).then(load)
    if (!lid && w.task?.queued) return w.task.now ? null : ['Start now', () => patch({ now: true })]
    if (!lid) return w.task && !w.task.queued ? [w.task.error ? 'Retry' : 'Start', () => patch({ queued: true })] : null
    const c = w.current
    const pr = w.pipeline?.prs.find(t => t.suggestion) ?? null
    if (w.pipeline && (pr || w.pipeline.suggestion) && c.state === 'needs-you') return [c.id === 'merge' ? 'Merge' : c.id === 'pr' ? 'Open PR' : 'Send fix', () => onAct(w.pipeline!.id, lid, pr?.url ?? null)]
    if (c.id === 'build' && c.detail === 'Check the changes') return ['Review changes', () => onReview(lid)]
    return ['Open session', () => onOpenSession(lid)]
  }

  const btn = 'h-7 px-2.5 rounded-md text-[12px] whitespace-nowrap transition-colors active:scale-[0.98]'
  const primary = `${btn} bg-[#6E79D6] text-white hover:bg-[#7C86E0] font-medium`
  const ghost = `${btn} border border-[#25272C] text-[#C9CBD0] hover:bg-[#1C1E22]`

  const row = (w: WorkItem) => {
    const act = action(w)
    const on = sel === w.id
    const tag = w.lanes.length === 1 ? w.lanes[0].label : w.lanes.length > 1 ? `${w.lanes.length} PRs` : w.project
    return (
      <div key={w.id} onClick={() => setSel(on ? null : w.id)} ref={on ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
        className={`group grid grid-cols-[14px_minmax(0,1fr)_84px_minmax(0,300px)_96px] items-center gap-3 h-9 pl-5 pr-3 cursor-pointer border-b border-[#1A1C1F] ${on ? 'bg-[#1C1E22] shadow-[inset_2px_0_0_#6E79D6]' : 'hover:bg-[#151619]'} ${flash.has(w.id) ? 'factory-flash' : ''}`}>
        <Glyph state={isDone(w) ? 'shipped' : w.current.state} queued={queued(w)} />
        <div className="min-w-0 flex items-baseline gap-2">
          <span className="truncate text-[13px] text-[#E6E7E9]">{w.title}</span>
          <span className="shrink-0 font-mono text-[11px] text-[#63666E]">{tag}</span>
        </div>
        <Bar stages={w.stages} />
        <div className="min-w-0 truncate text-[12px]">
          {isDone(w) ? <span className="text-[#9A9DA5]">Shipped</span>
            : w.liveId && activity[w.liveId] && w.current.state === 'active'
              ? <><span className="text-[#9A9DA5]">{w.current.label}</span> <span className="text-[#C9CBD0] font-mono text-[11.5px]">{activity[w.liveId]}</span></>
              : <><span className="text-[#9A9DA5]">{w.current.label}</span> <span className={TEXT[w.current.state]}>{w.current.detail}</span></>}
        </div>
        <div className="flex justify-end" onClick={e => e.stopPropagation()}>
          <span className={`text-[11px] tabular-nums text-[#63666E] ${act && !isDone(w) ? 'group-hover:hidden' : ''} ${on && act ? 'hidden' : ''}`}>{ago(w.updatedAt)}</span>
          {act && !isDone(w) && <button onClick={act[1]} className={`${w.current.state === 'needs-you' ? primary : ghost} h-6 ${on ? 'inline-flex items-center' : 'hidden group-hover:inline-flex items-center'}`}>{act[0]}</button>}
        </div>
      </div>
    )
  }

  const filters: [Filter, string, string][] = [
    ['needs-you', 'need you', 'text-[#E2B340]'], ['failed', 'failing', 'text-[#E5534B]'], ['building', `building (limit ${max})`, 'text-[#5B9DF0]'],
    ['queued', 'queued', 'text-[#E6E7E9]'], ['waiting', 'waiting on review or CI', 'text-[#E6E7E9]'], ['stuck', 'stuck 12h+', 'text-[#E5534B]'],
  ]
  const nav = (v: View, label: string, n: number, hot?: boolean) => (
    <button onClick={() => { setView(v); setSel(null); setShow('all') }}
      className={`w-full flex items-center h-7 px-2 rounded-md text-[13px] ${view === v ? 'bg-[#1C1E22] text-[#E6E7E9]' : 'text-[#9A9DA5] hover:bg-[#151619] hover:text-[#E6E7E9]'}`}>
      {label}<span className={`ml-auto text-[11px] tabular-nums ${hot && n ? 'px-1.5 rounded bg-[#E2B340] text-[#0E0F11] font-medium' : 'text-[#63666E]'}`}>{n}</span>
    </button>
  )

  return (
    <div className="absolute inset-0 flex bg-[#0E0F11] text-[#E6E7E9] text-[13px]">
      <nav className="w-[212px] shrink-0 border-r border-[#1C1E22] flex flex-col px-2 py-3 gap-0.5">
        <div className="px-2 pb-3 text-[15px] font-medium">Factory</div>
        {nav('inbox', 'Inbox', toDecide, true)}
        {nav('active', 'Active', active.length)}
        {nav('queue', 'Queue', count('queued'))}
        {nav('shipped', 'Shipped', done.length)}
        {epics.length > 0 && <div className="px-2 pt-5 pb-1 text-[11px] text-[#63666E]">Epics</div>}
        {epics.map(e => {
          const all = items.filter(w => w.epic === e)
          const n = needsYou.filter(w => w.epic === e).length
          return (
            <button key={e} onClick={() => { setEpicPick(epicPick === e ? null : e); if (view === 'inbox') setView('active') }}
              className={`w-full flex items-center gap-2 h-7 px-2 rounded-md text-left ${epicPick === e ? 'bg-[#1C1E22] text-[#E6E7E9]' : 'text-[#9A9DA5] hover:bg-[#151619]'}`}>
              <span className="truncate">{e}</span>
              <span className="ml-auto shrink-0 text-[11px] tabular-nums">{n > 0 && <span className="text-[#E2B340] mr-1.5">{n}</span>}<span className="text-[#63666E]">{all.filter(isDone).length}/{all.length}</span></span>
            </button>
          )
        })}
        <div className="mt-auto pt-3 border-t border-[#1C1E22] space-y-0.5">
          {cfg && <button onClick={() => setPaused(!cfg.defaults.paused)} title="Stops new builds, Slack intake and answers on its own. Running agents keep going; your answers still get through."
            className={`w-full flex items-center gap-2 h-8 px-2 mb-1 rounded-md text-[13px] border ${cfg.defaults.paused ? 'border-[#E5534B]/50 bg-[#E5534B]/10 text-[#F0A29D]' : 'border-[#25272C] text-[#C9CBD0] hover:bg-[#151619]'}`}>
            <span className={`w-2 h-2 rounded-sm ${cfg.defaults.paused ? 'bg-[#E5534B]' : 'bg-[#4CB782]'}`} />
            {cfg.defaults.paused ? 'Paused. Resume' : 'Running. Pause all'}
          </button>}
          <button onClick={() => setPanel('pipeline')} className="w-full text-left px-2 py-1.5 rounded-md hover:bg-[#151619]">
            <div className="text-[#E6E7E9]">Default pipeline</div>
            {cfg && <div className="text-[11px] text-[#63666E]">{AUTO_ROWS.filter(([k]) => cfg.defaults.auto[k]).length} of {AUTO_ROWS.length} steps automatic{cfg.defaults.supervisor ? ', supervisor on' : ''}</div>}
          </button>
          <button onClick={() => setPanel('sources')} className="w-full text-left px-2 py-1.5 rounded-md hover:bg-[#151619]">
            <div className="text-[#E6E7E9]">Sources</div>
            {cfg && <div className="text-[11px] text-[#63666E] truncate">Typed{cfg.sources.filter(s => s.status === 'running').map(s => `, #${s.channel.name}`).join('')}</div>}
          </button>
        </div>
      </nav>

      <main className="flex-1 min-w-0 flex flex-col">
        {view === 'inbox' ? (
          <DecisionInbox decisions={dec.open} steps={stepCards} auto={dec.auto} check={dec.check ?? []} demo={!!demoDecisions} onClose={() => setView('active')}
            onOpenSession={id => onOpenSession(id)}
            onAnswer={async (id, body) => { await fetch('/api/factory/decisions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...body }) }); loadDec() }} />
        ) : (
          <>
            <header className="px-5 pt-4 pb-3 border-b border-[#1C1E22] space-y-3">
              <div className="flex items-center h-10 rounded-lg border border-[#25272C] bg-[#151619] focus-within:border-[#6E79D6] pl-3 pr-1 gap-2">
                <input ref={composer} value={goal} onChange={e => setGoal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') start() }} aria-label="What to build"
                  placeholder="Describe what to build, then press Enter" className="flex-1 min-w-0 bg-transparent outline-none placeholder-[#63666E]" />
                <input value={epic} onChange={e => setEpic(e.target.value)} list="factory-epics" placeholder="+ Epic" aria-label="Epic"
                  className="w-28 h-7 px-2 rounded-md bg-[#1C1E22] text-[12px] outline-none placeholder-[#9A9DA5] focus:ring-1 focus:ring-[#6E79D6]" />
                <datalist id="factory-epics">{epics.map(e => <option key={e} value={e} />)}</datalist>
                <select value={cwd} onChange={e => setCwd(e.target.value)} aria-label="Repository" className="h-7 max-w-[160px] px-2 rounded-md bg-[#1C1E22] text-[12px] text-[#C9CBD0] outline-none">
                  {folders.map(f => <option key={f} value={f}>{f.split('/').at(-1)}</option>)}
                  <option value="general">No repo</option>
                </select>
                <button onClick={start} disabled={!goal.trim()} className={`${primary} disabled:opacity-40`}>Start</button>
              </div>
              {error && <div className="text-[12px] text-[#E5534B]">{error}</div>}
              <div className="flex items-center gap-4 text-[12px]">
                {view === 'active' && filters.map(([f, label, tone]) => {
                  const n = count(f)
                  return (
                    <button key={f} onClick={() => setShow(show === f ? 'all' : f)} disabled={!n && show !== f}
                      className={`whitespace-nowrap ${show === f ? 'text-[#E6E7E9] underline underline-offset-4 decoration-[#6E79D6]' : 'text-[#9A9DA5] hover:text-[#E6E7E9]'} disabled:opacity-40 disabled:hover:text-[#9A9DA5]`}>
                      <span className={`tabular-nums font-medium ${n ? tone : ''}`}>{n}</span> {label}
                    </button>
                  )
                })}
                {view !== 'active' && <span className="text-[#9A9DA5]">{view === 'queue' ? `${visible.length} waiting for a free build slot` : `${done.filter(w => w.updatedAt > week).length} shipped this week`}</span>}
                {cfg?.defaults.paused && <span className="text-[#E5534B]">Paused: nothing new starts</span>}
                {limitAt < Infinity && <span className="text-[#E2B340]">Usage limit: resumes {new Date(limitAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filter" aria-label="Filter"
                  className="ml-auto w-44 h-7 px-2 rounded-md bg-[#151619] border border-[#25272C] focus:border-[#6E79D6] outline-none placeholder-[#63666E]" />
              </div>
            </header>

            <div className="flex-1 min-h-0 flex">
              <div className="flex-1 min-w-0 overflow-y-auto" onMouseEnter={() => { hovering.current = true }} onMouseLeave={() => { hovering.current = false; rerender(x => x + 1) }}>
                {!visible.length && (
                  <div className="py-16 text-center text-[#9A9DA5]">
                    {view === 'active' && !active.length ? <>Nothing in progress. <button onClick={() => composer.current?.focus()} className="text-[#8F98E8] hover:underline">Describe what to build</button></>
                      : view === 'queue' ? 'The queue is empty.'
                      : view === 'shipped' ? 'Nothing shipped yet.'
                      : <>Nothing matches. <button onClick={() => { setShow('all'); setEpicPick(null); setQ('') }} className="text-[#8F98E8] hover:underline">Clear filters</button></>}
                  </div>
                )}
                {groups.map(g => {
                  const list = visible.filter(w => groupOf(w) === g)
                  const all = items.filter(w => groupOf(w) === g)
                  const lanes = all.flatMap(w => w.lanes)
                  const merged = lanes.filter(l => l.stages.find(x => x.id === 'merge')?.state === 'done').length
                  const need = all.filter(w => needsYou.includes(w)).length
                  const running = all.filter(w => !isDone(w) && !needsYou.includes(w)).length
                  const shipped = all.filter(isDone).length
                  const isFold = folded.has(g)
                  return (
                    <section key={g}>
                      <button onClick={() => setFolded(s => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n })}
                        className="sticky top-0 z-10 w-full flex items-center gap-3 h-8 pl-3 pr-3 bg-[#121315] border-b border-[#1C1E22] text-[12px] text-left">
                        <span className={`text-[#63666E] text-[10px] transition-transform ${isFold ? '' : 'rotate-90'}`}>▶</span>
                        <span className="font-medium text-[#E6E7E9]">{g}</span>
                        <span className="text-[#63666E] tabular-nums">{list.length}</span>
                        <span className="flex h-[3px] w-24 rounded-full overflow-hidden bg-[#1C1E22]" title={`${shipped} shipped, ${running} running, ${need} need you`}>
                          <span className="bg-[#4CB782]" style={{ width: `${100 * shipped / all.length}%` }} />
                          <span className="bg-[#5B9DF0]" style={{ width: `${100 * running / all.length}%` }} />
                          <span className="bg-[#E2B340]" style={{ width: `${100 * need / all.length}%` }} />
                        </span>
                        {lanes.length > 0 && <span className="text-[#9A9DA5] tabular-nums">{merged}/{lanes.length} PRs merged</span>}
                        {need > 0 && <span className="text-[#E2B340] tabular-nums">{need} need you</span>}
                      </button>
                      {!isFold && list.map(row)}
                    </section>
                  )
                })}
              </div>
              {picked && <Detail w={picked} act={action(picked)} primary={primary} ghost={ghost} onClose={() => setSel(null)} onOpenSession={onOpenSession} onAutomate={onAutomate}
                doing={picked.liveId ? activity[picked.liveId] : undefined} replyRef={reply}
                onReply={ws && picked.liveId ? text => ws.send(JSON.stringify({ type: 'factory-reply', sessionId: picked.liveId, text })) : undefined}
                onStop={ws && picked.liveId && liveSessions.find(x => x.id === picked.liveId)?.status !== 'idle' ? () => { ws.send(JSON.stringify({ type: 'stop', sessionId: picked.liveId })); setToast({ text: 'Agent stopped. Open the session to resume it.' }) } : undefined} />}
            </div>
          </>
        )}
      </main>

      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 h-10 pl-4 pr-2 rounded-lg bg-[#1C1E22] border border-[#34363C] shadow-2xl text-[13px] factory-rise">
          <span>{toast.text}</span>
          {toast.action && <button onClick={() => { toast.action![1](); setToast(null) }} className="h-7 px-2.5 rounded-md text-[#8F98E8] hover:bg-[#25272C]">{toast.action[0]}</button>}
          <button onClick={() => setToast(null)} aria-label="Dismiss" className="h-7 w-7 rounded-md text-[#63666E] hover:bg-[#25272C]">✕</button>
        </div>
      )}
      {panel && (
        <div className="fixed inset-0 z-40 bg-black/50" onClick={() => setPanel(null)}>
          <aside onClick={e => e.stopPropagation()} className="absolute right-0 inset-y-0 w-[520px] bg-[#151619] border-l border-[#25272C] shadow-2xl overflow-y-auto">
            <div className="flex items-center h-12 px-5 border-b border-[#25272C]">
              <span className="text-[15px] font-medium">{panel === 'pipeline' ? 'Default pipeline' : 'Sources'}</span>
              <button onClick={() => setPanel(null)} aria-label="Close" className="ml-auto text-[#9A9DA5] hover:text-[#E6E7E9]">✕</button>
            </div>
            <FactorySettings panel={panel} cfg={cfg} stats={dec.stats} reload={loadCfg} folders={folders} orgId={orgId} />
          </aside>
        </div>
      )}
    </div>
  )
}

// The full pipeline for one item: stepper, PR lanes, timeline
function Detail({ w, act, primary, ghost, onClose, onOpenSession, onAutomate, doing, onReply, onStop, replyRef }: {
  w: WorkItem; act: [string, () => void] | null; primary: string; ghost: string
  onClose: () => void; onOpenSession: (id: string) => void; onAutomate: (id: string) => void
  doing?: string; onReply?: (text: string) => void; onStop?: () => void; replyRef: React.RefObject<HTMLInputElement | null>
}) {
  const [msg, setMsg] = useState('')
  return (
    <aside className="w-[440px] shrink-0 border-l border-[#1C1E22] bg-[#121315] overflow-y-auto">
      <div className="px-5 pt-4 pb-4 border-b border-[#1C1E22]">
        <div className="flex items-start gap-3">
          <h2 className="text-[17px] font-medium leading-snug">{w.title}</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto text-[#63666E] hover:text-[#E6E7E9]">✕</button>
        </div>
        <div className="mt-1 text-[12px] text-[#9A9DA5]">{w.stages[0].detail}, {w.project}{w.epic ? `, ${w.epic}` : ''}. Started {ago(w.createdAt)} ago</div>
        <div className="mt-3 flex gap-2">
          {act && !isDone(w) && <button onClick={act[1]} className={w.current.state === 'needs-you' ? primary : ghost}>{act[0]}</button>}
          {w.liveId && act?.[0] !== 'Open session' && <button onClick={() => onOpenSession(w.liveId!)} className={ghost}>Open session</button>}
          {w.liveId && <button onClick={() => onAutomate(w.liveId!)} className={ghost}>Pipeline settings</button>}
          {onStop && <button onClick={onStop} className={`${ghost} ml-auto text-[#F0A29D]`}>Stop</button>}
        </div>
        {doing && <div className="mt-3 flex items-center gap-2 text-[12px]"><Glyph state="active" /><span className="font-mono text-[#C9CBD0] truncate">{doing}</span></div>}
        {onReply && (
          <form className="mt-3 flex gap-2" onSubmit={e => { e.preventDefault(); if (msg.trim()) { onReply(msg.trim()); setMsg('') } }}>
            <input ref={replyRef} value={msg} onChange={e => setMsg(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') (e.target as HTMLInputElement).blur() }}
              placeholder="Message the agent (R)" aria-label="Message the agent"
              className="flex-1 h-8 px-2.5 rounded-md bg-[#0E0F11] border border-[#25272C] focus:border-[#6E79D6] outline-none text-[13px] placeholder-[#63666E]" />
            <button disabled={!msg.trim()} className={`${primary} h-8 disabled:opacity-40`}>Send</button>
          </form>
        )}
      </div>

      <ol className="px-5 py-4 border-b border-[#1C1E22]">
        {w.stages.map((s, i) => (
          <li key={s.id} className="relative flex gap-3 pb-3 last:pb-0">
            {i < w.stages.length - 1 && <span className={`absolute left-[6.5px] top-4 bottom-0 w-px ${s.state === 'done' ? 'bg-[#4A4D55]' : 'bg-[#25272C]'}`} />}
            <span className="relative pt-0.5"><Glyph state={s.state === 'todo' || s.state === 'skipped' ? 'todo' : s.state} /></span>
            <div className="min-w-0">
              <div className={s.state === 'todo' || s.state === 'skipped' ? 'text-[#63666E]' : 'text-[#E6E7E9]'}>{s.label}</div>
              {(s.detail || s.state === 'skipped') && <div className={`text-[12px] ${s.state === 'done' ? 'text-[#9A9DA5]' : TEXT[s.state]}`}>{s.detail || 'Skipped'}</div>}
            </div>
          </li>
        ))}
      </ol>

      {w.lanes.length > 1 && (
        <div className="px-5 py-4 border-b border-[#1C1E22] space-y-2">
          <div className="text-[11px] text-[#63666E]">{w.lanes.length} pull requests</div>
          {w.lanes.map(l => (
            <div key={l.url} className="grid grid-cols-[96px_84px_minmax(0,1fr)] gap-3 items-center text-[12px]">
              <a href={l.url} target="_blank" rel="noreferrer" className="font-mono text-[#8F98E8] hover:underline truncate" title={l.title}>{l.label}</a>
              <Bar stages={l.stages} />
              <span className="truncate"><span className="text-[#9A9DA5]">{l.current.label}</span> <span className={TEXT[l.current.state]}>{l.current.detail}</span></span>
            </div>
          ))}
        </div>
      )}

      <div className="px-5 py-4">
        <div className="text-[11px] text-[#63666E] mb-2">Activity</div>
        {w.pipeline?.log.length
          ? <ol className="space-y-1.5">
              {w.pipeline.log.slice(-12).reverse().map((l, i) => (
                <li key={i} className="flex gap-3 text-[12px]"><span className="shrink-0 w-10 text-[#63666E] tabular-nums">{new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span className="text-[#C9CBD0]">{l.text}</span></li>
              ))}
            </ol>
          : <div className="text-[12px] text-[#63666E]">No activity yet.</div>}
        {w.lanes.length === 1 && <a href={w.lanes[0].url} target="_blank" rel="noreferrer" className="mt-3 inline-block font-mono text-[12px] text-[#8F98E8] hover:underline">{shortPr(w.lanes[0].url)}</a>}
      </div>
    </aside>
  )
}

// Default pipeline + where work comes from (shown in the side drawer)
const KINDS: [DecisionKind, string][] = [['permission', 'Permission prompts'], ['question', 'Questions'], ['plan', 'Plan approvals'], ['turn', 'Agent waiting after a turn']]

function FactorySettings({ panel, cfg, stats, reload: load, folders, orgId }: { panel: 'pipeline' | 'sources'; cfg: FactoryConfig | null; stats?: Decisions['stats']; reload: () => void; folders: string[]; orgId: string }) {
  const [draft, setDraft] = useState<FactoryConfig['defaults'] | null>(null)
  const [chText, setChText] = useState(''), [ch, setCh] = useState<SlackChannel | null>(null)
  const [srcCwd, setSrcCwd] = useState(folders[0] ?? ''), [srcEpic, setSrcEpic] = useState('')
  const [err, setErr] = useState<string | null>(null)
  if (!cfg) return <div className="p-5 text-[#63666E]">Loading settings…</div>
  const d = draft ?? cfg.defaults
  const call = async (method: string, body?: object, q = '') => {
    const r = await fetch('/api/factory' + q, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    if (!r.ok) { setErr((await r.json().catch(() => ({}))).error ?? 'Failed'); return false }
    setErr(null); load(); return true
  }
  const plan = shipPlan(d.auto, { channel: d.slackChannel?.name ?? null, maxRounds: d.maxRounds, postMerge: d.auto.postMerge })
  const input = 'h-8 bg-[#0E0F11] border border-[#25272C] focus:border-[#6E79D6] rounded-md px-2.5 text-[13px] outline-none placeholder-[#63666E]'
  const num = `${input} w-16 tabular-nums`
  const rowCls = 'flex items-center justify-between gap-3 text-[13px] text-[#C9CBD0]'
  if (panel === 'sources') return (
    <div className="p-5 space-y-4">
      <p className="text-[12px] text-[#9A9DA5]">Watch a Slack channel. Every new request there becomes a task and starts on its own, and the bot replies in the thread.</p>
      <div className="grid grid-cols-2 gap-2">
        <SlackChannelPicker value={chText} onChange={(v, c) => { setChText(v); setCh(c) }} className={`${input} w-full`} />
        <select value={srcCwd} onChange={e => setSrcCwd(e.target.value)} className={input}>{folders.map(f => <option key={f} value={f}>{f.split('/').at(-1)}</option>)}</select>
        <input value={srcEpic} onChange={e => setSrcEpic(e.target.value)} placeholder="Epic (optional)" className={input} />
        <button disabled={!chText.replace(/^#/, '').trim() || !srcCwd} onClick={async () => { if (await call('POST', { channel: { id: ch?.id ?? '', name: chText.replace(/^#/, '').trim() }, cwd: srcCwd, epic: srcEpic, orgId: orgId === 'all' ? 'default' : orgId })) { setChText(''); setSrcEpic('') } }}
          className="h-8 rounded-md bg-[#6E79D6] hover:bg-[#7C86E0] text-white text-[13px] font-medium disabled:opacity-40">Watch channel</button>
      </div>
      <div className="divide-y divide-[#1C1E22] border-t border-[#1C1E22]">
        {!cfg.sources.length && <div className="py-4 text-[12px] text-[#63666E]">No channels watched. Work only comes from what you type.</div>}
        {cfg.sources.map(s => (
          <div key={s.id} className="py-3 flex items-center gap-3 text-[13px]">
            <Glyph state={s.status === 'running' ? 'active' : 'todo'} />
            <div className="min-w-0">
              <div><span className="text-[#E6E7E9]">#{s.channel.name}</span> <span className="text-[#9A9DA5]">to {s.cwd.split('/').at(-1)}{s.epic ? `, ${s.epic}` : ''}</span></div>
              <div className="text-[11px] text-[#63666E] truncate">{s.lastRunAt ? `Checked ${ago(s.lastRunAt)} ago` : 'First check soon'}. {s.seen.length} taken. {s.log.at(-1)?.text ?? ''}</div>
            </div>
            <button onClick={() => call('PATCH', { id: s.id, status: s.status === 'running' ? 'stopped' : 'running' })} className="ml-auto h-7 px-2.5 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[12px]">{s.status === 'running' ? 'Stop' : 'Start'}</button>
            <button onClick={() => call('DELETE', undefined, `?id=${s.id}`)} className="h-7 px-2.5 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[12px] text-[#9A9DA5]">Remove</button>
          </div>
        ))}
      </div>
      <p className="text-[12px] text-[#63666E]">Linear is next.</p>
      {err && <div className="text-[12px] text-[#E5534B]">{err}</div>}
    </div>
  )
  return (
    <div className="p-5 space-y-5">
      <p className="text-[12px] text-[#9A9DA5]">Every new Factory task runs this. Pick what happens on its own; the rest asks you.</p>
      <AutoPresets auto={d.auto} onPick={steps => setDraft({ ...d, auto: { ...d.auto, ...steps } })}>
        <div className="space-y-2 mt-3">
          {AUTO_ROWS.map(([k, label, hint]) => (
            <label key={k} className="flex items-center gap-2 text-[13px] text-[#C9CBD0]" title={hint}>
              <input type="checkbox" className="accent-[#6E79D6]" checked={d.auto[k]} onChange={e => setDraft({ ...d, auto: { ...d.auto, [k]: e.target.checked } as AutoSteps })} /> {label}
            </label>
          ))}
        </div>
      </AutoPresets>
      <div className="space-y-3 border-t border-[#25272C] pt-4">
        <label className="flex items-center gap-2 text-[13px] text-[#C9CBD0]">
          <input type="checkbox" className="accent-[#6E79D6]" checked={d.supervisor} onChange={e => setDraft({ ...d, supervisor: e.target.checked })} /> Supervisor recommends an answer on every card
        </label>
        {d.supervisor && (
          <div className="ml-6 space-y-2">
            <div className="text-[12px] text-[#9A9DA5]">It only recommends until you let it answer a kind on its own. Turn a kind on once it agrees with you most of the time. Merges, pushes, deploys, prod, secrets, deletes and messages always come to you.</div>
            {KINDS.map(([k, label]) => {
              const st = stats?.[k]
              const pct = st?.n ? Math.round(100 * st.agreed / st.n) : null
              return (
                <label key={k} className="flex items-center gap-2 text-[13px] text-[#C9CBD0]">
                  <input type="checkbox" className="accent-[#6E79D6]" checked={d.autoKinds.includes(k)}
                    onChange={e => setDraft({ ...d, autoKinds: e.target.checked ? [...d.autoKinds, k] : d.autoKinds.filter(x => x !== k) })} />
                  {label}
                  <span className={`ml-auto text-[12px] tabular-nums ${pct === null ? 'text-[#63666E]' : pct >= 90 && st!.n >= 20 ? 'text-[#4CB782]' : 'text-[#9A9DA5]'}`}>
                    {pct === null ? 'No answers yet' : `Agreed ${st!.agreed} of ${st!.n} (${pct}%)`}
                  </span>
                </label>
              )
            })}
            <textarea value={d.rules} onChange={e => setDraft({ ...d, rules: e.target.value })} rows={3} aria-label="Your rules for the supervisor"
              placeholder="Your rules for the supervisor, e.g. Never approve changes to the billing module. Prefer small PRs."
              className={`${input} h-auto py-2 w-full`} />
          </div>
        )}
        <div className={rowCls}><span>Post PRs for review in</span><SlackChannelPicker value={d.slackChannel ? `#${d.slackChannel.name}` : ''} onChange={(v, c) => setDraft({ ...d, slackChannel: v.replace(/^#/, '').trim() ? { id: c?.id ?? '', name: v.replace(/^#/, '').trim() } : null })} className={`${input} w-48`} /></div>
        <label className={rowCls} title="More at once uses more memory and reaches the usage limit sooner"><span>Build at most, at once</span><input type="number" min={1} max={50} value={d.maxParallel} onChange={e => setDraft({ ...d, maxParallel: Number(e.target.value) })} className={num} /></label>
        <label className={rowCls} title="New work waits while this many items wait on you"><span>Pause new work when this many wait on me</span><input type="number" min={1} max={100} value={d.maxWaiting} onChange={e => setDraft({ ...d, maxWaiting: Number(e.target.value) })} className={num} /></label>
        <label className={rowCls}><span>Fix rounds per PR</span><input type="number" min={1} max={10} value={d.maxRounds} onChange={e => setDraft({ ...d, maxRounds: Number(e.target.value) })} className={num} /></label>
        {d.auto.postMerge && <textarea value={d.postMergeChecks} onChange={e => setDraft({ ...d, postMergeChecks: e.target.value })} rows={2} placeholder="After merge, also verify (optional)" className={`${input} h-auto py-2 w-full`} />}
      </div>
      <div className="border-t border-[#25272C] pt-4">
        <div className="text-[11px] text-[#63666E] mb-2">What happens</div>
        <ol className="space-y-1.5">
          {['Agent builds it in its own branch', ...plan].map((l, i) => (
            <li key={l} className="flex gap-3 text-[13px] text-[#C9CBD0]"><span className="w-4 text-right text-[#63666E] tabular-nums">{i + 1}</span>{l}</li>
          ))}
        </ol>
      </div>
      <div className="flex gap-2">
        <button disabled={!draft} onClick={async () => { if (await call('PUT', { defaults: d })) setDraft(null) }} className="h-8 px-3 rounded-md bg-[#6E79D6] hover:bg-[#7C86E0] text-white text-[13px] font-medium disabled:opacity-40">Save</button>
        {draft && <button onClick={() => setDraft(null)} className="h-8 px-3 rounded-md border border-[#25272C] text-[13px]">Cancel</button>}
      </div>
      {err && <div className="text-[12px] text-[#E5534B]">{err}</div>}
    </div>
  )
}
