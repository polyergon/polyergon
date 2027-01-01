'use client'
import { useEffect, useState } from 'react'
import type { Decision } from '@/lib/factoryDecisions'

// One card at a time: what's asked, the supervisor's recommendation and why, and
// the one key that answers it. Ordered by risk, then by how long it's been blocked.
export interface StepCard { id: string; title: string; stage: string; detail: string; since: number; label: string; act: () => void; open?: () => void }
type Card = { type: 'question'; d: Decision } | { type: 'step'; s: StepCard }

const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }
const KIND: Record<string, string> = { permission: 'Permission', plan: 'Plan approval', question: 'Question', turn: 'Agent is waiting' }

export function DecisionInbox({ decisions, steps, auto, onAnswer, onOpenSession, onClose, demo }: {
  decisions: Decision[]
  steps: StepCard[]
  auto: Decision[] // answered by the supervisor, newest first
  onAnswer: (id: string, body: { answer?: string; skip?: boolean }) => Promise<void>
  onOpenSession: (liveId: string) => void
  onClose: () => void
  demo?: boolean
}) {
  const [tab, setTab] = useState<'inbox' | 'auto'>('inbox')
  const [i, setI] = useState(0)
  const [text, setText] = useState('')
  const risk = (c: Card) => c.type === 'question' ? (c.d.advice?.risk === 'high' || c.d.kind === 'permission' ? 0 : 1) : c.s.label === 'Merge' ? 0 : 2
  const cards: Card[] = [
    ...decisions.filter(d => d.status === 'open').map(d => ({ type: 'question' as const, d })),
    ...steps.map(s => ({ type: 'step' as const, s })),
  ].sort((a, b) => risk(a) - risk(b) || (a.type === 'question' ? a.d.at : a.s.since) - (b.type === 'question' ? b.d.at : b.s.since))
  const c = cards[Math.min(i, cards.length - 1)]
  const thinking = decisions.filter(d => d.status === 'thinking').length

  async function answer(body: { answer?: string; skip?: boolean }) {
    if (c?.type !== 'question') return
    if (!demo) await onAnswer(c.d.id, body)
    setText('')
    if (demo) setI(x => x + 1)
  }
  function accept() {
    if (!c) return
    if (c.type === 'step') { c.s.act(); if (demo) setI(x => x + 1); return }
    const a = text.trim() || c.d.advice?.answer
    if (a) answer({ answer: a })
  }

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'TEXTAREA' && e.key !== 'Escape' && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'j' || e.key === 'ArrowRight') setI(x => Math.min(x + 1, cards.length - 1))
      else if (e.key === 'k' || e.key === 'ArrowLeft') setI(x => Math.max(x - 1, 0))
      else if (e.key === 'Enter' || e.key === 'y') { e.preventDefault(); accept() }
      else if (e.key === 's') { if (c?.type === 'question') answer({ skip: true }); else setI(x => x + 1) }
      else if (e.key === 'o' && c) { c.type === 'question' ? onOpenSession(c.d.liveId) : c.s.open?.() }
      else if (/^[1-9]$/.test(e.key) && c?.type === 'question' && c.d.options.some(o => o.n === e.key)) answer({ answer: e.key })
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  const kbd = 'px-1.5 py-0.5 rounded bg-gray-800 border border-gray-700 text-[10px] text-gray-300 font-mono'
  return (
    <div className="fixed inset-0 z-50 bg-black/70 grid place-items-center p-6" onClick={onClose}>
      <div className="w-full max-w-3xl rounded-2xl border border-gray-700 bg-gray-950 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-3 px-5 py-3 border-b border-gray-800">
          <button onClick={() => setTab('inbox')} className={`text-sm font-semibold ${tab === 'inbox' ? 'text-white' : 'text-gray-500'}`}>Decide · {cards.length}</button>
          <button onClick={() => setTab('auto')} className={`text-sm ${tab === 'auto' ? 'text-white font-semibold' : 'text-gray-500'}`}>Answered by the supervisor · {auto.length}</button>
          {thinking > 0 && <span className="text-xs text-blue-300">Supervisor is looking at {thinking} more…</span>}
          <button onClick={onClose} className="ml-auto text-gray-500 hover:text-gray-200">✕</button>
        </div>

        {tab === 'auto' ? (
          <div className="max-h-[70vh] overflow-y-auto divide-y divide-gray-800">
            {!auto.length && <div className="p-8 text-center text-sm text-gray-500">Nothing yet. Safe questions the supervisor answers show up here, so you can check them.</div>}
            {auto.map(d => (
              <div key={d.id} className="px-5 py-3 text-sm">
                <div className="flex items-center gap-2 text-xs text-gray-500"><span>{d.title}</span><span>· {ago(d.answeredAt ?? d.at)} ago</span></div>
                <div className="text-gray-300 truncate" title={d.question}>{d.question.split('\n').at(-1)}</div>
                <div className="text-emerald-300">→ {d.options.find(o => o.n === d.answer)?.label ?? d.answer}</div>
                {d.advice?.why && <div className="text-xs text-gray-500">{d.advice.why}</div>}
              </div>
            ))}
          </div>
        ) : !c ? (
          <div className="p-12 text-center">
            <div className="text-3xl">✓</div>
            <div className="mt-2 text-gray-300">Nothing needs you.</div>
            <div className="text-sm text-gray-500">{auto.length ? `The supervisor answered ${auto.length} on its own.` : 'New questions land here.'}</div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-xs">
              <span className={`px-2 py-0.5 rounded font-semibold ${risk(c) === 0 ? 'bg-red-500/20 text-red-300' : 'bg-amber-400/20 text-amber-300'}`}>{risk(c) === 0 ? 'High impact' : 'Needs your call'}</span>
              <span className="text-gray-400">{c.type === 'question' ? KIND[c.d.kind] : c.s.stage}</span>
              <span className="text-gray-600">· blocked {ago(c.type === 'question' ? c.d.at : c.s.since)}</span>
              <span className="ml-auto text-gray-500">{Math.min(i, cards.length - 1) + 1} of {cards.length}</span>
            </div>
            <h2 className="text-lg font-semibold text-gray-100">{c.type === 'question' ? c.d.title : c.s.title}</h2>

            {c.type === 'question' ? (
              <>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-900 border border-gray-800 p-3 text-xs text-gray-300 font-mono">{c.d.question}</pre>
                {c.d.options.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {c.d.options.map(o => (
                      <button key={o.n} onClick={() => answer({ answer: o.n })}
                        className={`text-sm px-3 py-1.5 rounded-lg border ${c.d.advice?.answer === o.n ? 'border-emerald-500 bg-emerald-950/40 text-emerald-200' : 'border-gray-700 hover:bg-gray-800 text-gray-200'}`}>
                        <span className="text-gray-500 mr-1.5 font-mono">{o.n}</span>{o.label}
                      </button>
                    ))}
                  </div>
                )}
                {c.d.advice && c.d.advice.action !== 'none' && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-sm">
                    <div className="text-xs text-emerald-300/80 mb-1">Supervisor recommends</div>
                    <div className="text-emerald-100">{c.d.options.find(o => o.n === c.d.advice!.answer)?.label ?? c.d.advice.answer}</div>
                    <div className="text-xs text-gray-400 mt-1">{c.d.advice.why}</div>
                  </div>
                )}
                <textarea value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Or write your own answer (⌘Enter to send)"
                  className="w-full bg-gray-900 border border-gray-700 focus:border-blue-500 rounded-lg px-3 py-2 text-sm outline-none placeholder-gray-600" />
              </>
            ) : (
              <div className="rounded-lg bg-gray-900 border border-gray-800 p-3 text-sm text-amber-200">{c.s.detail}</div>
            )}

            <div className="flex items-center gap-2">
              <button onClick={accept} disabled={c.type === 'question' && !text.trim() && !c.d.advice?.answer}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-sm font-medium">
                {c.type === 'step' ? c.s.label : text.trim() ? 'Send my answer' : 'Accept recommendation'} <span className={kbd}>↵</span>
              </button>
              <button onClick={() => c.type === 'question' ? answer({ skip: true }) : setI(x => x + 1)} className="px-3 py-2 rounded-lg border border-gray-700 hover:bg-gray-800 text-sm">Skip <span className={kbd}>S</span></button>
              <button onClick={() => c.type === 'question' ? onOpenSession(c.d.liveId) : c.s.open?.()} className="px-3 py-2 rounded-lg border border-gray-700 hover:bg-gray-800 text-sm">Open session <span className={kbd}>O</span></button>
              <span className="ml-auto text-[11px] text-gray-600"><span className={kbd}>1-9</span> pick · <span className={kbd}>J</span>/<span className={kbd}>K</span> next/prev · <span className={kbd}>Esc</span></span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
