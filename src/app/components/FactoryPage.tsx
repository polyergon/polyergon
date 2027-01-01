'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Task } from '@/lib/taskStore'
import type { LiveSessionInfo } from '@/hooks/useTerminal'
import type { Pipeline } from '@/lib/pipelines'
import { STAGES, workItems, isDone, type Stage, type StageState, type WorkItem } from '@/lib/factoryView'
import { shortPr } from '@/lib/pipelineView'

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

const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }

function Node({ s, big }: { s: Stage; big?: boolean }) {
  const size = big ? 'w-9 h-9 text-sm' : 'w-7 h-7 text-xs'
  return (
    <span className={`relative grid place-items-center rounded-full border-2 font-bold ${size} ${NODE[s.state]}`} title={`${s.label}: ${s.detail || s.state}`}>
      {s.state === 'active' && <span className="absolute inset-0 rounded-full border-2 border-blue-400 animate-ping opacity-40" />}
      {s.state === 'active' ? <span className="w-2 h-2 rounded-full bg-blue-300" /> : GLYPH[s.state]}
    </span>
  )
}

// One work item as a row of connected stage nodes
function Track({ w }: { w: WorkItem }) {
  return (
    <div className="grid grid-cols-7 items-start">
      {w.stages.map((s, i) => (
        <div key={s.id} className="relative flex flex-col items-center min-w-0">
          {i > 0 && <span className={`absolute top-3.5 right-1/2 w-full h-0.5 -z-0 ${LINE(s.state === 'done' ? 'done' : w.stages[i - 1].state === 'done' && s.state !== 'todo' && s.state !== 'skipped' ? 'done' : 'todo')}`} />}
          <span className="relative z-10"><Node s={s} /></span>
          {s.id === w.current.id && s.detail && s.state !== 'done'
            ? <span className={`mt-1.5 px-1 text-[11px] leading-tight text-center ${TEXT[s.state]} line-clamp-2`}>{s.detail}</span>
            : null}
        </div>
      ))}
    </div>
  )
}

