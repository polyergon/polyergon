'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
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
import type { Decision } from '@/lib/factoryDecisions'

const NODE: Record<StageState, string> = {
  done: 'bg-emerald-500 border-emerald-400 text-emerald-950',
  active: 'bg-blue-500/20 border-blue-400 text-blue-200',
  'needs-you': 'bg-amber-400 border-amber-300 text-amber-950',
  failed: 'bg-red-500 border-red-400 text-white',
  todo: 'bg-gray-900 border-gray-700 text-gray-600',
  skipped: 'bg-transparent border-dashed border-gray-800 text-gray-700',
}
const GLYPH: Record<StageState, string> = { done: '✓', active: '', 'needs-you': '!', failed: '✕', todo: '', skipped: '–' }
const TEXT: Record<StageState, string> = { done: 'text-emerald-300', active: 'text-blue-300', 'needs-you': 'text-amber-300', failed: 'text-red-300', todo: 'text-gray-500', skipped: 'text-gray-600' }
const LINE = (a: StageState) => a === 'done' ? 'bg-emerald-500/70' : 'bg-gray-800'

type Filter = 'all' | 'needs-you' | 'queued' | 'building' | 'waiting' | 'stuck'
const STUCK_MS = 12 * 3600_000

const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }

function Node({ s, small }: { s: Stage; small?: boolean }) {
  const size = small ? 'w-5 h-5 text-[10px]' : 'w-7 h-7 text-xs'
  return (
    <span className={`relative grid place-items-center rounded-full border-2 font-bold ${size} ${NODE[s.state]}`} title={`${s.label}: ${s.detail || s.state}`}>
      {s.state === 'active' && <span className="absolute inset-0 rounded-full border-2 border-blue-400 animate-ping opacity-40" />}
      {s.state === 'active' ? <span className="w-2 h-2 rounded-full bg-blue-300" /> : GLYPH[s.state]}
    </span>
  )
}

// Connected stage nodes on the 7 stage columns; a PR lane starts at the PR column
function Track({ stages, current, small, bare }: { stages: Stage[]; current: Stage; small?: boolean; bare?: boolean }) {
  const skip = STAGES.length - stages.length
  return (
    <div className="grid grid-cols-7 items-start">
      {Array.from({ length: skip }, (_, i) => <span key={i} />)}
      {stages.map((s, i) => (
        <div key={s.id} className="relative flex flex-col items-center min-w-0">
          {i > 0 && <span className={`absolute ${small ? 'top-2.5' : 'top-3.5'} right-1/2 w-full h-0.5 ${LINE(s.state === 'done' || (stages[i - 1].state === 'done' && s.state !== 'todo' && s.state !== 'skipped') ? 'done' : 'todo')}`} />}
          <span className="relative z-10"><Node s={s} small={small} /></span>
          {!bare && s.id === current.id && s.detail && s.state !== 'done'
            ? <span className={`mt-1 px-1 text-[11px] leading-tight text-center ${TEXT[s.state]} line-clamp-2`}>{s.detail}</span>
            : null}
        </div>
      ))}
    </div>
  )
}

