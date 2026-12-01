'use client'
import { useEffect, useState } from 'react'
import type { ScreenQuestion, DecisionKind } from '@/lib/screenQuestion'

interface PeekItem { id: string; status: string; since: number; activity: string | null; question: ScreenQuestion | null; kind: DecisionKind | null }

const KIND: Record<DecisionKind, { label: string; tone: string; rank: number }> = {
  permission: { label: 'Permission', tone: 'bg-amber-500/15 text-amber-300 border-amber-500/40', rank: 0 },
  plan: { label: 'Plan to approve', tone: 'bg-violet-500/15 text-violet-300 border-violet-500/40', rank: 1 },
  question: { label: 'Question', tone: 'bg-blue-500/15 text-blue-300 border-blue-500/40', rank: 2 },
  turn: { label: 'Your turn', tone: 'bg-gray-500/15 text-gray-300 border-gray-600', rank: 3 },
}

function ago(ms: number) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60_000))
  return m < 1 ? 'just now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`
}

// Every running agent at a glance: what needs your decision first, then who is working on what.
export function AgentsView({ ws, ids, nameOf, folderOf, onOpen, onReply }: {
  ws: WebSocket | null
  ids: string[] // sessions in the active org
  nameOf: (id: string) => string
  folderOf: (id: string) => string
  onOpen: (id: string) => void
  onReply: (id: string, text: string) => void
}) {
  const [items, setItems] = useState<PeekItem[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [sent, setSent] = useState<Record<string, number>>({}) // answered just now: hide until the screen moves on

  useEffect(() => {
    if (!ws) return
    const on = (e: MessageEvent) => { try { const m = JSON.parse(e.data); if (m.type === 'peek') setItems(m.items) } catch { /* not JSON */ } }
    const peek = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'peek' })) }
    ws.addEventListener('message', on)
    peek()
    const t = setInterval(peek, 2000)
    return () => { clearInterval(t); ws.removeEventListener('message', on) }
  }, [ws])

  const answered = (id: string) => setSent(s => ({ ...s, [id]: Date.now() }))
  const fresh = (it: PeekItem) => !sent[it.id] || Date.now() - sent[it.id] > 6000
  const mine = (items ?? []).filter(i => ids.includes(i.id))
  const decisions = mine.filter(i => i.status === 'waiting' && fresh(i))
    .sort((a, b) => KIND[a.kind!].rank - KIND[b.kind!].rank || a.since - b.since)
  const working = mine.filter(i => i.status === 'thinking')

  // Same permission prompt in several sessions: one click says Yes to all of them.
  // Only when option 1 is a plain "Yes", so a click never picks something else.
  const sameAs = (it: PeekItem) => it.kind === 'permission' && /^yes\b/i.test(it.question?.options[0]?.label ?? '')
    ? decisions.filter(d => d.kind === 'permission' && d.question?.text === it.question?.text && /^yes\b/i.test(d.question?.options[0]?.label ?? '')) : []
  function pick(id: string, n: string) { ws?.send(JSON.stringify({ type: 'answer-menu', sessionId: id, n })); answered(id) }
  function reply(id: string) {
    const text = drafts[id]?.trim()
    if (!text) return
    onReply(id, text); setDrafts(d => ({ ...d, [id]: '' })); answered(id)
  }

  return (
    <div className="absolute inset-0 overflow-y-auto bg-gray-950 px-6 py-5">
      <div className="flex items-baseline gap-3 mb-5">
        <h1 className="text-lg font-semibold text-white">Agents</h1>
        <span className="text-xs text-gray-500">{items === null ? 'Loading…' : `${decisions.length} need you · ${working.length} working`}</span>
      </div>

      <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-400 mb-2">Needs you</h2>
      {items !== null && decisions.length === 0 && <p className="text-sm text-gray-500 mb-6">Nothing to decide right now.</p>}
      <div className="grid gap-3 mb-8 [grid-template-columns:repeat(auto-fill,minmax(340px,1fr))]">
        {decisions.map(it => {
          const k = KIND[it.kind!]
          return (
            <div key={it.id} className="rounded-xl border border-gray-800 bg-gray-900/60 p-4 flex flex-col gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`text-[11px] px-2 py-0.5 rounded-full border ${k.tone}`}>{k.label}</span>
                <button onClick={() => onOpen(it.id)} className="text-sm font-medium text-gray-100 truncate hover:underline" title="Open the session">{nameOf(it.id)}</button>
                <span className="ml-auto text-[11px] text-gray-500 whitespace-nowrap">{ago(it.since)}</span>
              </div>
              <p className="text-[11px] text-gray-500 -mt-2 truncate">{folderOf(it.id)}</p>
              {it.question
                ? <p dir="auto" className="text-sm text-gray-200 whitespace-pre-wrap break-words line-clamp-6">{it.question.text || 'Pick an option'}</p>
                : it.activity && <p dir="auto" className="text-sm text-gray-400 break-words line-clamp-3">{it.activity}</p>}
              {it.question && (
                <div className="flex flex-col gap-1.5">
                  {it.question.options.map(o => (
                    <button key={o.n} onClick={() => pick(it.id, o.n)} dir="auto"
                      className={`text-left text-sm px-3 py-1.5 rounded border ${o.n === '1' ? 'border-emerald-600/60 bg-emerald-900/20 text-emerald-100 hover:bg-emerald-900/40' : 'border-gray-700 bg-gray-900 text-gray-200 hover:bg-gray-800'}`}>
                      <span className="text-gray-500 mr-2">{o.n}.</span>{o.label}
                    </button>
                  ))}
                </div>
              )}
              {sameAs(it).length > 1 && (
                <button onClick={() => sameAs(it).forEach(d => pick(d.id, '1'))}
                  className="text-sm px-3 py-1.5 rounded border border-amber-500/50 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20">
                  Yes to all {sameAs(it).length} sessions asking this
                </button>
              )}
              {it.kind !== 'permission' && (
                <div className="flex gap-2">
                  <input value={drafts[it.id] ?? ''} onChange={e => setDrafts(d => ({ ...d, [it.id]: e.target.value }))}
                    onKeyDown={e => { if (e.key === 'Enter') reply(it.id) }} dir="auto"
                    placeholder={it.question ? 'Or type an answer…' : 'Reply to this session…'}
                    className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded border border-gray-700 bg-gray-950 text-gray-100 placeholder:text-gray-600 focus:outline-none focus:border-blue-500" />
                  <button onClick={() => reply(it.id)} className="text-sm px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-500">Send</button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <h2 className="text-xs font-semibold uppercase tracking-wide text-blue-400 mb-2">Working</h2>
      {items !== null && working.length === 0 && <p className="text-sm text-gray-500">No agent is working right now.</p>}
      <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
        {working.map(it => (
          <button key={it.id} onClick={() => onOpen(it.id)} className="text-left rounded-lg border border-gray-800 bg-gray-900/40 hover:bg-gray-900 px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse flex-shrink-0" />
              <span className="text-sm text-gray-100 truncate">{nameOf(it.id)}</span>
            </div>
            <p className="text-xs text-gray-400 mt-1 truncate">{it.activity ?? 'Thinking…'}</p>
            <p className="text-[11px] text-gray-600 mt-0.5 truncate">{folderOf(it.id)}</p>
          </button>
        ))}
      </div>
    </div>
  )
}