export function FactoryPage({ orgId, folders, liveSessions, pipelines, demoTasks, onStart, onOpenSession, onReview, onAutomate, onAct }: {
  orgId: string
  folders: string[]
  liveSessions: LiveSessionInfo[]
  pipelines: Pipeline[]
  demoTasks?: Task[] // /demo only
  onStart: (t: Task) => void
  onOpenSession: (liveId: string) => void
  onReview: (liveId: string) => void
  onAutomate: (liveId: string) => void
  onAct: (pipelineId: string, liveId: string, prUrl: string | null) => void
}) {
  const [fetched, setTasks] = useState<Task[]>([])
  const tasks = demoTasks ?? fetched
  const [goal, setGoal] = useState('')
  const [cwd, setCwd] = useState(folders[0] ?? 'general')
  const [open, setOpen] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
  const stats: [string, number, string][] = [
    ['Needs you', needsYou.length, 'text-amber-300'],
    ['Agents working', active.filter(w => w.current.state === 'active').length, 'text-blue-300'],
    ['Not started', active.filter(w => w.current.id === 'build' && w.current.state === 'todo').length, 'text-gray-300'],
    ['Shipped this week', done.filter(w => w.updatedAt > week).length, 'text-emerald-300'],
  ]
  const atStage = (id: string) => active.filter(w => w.current.id === id).length
  const projects = Array.from(new Set(active.map(w => w.project)))

  async function start() {
    const title = goal.trim()
    if (!title) return
    const general = cwd === 'general'
    const r = await fetch('/api/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, details: '', cwd, worktree: !general, ship: !general, orgId: orgId === 'all' ? 'default' : orgId }) })
    if (!r.ok) { setError((await r.json().catch(() => ({}))).error ?? 'Could not start'); return }
    setGoal(''); setError(null); onStart(await r.json()); load()
  }

  // The one click that moves an item forward, if there is one
  function action(w: WorkItem): [string, () => void] | null {
    const lid = w.liveId
    if (!lid) return w.task ? ['Start', () => onStart(w.task!)] : null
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
        <div className="grid grid-cols-[minmax(220px,280px)_1fr_110px] gap-4 items-center px-3 py-2.5 cursor-pointer" onClick={() => setOpen(expanded ? null : w.id)}>
          <div className="min-w-0">
            <div className="text-sm text-gray-100 truncate" title={w.title}>{w.title}</div>
            <div className="text-[11px] text-gray-500 truncate">
              {w.task ? 'Task' : 'Session'} · started {ago(w.createdAt)} ago{w.pipeline?.prs.length ? ` · ${w.pipeline.prs.map(p => shortPr(p.url).split('/').at(-1)).join(', ')}` : ''}
            </div>
          </div>
          <Track w={w} />
          <div className="flex justify-end" onClick={e => e.stopPropagation()}>
            {act && <button onClick={act[1]} className={`text-xs px-2.5 py-1 rounded-md whitespace-nowrap ${w.current.state === 'needs-you' ? 'bg-amber-400 text-black hover:bg-amber-300 font-medium' : 'border border-gray-700 text-gray-300 hover:bg-gray-800'}`}>{act[0]}</button>}
          </div>
        </div>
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
      <header className="px-6 pt-5 pb-4 border-b border-gray-800/70">
        <div className="flex items-baseline gap-3">
          <h1 className="text-lg font-semibold">Factory</h1>
          <span className="text-xs text-gray-500">Say what to build. Watch it go from idea to merged PR.</span>
        </div>
        <div className="mt-3 flex gap-2">
          <input value={goal} onChange={e => setGoal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') start() }}
            placeholder="What should the factory build? e.g. Add retries to webhook delivery"
            className="flex-1 bg-gray-900 border border-gray-700 focus:border-blue-500 rounded-lg px-3 py-2 text-sm outline-none placeholder-gray-600" />
          <select value={cwd} onChange={e => setCwd(e.target.value)} className="bg-gray-900 border border-gray-700 rounded-lg px-2 text-sm max-w-[200px]" title="Repository">
            {folders.map(f => <option key={f} value={f}>{f.split('/').at(-1)}</option>)}
            <option value="general">No repo (just chat)</option>
          </select>
          <button onClick={start} disabled={!goal.trim()} className="px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-sm font-medium">Start</button>
        </div>
        {error && <div className="mt-2 text-xs text-red-400">{error}</div>}
        <div className="mt-4 grid grid-cols-4 gap-3">
          {stats.map(([label, n, tone]) => (
            <div key={label} className="rounded-lg border border-gray-800 bg-gray-900/50 px-3 py-2">
              <div className={`text-2xl font-semibold tabular-nums ${n ? tone : 'text-gray-600'}`}>{n}</div>
              <div className="text-xs text-gray-500">{label}</div>
            </div>
          ))}
        </div>
      </header>

      {needsYou.length > 0 && (
        <section className="px-6 pt-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-300/90 mb-2">Needs you · {needsYou.length}</h2>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {needsYou.map(w => {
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
          </div>
        </section>
      )}

      <section className="px-6 pt-5 pb-8 flex-1">
        <div className="sticky top-0 z-20 bg-gray-950/95 backdrop-blur grid grid-cols-[minmax(220px,280px)_1fr_110px] gap-4 px-3 py-2 border-b border-gray-800/70">
          <span className="text-xs text-gray-500">{active.length} in progress</span>
          <div className="grid grid-cols-7">
            {STAGES.map(([id, label]) => (
              <div key={id} className="text-center">
                <div className="text-[11px] font-medium text-gray-300">{label}</div>
                <div className={`text-[11px] tabular-nums ${atStage(id) ? 'text-blue-300' : 'text-gray-700'}`}>{atStage(id)}</div>
              </div>
            ))}
          </div>
          <span />
        </div>
        {!active.length && <div className="text-sm text-gray-500 px-3 py-10 text-center">Nothing in progress. Type what to build above, and it shows up here.</div>}
        {projects.map(p => {
          const list = active.filter(w => w.project === p)
          const shipped = done.filter(w => w.project === p).length
          return (
            <div key={p} className="mt-4">
              <div className="flex items-center gap-3 px-3 mb-1">
                <h3 className="text-sm font-semibold text-gray-200">{p}</h3>
                <span className="text-[11px] text-gray-500">{list.length} active{shipped ? ` · ${shipped} shipped` : ''}</span>
                <div className="flex-1 h-1 rounded bg-gray-800 overflow-hidden max-w-[200px]">
                  <div className="h-full bg-emerald-500/70" style={{ width: `${Math.round(100 * shipped / (shipped + list.length))}%` }} />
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