export function FactoryPage({ orgId, folders, liveSessions, pipelines, demoTasks, initialPanel, demoDecisions, initialInbox, onOpenSession, onReview, onAutomate, onAct }: {
  orgId: string
  folders: string[]
  liveSessions: LiveSessionInfo[]
  pipelines: Pipeline[]
  demoTasks?: Task[] // /demo only
  initialPanel?: 'pipeline' | 'sources' | null // /demo only
  demoDecisions?: { open: Decision[]; auto: Decision[] } // /demo only
  initialInbox?: boolean // /demo only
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
  const [open, setOpen] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [show, setShow] = useState<Filter>('all')
  const [stage, setStage] = useState<string | null>(null)
  const [repo, setRepo] = useState('')
  const [compactPick, setCompact] = useState<boolean | null>(null)
  const [cfg, setCfg] = useState<FactoryConfig | null>(null)
  const [fetchedDec, setDec] = useState<{ open: Decision[]; auto: Decision[] }>({ open: [], auto: [] })
  const dec = demoDecisions ?? fetchedDec
  const [inbox, setInbox] = useState(!!initialInbox)
  const loadDec = useCallback(() => { if (demoDecisions) return; fetch('/api/factory/decisions').then(r => r.json()).then(setDec).catch(() => {}) }, [demoDecisions])
  useEffect(() => { loadDec(); const t = setInterval(loadDec, 4000); return () => clearInterval(t) }, [loadDec])
  const loadCfg = useCallback(() => { fetch('/api/factory').then(r => r.json()).then(setCfg).catch(() => {}) }, [])
  useEffect(() => { loadCfg(); const t = setInterval(loadCfg, 15000); return () => clearInterval(t) }, [loadCfg])

  const load = useCallback(() => { if (demoTasks) return; fetch('/api/tasks').then(r => r.json()).then(setTasks).catch(() => {}) }, [demoTasks])
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t) }, [load])

  const inOrg = (id: string | null) => orgId === 'all' || (liveSessions.find(s => s.id === id)?.orgId ?? 'default') === orgId
  const items = useMemo(() => workItems(tasks.filter(t => orgId === 'all' || t.orgId === orgId), liveSessions, pipelines.filter(p => inOrg(p.liveId))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, liveSessions, pipelines, orgId])
  const active = items.filter(w => !isDone(w))
  const done = items.filter(isDone)
  const needsYou = active.filter(w => w.current.state === 'needs-you' || w.current.state === 'failed')
  const week = Date.now() - 7 * 86400_000
  const kind = (w: WorkItem): Filter => w.current.state === 'needs-you' || w.current.state === 'failed' ? 'needs-you'
    : w.task?.queued && !w.liveId ? 'queued'
    : w.current.state === 'active' && Date.now() - w.updatedAt > STUCK_MS ? 'stuck'
    : w.current.id === 'build' && w.current.state === 'active' ? 'building'
    : w.current.state === 'active' ? 'waiting' : 'all'
  const count = (f: Filter) => active.filter(w => kind(w) === f).length
  const max = cfg?.defaults.maxParallel ?? 10
  const limitAt = Math.min(...liveSessions.filter(s => s.limitResetAt && active.some(w => w.liveId === s.id)).map(s => s.limitResetAt!), Infinity)
  const compact = compactPick ?? active.length > 15
  const visible = active.filter(w =>
    (show === 'all' || kind(w) === show) && (!stage || w.current.id === stage) && (!repo || w.project === repo) &&
    (!q || `${w.title} ${w.epic ?? ''} ${w.lanes.map(l => l.label).join(' ')}`.toLowerCase().includes(q.toLowerCase())))
  const repos = Array.from(new Set(active.map(w => w.project))).sort()
  const asked = new Set(dec.open.map(d => d.liveId))
  const stepCards: StepCard[] = needsYou.filter(w => !(w.liveId && asked.has(w.liveId)) && !(w.current.id === 'build' && w.current.detail === 'Agent asks you something')).flatMap(w => {
    const a = action(w)
    return a ? [{ id: w.id, title: w.title, stage: w.current.label, detail: w.current.detail, since: w.updatedAt, label: a[0], act: a[1], open: w.liveId ? () => onOpenSession(w.liveId!) : undefined }] : []
  })
  const toDecide = dec.open.filter(d => d.status === 'open').length + stepCards.length
  const atStage = (id: string) => active.filter(w => w.current.id === id).length
  const groupOf = (w: WorkItem) => w.epic ?? w.project
  const groups = Array.from(new Set(visible.map(groupOf))).sort((a, b) => Number(!active.some(w => w.epic === a)) - Number(!active.some(w => w.epic === b)))
  const epics = Array.from(new Set(items.map(w => w.epic).filter(Boolean))) as string[]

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
    if (!lid) return w.task && !w.task.queued ? [w.task.error ? 'Retry' : 'Start', () => { fetch('/api/tasks', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: w.task!.id, queued: true }) }).then(load) }] : null
    const c = w.current
    const pr = w.pipeline?.prs.find(t => t.suggestion) ?? null
    if (w.pipeline && (pr || w.pipeline.suggestion) && c.state === 'needs-you') return [c.id === 'merge' ? 'Merge' : c.id === 'pr' ? 'Open PR' : 'Send fix', () => onAct(w.pipeline!.id, lid, pr?.url ?? null)]
    if (c.id === 'build' && c.detail === 'Check the changes') return ['Review changes', () => onReview(lid)]
    return ['Open session', () => onOpenSession(lid)]
  }

  const row = (w: WorkItem) => {
    const act = action(w)
    const expanded = open === w.id
    return (
      <div key={w.id} className={`rounded-lg border transition-colors ${expanded ? 'border-gray-700 bg-gray-900/70' : 'border-transparent hover:bg-gray-900/40'}`}>
        <div className={`grid grid-cols-[minmax(220px,280px)_1fr_110px] gap-4 items-center px-3 cursor-pointer ${compact && !expanded ? 'py-1' : 'py-2.5'}`} onClick={() => setOpen(expanded ? null : w.id)}>
          <div className="min-w-0">
            <div className="text-sm text-gray-100 truncate" title={`${w.title}\n${w.current.label}: ${w.current.detail}`}>{w.title}</div>
            <div className={`text-[11px] text-gray-500 truncate ${compact && !expanded ? 'hidden' : ''}`}>
              {w.stages[0].detail} · started {ago(w.createdAt)} ago{w.lanes.length === 1 ? ` · ${w.lanes[0].label}` : w.lanes.length > 1 ? ` · ${w.lanes.length} PRs` : ''}
            </div>
          </div>
          <Track stages={w.stages} current={w.current} small={compact && !expanded} bare={compact && !expanded} />
          <div className="flex justify-end" onClick={e => e.stopPropagation()}>
            {act && <button onClick={act[1]} className={`text-xs px-2.5 py-1 rounded-md whitespace-nowrap ${w.current.state === 'needs-you' ? 'bg-amber-400 text-black hover:bg-amber-300 font-medium' : 'border border-gray-700 text-gray-300 hover:bg-gray-800'}`}>{act[0]}</button>}
          </div>
        </div>
        {w.lanes.length > 1 && (!compact || expanded) && (
          <div className="pb-2 space-y-1.5">
            {w.lanes.map(l => (
              <div key={l.url} className="grid grid-cols-[minmax(220px,280px)_1fr_110px] gap-4 items-start px-3">
                <a href={l.url} target="_blank" rel="noreferrer" className="pl-4 border-l border-gray-700 text-[11px] truncate hover:underline" title={l.title}>
                  <span className="text-blue-300">{l.label}</span> <span className="text-gray-500">{l.title}</span>
                </a>
                <Track stages={l.stages} current={l.current} small />
                <span />
              </div>
            ))}
          </div>
        )}
        {expanded && (
          <div className="px-3 pb-3 grid grid-cols-[minmax(220px,280px)_1fr] gap-4 text-xs">
            <div className="space-y-1.5">
              {w.stages.map(s => (
                <div key={s.id} className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${NODE[s.state].split(' ')[0]}`} />
                  <span className="text-gray-400 w-20">{s.label}</span>
                  <span className={TEXT[s.state]}>{s.detail || (s.state === 'todo' ? 'Waiting' : s.state)}</span>
                </div>
              ))}
              <div className="flex gap-2 pt-2">
                {w.liveId && <button onClick={() => onOpenSession(w.liveId!)} className="px-2 py-1 rounded border border-gray-700 hover:bg-gray-800">Open session</button>}
                {w.liveId && <button onClick={() => onAutomate(w.liveId!)} className="px-2 py-1 rounded border border-gray-700 hover:bg-gray-800">Pipeline settings</button>}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-gray-500 mb-1.5">Timeline</div>
              {w.pipeline?.log.length
                ? <ol className="space-y-1 border-l border-gray-800 pl-3">
                    {w.pipeline.log.slice(-8).reverse().map((l, i) => (
                      <li key={i} className="text-gray-300 truncate"><span className="text-gray-600 tabular-nums mr-2">{new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>{l.text}</li>
                    ))}
                  </ol>
                : <div className="text-gray-600">Nothing yet. Steps show up here as the pipeline runs.</div>}
              {!!w.pipeline?.prs.length && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {w.pipeline.prs.map(p => <a key={p.url} href={p.url} target="_blank" rel="noreferrer" className="px-2 py-0.5 rounded bg-gray-800 text-blue-300 hover:underline">{shortPr(p.url)}</a>)}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col bg-gray-950 text-gray-100 overflow-y-auto">
      {inbox && <DecisionInbox decisions={dec.open} steps={stepCards} auto={dec.auto} demo={!!demoDecisions} onClose={() => setInbox(false)} onOpenSession={id => { setInbox(false); onOpenSession(id) }}
        onAnswer={async (id, body) => { await fetch('/api/factory/decisions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...body }) }); loadDec() }} />}
      <header className="px-6 pt-5 pb-4 border-b border-gray-800/70">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold">Factory</h1>
          <button onClick={() => setInbox(true)} className={`ml-auto order-last text-sm px-3 py-1.5 rounded-lg font-medium ${toDecide ? 'bg-amber-400 text-black hover:bg-amber-300' : 'border border-gray-700 text-gray-400'}`}>
            Decide · {toDecide}{dec.auto.length ? <span className="ml-2 text-xs opacity-70">{dec.auto.length} auto-answered</span> : null}
          </button>
          <span className="text-xs text-gray-500">Say what to build. Watch it go from idea to merged PR.</span>
        </div>
        <div className="mt-3 flex gap-2">
          <input value={goal} onChange={e => setGoal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') start() }}
            placeholder="What should the factory build? e.g. Add retries to webhook delivery"
            className="flex-1 bg-gray-900 border border-gray-700 focus:border-blue-500 rounded-lg px-3 py-2 text-sm outline-none placeholder-gray-600" />
          <input value={epic} onChange={e => setEpic(e.target.value)} list="factory-epics" placeholder="Epic (optional)" title="Tasks with the same epic are grouped together"
            className="w-44 bg-gray-900 border border-gray-700 focus:border-violet-500 rounded-lg px-3 text-sm outline-none placeholder-gray-600" />
          <datalist id="factory-epics">{epics.map(e => <option key={e} value={e} />)}</datalist>
          <select value={cwd} onChange={e => setCwd(e.target.value)} className="bg-gray-900 border border-gray-700 rounded-lg px-2 text-sm max-w-[200px]" title="Repository">
            {folders.map(f => <option key={f} value={f}>{f.split('/').at(-1)}</option>)}
            <option value="general">No repo (just chat)</option>
          </select>
          <button onClick={start} disabled={!goal.trim()} className="px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-sm font-medium">Start</button>
        </div>
        {error && <div className="mt-2 text-xs text-red-400">{error}</div>}
        <FactorySettings cfg={cfg} reload={loadCfg} folders={folders} orgId={orgId} initialPanel={initialPanel} />
        <div className="mt-4 flex flex-wrap items-stretch gap-2">
          <div className="rounded-lg border border-gray-800 bg-gray-900/50 px-3 py-2 min-w-[190px]">
            <div className="flex items-baseline gap-1"><span className="text-2xl font-semibold tabular-nums text-blue-300">{count('building')}</span><span className="text-sm text-gray-500">/ {max}</span></div>
            <div className="mt-1 flex gap-0.5">{Array.from({ length: max }, (_, i) => <span key={i} className={`h-1.5 flex-1 rounded-sm ${i < count('building') ? 'bg-blue-400' : 'bg-gray-800'}`} />)}</div>
            <div className="text-xs text-gray-500 mt-1">Building now</div>
          </div>
          {([['needs-you', 'Needs you', 'text-amber-300'], ['queued', 'In queue', 'text-gray-200'], ['waiting', 'Waiting on review / CI', 'text-violet-300'], ['stuck', 'Stuck (no progress 12h)', 'text-red-300']] as [Filter, string, string][]).map(([f, label, tone]) => (
            <button key={f} onClick={() => setShow(show === f ? 'all' : f)} className={`text-left rounded-lg border px-3 py-2 min-w-[130px] transition-colors ${show === f ? 'border-blue-500 bg-blue-950/30' : 'border-gray-800 bg-gray-900/50 hover:bg-gray-900'}`}>
              <div className={`text-2xl font-semibold tabular-nums ${count(f) ? tone : 'text-gray-600'}`}>{count(f)}</div>
              <div className="text-xs text-gray-500">{label}</div>
            </button>
          ))}
          <div className="rounded-lg border border-gray-800 bg-gray-900/50 px-3 py-2 min-w-[130px]">
            <div className={`text-2xl font-semibold tabular-nums ${done.filter(w => w.updatedAt > week).length ? 'text-emerald-300' : 'text-gray-600'}`}>{done.filter(w => w.updatedAt > week).length}</div>
            <div className="text-xs text-gray-500">Shipped this week</div>
          </div>
          {limitAt < Infinity && <div className="rounded-lg border border-amber-500/40 bg-amber-950/20 px-3 py-2 text-xs text-amber-200 self-center">Usage limit hit · continues at {new Date(limitAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>}
        </div>
      </header>

      {needsYou.length > 0 && (
        <section className="px-6 pt-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-300/90 mb-2">Needs you · {needsYou.length}</h2>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {[...needsYou].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, 8).map(w => {
              const act = action(w)
              return (
                <div key={w.id} className={`min-w-[250px] max-w-[280px] rounded-lg border p-3 ${w.current.state === 'failed' ? 'border-red-500/40 bg-red-950/20' : 'border-amber-400/40 bg-amber-950/20'}`}>
                  <div className="flex items-center gap-2"><Node s={w.current} /><span className="text-xs text-gray-400">{w.current.label}</span></div>
                  <div className="mt-2 text-sm truncate" title={w.title}>{w.title}</div>
                  <div className={`text-xs ${TEXT[w.current.state]}`}>{w.current.detail}</div>
                  {act && <button onClick={act[1]} className="mt-2 text-xs px-2.5 py-1 rounded-md bg-amber-400 text-black hover:bg-amber-300 font-medium">{act[0]}</button>}
                </div>
              )
            })}
            {needsYou.length > 8 && <button onClick={() => setShow('needs-you')} className="min-w-[120px] rounded-lg border border-amber-400/30 text-xs text-amber-200 hover:bg-amber-950/30">+{needsYou.length - 8} more</button>}
          </div>
        </section>
      )}

      <section className="px-6 pt-5 pb-8 flex-1">
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find by title, epic or PR" className="w-64 bg-gray-900 border border-gray-700 focus:border-blue-500 rounded-md px-2.5 py-1 text-sm outline-none placeholder-gray-600" />
          <select value={repo} onChange={e => setRepo(e.target.value)} className="bg-gray-900 border border-gray-700 rounded-md px-2 py-1 text-sm"><option value="">All repos</option>{repos.map(r => <option key={r}>{r}</option>)}</select>
          {(show !== 'all' || stage || repo || q) && <button onClick={() => { setShow('all'); setStage(null); setRepo(''); setQ('') }} className="text-xs px-2 py-1 rounded border border-gray-700 hover:bg-gray-800">Clear filters · showing {visible.length} of {active.length}</button>}
          <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-400"><input type="checkbox" checked={compact} onChange={e => setCompact(e.target.checked)} /> Compact</label>
        </div>
        <div className="sticky top-0 z-20 bg-gray-950/95 backdrop-blur grid grid-cols-[minmax(220px,280px)_1fr_110px] gap-4 px-3 py-2 border-b border-gray-800/70">
          <span className="text-xs text-gray-500">{visible.length === active.length ? `${active.length} in progress` : `${visible.length} of ${active.length}`}</span>
          <div className="grid grid-cols-7">
            {STAGES.map(([id, label]) => (
              <div key={id} onClick={() => setStage(stage === id ? null : id)} className={`text-center cursor-pointer rounded ${stage === id ? 'bg-blue-950/50 ring-1 ring-blue-500/50' : 'hover:bg-gray-900'}`} title="Show only items at this stage">
                <div className="text-[11px] font-medium text-gray-300">{label}</div>
                <div className={`text-[11px] tabular-nums ${atStage(id) ? 'text-blue-300' : 'text-gray-700'}`}>{atStage(id)}</div>
              </div>
            ))}
          </div>
          <span />
        </div>
        {!active.length && <div className="text-sm text-gray-500 px-3 py-10 text-center">Nothing in progress. Type what to build above, and it shows up here.</div>}
        {groups.map(g => {
          const list = visible.filter(w => groupOf(w) === g)
          const all = items.filter(w => groupOf(w) === g)
          const isEpic = list.some(w => w.epic === g)
          const lanes = all.flatMap(w => w.lanes)
          const merged = lanes.filter(l => l.stages.find(x => x.id === 'merge')?.state === 'done').length
          const shipped = all.length - list.length
          const pct = lanes.length ? merged / lanes.length : shipped / all.length
          const repos = Array.from(new Set(all.map(w => w.project)))
          return (
            <div key={g} className={`mt-4 ${isEpic ? 'rounded-xl border border-violet-500/25 bg-violet-950/10 pb-1' : ''}`}>
              <div className={`flex items-center gap-3 px-3 mb-1 ${isEpic ? 'pt-2.5' : ''}`}>
                {isEpic && <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">Epic</span>}
                <h3 className="text-sm font-semibold text-gray-200">{g}</h3>
                <span className="text-[11px] text-gray-500">
                  {all.length} pipeline{all.length === 1 ? '' : 's'} · {lanes.length} PR{lanes.length === 1 ? '' : 's'}{merged ? ` · ${merged} merged` : ''}{isEpic && repos.length > 1 ? ` · ${repos.join(', ')}` : ''}
                </span>
                <div className="flex-1 h-1 rounded bg-gray-800 overflow-hidden max-w-[200px]">
                  <div className="h-full bg-emerald-500/70" style={{ width: `${Math.round(100 * pct)}%` }} />
                </div>
              </div>
              {list.map(row)}
            </div>
          )
        })}
        {done.length > 0 && (
          <div className="mt-6">
            <button onClick={() => setShowDone(!showDone)} className="px-3 text-xs text-gray-500 hover:text-gray-300">{showDone ? '▾' : '▸'} Shipped · {done.length}</button>
            {showDone && <div className="opacity-70">{done.map(row)}</div>}
          </div>
        )}
      </section>
    </div>
  )
}

// Default pipeline + where work comes from
function FactorySettings({ cfg, reload: load, folders, orgId, initialPanel = null }: { cfg: FactoryConfig | null; reload: () => void; folders: string[]; orgId: string; initialPanel?: 'pipeline' | 'sources' | null }) {
  const [panel, setPanel] = useState<'pipeline' | 'sources' | null>(initialPanel)
  const [draft, setDraft] = useState<FactoryConfig['defaults'] | null>(null)
  const [chText, setChText] = useState(''), [ch, setCh] = useState<SlackChannel | null>(null)
  const [srcCwd, setSrcCwd] = useState(folders[0] ?? ''), [srcEpic, setSrcEpic] = useState('')
  const [err, setErr] = useState<string | null>(null)
  if (!cfg) return null
  const d = draft ?? cfg.defaults
  const call = async (method: string, body?: object, q = '') => {
    const r = await fetch('/api/factory' + q, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    if (!r.ok) { setErr((await r.json().catch(() => ({}))).error ?? 'Failed'); return false }
    setErr(null); load(); return true
  }
  const plan = shipPlan(d.auto, { channel: d.slackChannel?.name ?? null, maxRounds: d.maxRounds, postMerge: d.auto.postMerge })
  const running = cfg.sources.filter(s => s.status === 'running')
  const chip = 'text-xs px-2.5 py-1 rounded-md border transition-colors'
  const input = 'bg-gray-950 border border-gray-700 focus:border-blue-500 rounded-md px-2.5 py-1.5 text-sm outline-none placeholder-gray-600'
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
        <button onClick={() => setPanel(panel === 'pipeline' ? null : 'pipeline')} className={`${chip} ${panel === 'pipeline' ? 'border-blue-500 text-blue-200' : 'border-gray-700 hover:bg-gray-800'}`}>
          ⚙ Default pipeline: {AUTO_ROWS.filter(([k]) => d.auto[k]).length} of {AUTO_ROWS.length} steps automatic · {d.maxParallel} at once{d.slackChannel ? ` · #${d.slackChannel.name}` : ''}
        </button>
        <button onClick={() => setPanel(panel === 'sources' ? null : 'sources')} className={`${chip} ${panel === 'sources' ? 'border-blue-500 text-blue-200' : 'border-gray-700 hover:bg-gray-800'}`}>
          ⤵ Sources: typed{running.map(s => ` · #${s.channel.name}`).join('')}
        </button>
        <span className="text-gray-600">Linear: coming next</span>
      </div>
      {panel === 'pipeline' && (
        <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/60 p-4 grid grid-cols-[1fr_1fr] gap-6">
          <div className="space-y-3">
            <p className="text-xs text-gray-400">Every new Factory task runs this. Pick what happens on its own; the rest asks you.</p>
            <AutoPresets auto={d.auto} onPick={steps => setDraft({ ...d, auto: { ...d.auto, ...steps } })}>
              <div className="space-y-1.5 mt-2">
                {AUTO_ROWS.map(([k, label, hint]) => (
                  <label key={k} className="flex items-center gap-2 text-xs text-gray-300" title={hint}>
                    <input type="checkbox" checked={d.auto[k]} onChange={e => setDraft({ ...d, auto: { ...d.auto, [k]: e.target.checked } as AutoSteps })} /> {label}
                  </label>
                ))}
              </div>
            </AutoPresets>
            <div className="flex items-center gap-2 text-xs text-gray-300">
              <span>Post PRs for review in</span>
              <SlackChannelPicker value={d.slackChannel ? `#${d.slackChannel.name}` : ''} onChange={(v, c) => setDraft({ ...d, slackChannel: v.replace(/^#/, '').trim() ? { id: c?.id ?? '', name: v.replace(/^#/, '').trim() } : null })} className={`${input} w-48`} />
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-300" title="More at once uses more memory and reaches the Claude usage limit sooner">Build at most
              <input type="number" min={1} max={50} value={d.maxParallel} onChange={e => setDraft({ ...d, maxParallel: Number(e.target.value) })} className={`${input} w-16`} /> at once; the rest wait in the queue
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300" title="A separate agent answers low-risk questions (run tests, read files, the obvious technical choice). Production, deletes, secrets, messages to people, merges and product choices always come to you">
              <input type="checkbox" checked={d.supervisor} onChange={e => setDraft({ ...d, supervisor: e.target.checked })} /> Supervisor answers safe questions for me
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300" title="Attention cap: new work waits while this many items wait on you">Pause new work when
              <input type="number" min={1} max={100} value={d.maxWaiting} onChange={e => setDraft({ ...d, maxWaiting: Number(e.target.value) })} className={`${input} w-16`} /> items wait on me
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-300">Fix rounds per PR
              <input type="number" min={1} max={10} value={d.maxRounds} onChange={e => setDraft({ ...d, maxRounds: Number(e.target.value) })} className={`${input} w-16`} />
            </label>
            {d.auto.postMerge && <textarea value={d.postMergeChecks} onChange={e => setDraft({ ...d, postMergeChecks: e.target.value })} rows={2} placeholder="After merge, also verify… (optional)" className={`${input} w-full`} />}
            <div className="flex gap-2">
              <button disabled={!draft} onClick={async () => { if (await call('PUT', { defaults: d })) setDraft(null) }} className="text-xs px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40">Save</button>
              {draft && <button onClick={() => setDraft(null)} className="text-xs px-3 py-1.5 rounded-md border border-gray-700">Cancel</button>}
            </div>
          </div>
          <ol className="space-y-2">
            {['Agent builds it in its own branch', ...plan].map((l, i) => (
              <li key={l} className="flex items-start gap-2 text-xs text-gray-300">
                <span className="w-5 h-5 shrink-0 rounded-full bg-blue-500/20 text-blue-200 grid place-items-center text-[10px]">{i + 1}</span>{l}
              </li>
            ))}
          </ol>
        </div>
      )}
      {panel === 'sources' && (
        <div className="mt-3 rounded-xl border border-gray-800 bg-gray-900/60 p-4 space-y-3">
          <p className="text-xs text-gray-400">Watch a Slack channel: every new request there becomes a task and starts on its own. The bot replies in the thread.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <SlackChannelPicker value={chText} onChange={(v, c) => { setChText(v); setCh(c) }} className={`${input} w-48`} />
            <select value={srcCwd} onChange={e => setSrcCwd(e.target.value)} className={`${input} max-w-[200px]`}>{folders.map(f => <option key={f} value={f}>{f.split('/').at(-1)}</option>)}</select>
            <input value={srcEpic} onChange={e => setSrcEpic(e.target.value)} placeholder="Epic (optional)" className={`${input} w-40`} />
            <button disabled={!chText.replace(/^#/, '').trim() || !srcCwd} onClick={async () => { if (await call('POST', { channel: { id: ch?.id ?? '', name: chText.replace(/^#/, '').trim() }, cwd: srcCwd, epic: srcEpic, orgId: orgId === 'all' ? 'default' : orgId })) { setChText(''); setSrcEpic('') } }}
              className="text-xs px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40">+ Watch channel</button>
          </div>
          {cfg.sources.map(s => (
            <div key={s.id} className="flex items-center gap-3 text-xs">
              <span className={`w-2 h-2 rounded-full ${s.status === 'running' ? 'bg-emerald-400' : 'bg-gray-600'}`} />
              <span className="text-gray-200">#{s.channel.name}</span><span className="text-gray-500">→ {s.cwd.split('/').at(-1)}{s.epic ? ` · ${s.epic}` : ''}</span>
              <span className="text-gray-600">{s.lastRunAt ? `checked ${ago(s.lastRunAt)} ago` : 'first check soon'} · {s.seen.length} taken</span>
              {s.log.at(-1) && <span className="text-gray-500 truncate max-w-[320px]">{s.log.at(-1)!.text}</span>}
              <button onClick={() => call('PATCH', { id: s.id, status: s.status === 'running' ? 'stopped' : 'running' })} className="ml-auto px-2 py-0.5 rounded border border-gray-700 hover:bg-gray-800">{s.status === 'running' ? 'Stop' : 'Start'}</button>
              <button onClick={() => call('DELETE', undefined, `?id=${s.id}`)} className="px-2 py-0.5 rounded border border-gray-700 hover:bg-gray-800 text-gray-400">Remove</button>
            </div>
          ))}
          {err && <div className="text-xs text-red-400">{err}</div>}
        </div>
      )}
    </div>
  )
}
