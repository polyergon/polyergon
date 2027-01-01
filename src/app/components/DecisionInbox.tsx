'use client'
import { useEffect, useRef, useState } from 'react'
import type { Decision } from '@/lib/factoryDecisions'

// Inbox after Linear: two-line rows on the left, one decision at a time on the
// right with the supervisor's recommendation, answered from the keyboard.
// Ordered by risk, then by how long it has been blocked.
export interface StepCard { id: string; title: string; stage: string; detail: string; since: number; label: string; act: () => void; open?: () => void }
type Card = { type: 'question'; d: Decision } | { type: 'step'; s: StepCard } | { type: 'check'; d: Decision } // check: an auto-answer picked for you to verify

const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }
const KIND: Record<string, string> = { permission: 'Permission', plan: 'Plan approval', question: 'Question', turn: 'Agent is waiting' }
const keyOf = (c: Card) => c.type === 'step' ? c.s.id : c.d.id
const sinceOf = (c: Card) => c.type === 'step' ? c.s.since : c.type === 'check' ? c.d.answeredAt ?? c.d.at : c.d.at
const optLabel = (d: Decision) => d.options.find(o => o.n === d.answer)?.label ?? d.answer

export function DecisionInbox({ decisions, steps, auto, check, onAnswer, onOpenSession, onClose, demo }: {
  decisions: Decision[]
  steps: StepCard[]
  auto: Decision[] // answered by the supervisor, newest first
  check: Decision[] // a sample of those, for you to verify
  onAnswer: (id: string, body: { answer?: string; skip?: boolean; audit?: 'ok' | 'wrong' }) => Promise<void>
  onOpenSession: (liveId: string) => void
  onClose: () => void
  demo?: boolean
}) {
  const [tab, setTab] = useState<'inbox' | 'auto'>('inbox')
  const [i, setI] = useState(0)
  const [gone, setGone] = useState<Set<string>>(new Set()) // demo: answered locally
  const [text, setText] = useState('')
  const risk = (c: Card) => c.type === 'check' ? 3 : c.type === 'question' ? (c.d.advice?.risk === 'high' || c.d.kind === 'permission' ? 0 : 1) : c.s.label === 'Merge' ? 0 : 2
  const cards: Card[] = ([
    ...decisions.filter(d => d.status === 'open').map(d => ({ type: 'question' as const, d })),
    ...steps.map(s => ({ type: 'step' as const, s })),
    ...check.map(d => ({ type: 'check' as const, d })),
  ] as Card[]).filter(c => !gone.has(keyOf(c))).sort((a, b) => risk(a) - risk(b) || sinceOf(a) - sinceOf(b))
  const at = Math.max(0, Math.min(i, cards.length - 1))
  const c = cards[at]
  const thinking = decisions.filter(d => d.status === 'thinking').length

  // Answers apply at once on screen and are sent after 5s, so Z can take the last one back
  const pending = useRef<{ key: string; run: () => void; timer: ReturnType<typeof setTimeout> } | null>(null)
  const [undo, setUndo] = useState<string | null>(null)
  const flush = () => { const p = pending.current; if (!p) return; clearTimeout(p.timer); pending.current = null; setUndo(null); if (!demo) p.run() }
  function commit(card: Card, label: string, run: () => void) {
    flush()
    const key = keyOf(card)
    setGone(s => new Set(s).add(key)); setText('')
    pending.current = { key, run, timer: setTimeout(flush, 5000) }
    setUndo(label)
  }
  function undoLast() {
    const p = pending.current
    if (!p) return
    clearTimeout(p.timer); pending.current = null; setUndo(null)
    setGone(s => { const n = new Set(s); n.delete(p.key); return n })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { window.addEventListener('pagehide', flush); return () => { window.removeEventListener('pagehide', flush); flush() } }, [])

  function answer(body: { answer?: string; skip?: boolean }) {
    if (c?.type !== 'question') return
    const d = c.d
    commit(c, body.skip ? `Skipped: ${d.title}` : `Answered "${d.options.find(o => o.n === body.answer)?.label ?? body.answer}"`, () => onAnswer(d.id, body))
  }
  function audit(v: 'ok' | 'wrong') {
    if (c?.type !== 'check') return
    const d = c.d
    commit(c, v === 'ok' ? 'Marked as right' : 'Marked as wrong', () => onAnswer(d.id, { audit: v }))
  }
  function accept() {
    if (!c) return
    if (c.type === 'check') { audit('ok'); return }
    if (c.type === 'step') { commit(c, `${c.s.label}: ${c.s.title}`, c.s.act); return }
    const a = text.trim() || c.d.advice?.answer
    if (a) answer({ answer: a })
  }
  const open = () => { if (c) c.type === 'step' ? c.s.open?.() : onOpenSession(c.d.liveId) }

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if ((tag === 'TEXTAREA' || tag === 'INPUT') && e.key !== 'Escape' && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(at + 1, cards.length - 1)) }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(at - 1, 0)) }
      else if (e.key === 'Enter' || e.key === 'y') { e.preventDefault(); accept() }
      else if (e.key === 'w' && c?.type === 'check') audit('wrong')
      else if (e.key === 's') { if (c?.type === 'question') answer({ skip: true }); else setI(at + 1) }
      else if (e.key === 'o') open()
      else if (e.key === 'z') undoLast()
      else if (/^[1-9]$/.test(e.key) && c?.type === 'question' && c.d.options.some(o => o.n === e.key)) answer({ answer: e.key })
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  const kbd = 'ml-1.5 px-1 rounded border border-white/15 text-[10px] font-mono opacity-70'
  const pill = (on: boolean) => `h-7 px-2.5 rounded-full text-[12px] ${on ? 'bg-[#1C1E22] text-[#E6E7E9]' : 'text-[#9A9DA5] hover:text-[#E6E7E9]'}`
  return (
    <div className="flex-1 min-h-0 flex">
      <div className="w-[360px] shrink-0 border-r border-[#1C1E22] flex flex-col">
        <div className="h-12 px-4 flex items-center gap-1 border-b border-[#1C1E22]">
          <button onClick={() => setTab('inbox')} className={pill(tab === 'inbox')}>To decide <span className="tabular-nums text-[#63666E]">{cards.length}</span></button>
          <button onClick={() => setTab('auto')} className={pill(tab === 'auto')}>Auto-answered <span className="tabular-nums text-[#63666E]">{auto.length}</span></button>
        </div>
        {thinking > 0 && <div className="px-4 py-2 text-[12px] text-[#5B9DF0] border-b border-[#1C1E22]">Supervisor is reading {thinking} more</div>}
        <div className="flex-1 overflow-y-auto">
          {tab === 'inbox' && cards.map((x, n) => {
            const hi = risk(x) === 0
            return (
              <button key={keyOf(x)} onClick={() => setI(n)}
                className={`w-full text-left flex gap-3 px-4 py-2.5 border-b border-[#1A1C1F] ${n === at ? 'bg-[#1C1E22]' : 'hover:bg-[#151619]'}`}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-[#E6E7E9]">{x.type === 'step' ? x.s.title : x.d.title}</div>
                  <div className="truncate text-[12px] text-[#9A9DA5]">{x.type === 'step' ? `${x.s.stage}: ${x.s.detail}` : x.type === 'check' ? `Supervisor answered: ${optLabel(x.d)}` : `${KIND[x.d.kind]}: ${x.d.question.split('\n').filter(Boolean).at(-1) ?? ''}`}</div>
                </div>
                <div className="shrink-0 flex flex-col items-end gap-1">
                  <span className={`text-[11px] ${hi ? 'text-[#E5534B]' : x.type === 'check' ? 'text-[#8F98E8]' : 'text-[#E2B340]'}`}>{hi ? 'High impact' : x.type === 'step' ? x.s.label : x.type === 'check' ? 'Check' : 'Answer'}</span>
                  <span className="text-[11px] tabular-nums text-[#63666E]">{ago(sinceOf(x))}</span>
                </div>
              </button>
            )
          })}
          {tab === 'inbox' && !cards.length && <div className="p-6 text-[12px] text-[#63666E]">Empty.</div>}
          {tab === 'auto' && (auto.length ? auto.map(d => (
            <div key={d.id} className="px-4 py-2.5 border-b border-[#1A1C1F]">
              <div className="flex gap-2 text-[13px]"><span className="truncate text-[#E6E7E9]">{d.title}</span><span className="ml-auto shrink-0 text-[11px] tabular-nums text-[#63666E]">{ago(d.answeredAt ?? d.at)}</span></div>
              <div className="truncate text-[12px] text-[#9A9DA5]" title={d.question}>{d.question.split('\n').filter(Boolean).at(-1)}</div>
              <div className="text-[12px] text-[#4CB782]">Answered: {d.options.find(o => o.n === d.answer)?.label ?? d.answer}</div>
              {d.advice?.why && <div className="text-[11px] text-[#63666E]">{d.advice.why}</div>}
            </div>
          )) : <div className="p-6 text-[12px] text-[#63666E]">Safe questions the supervisor answers show up here, so you can check them.</div>)}
        </div>
      </div>

      <div className="relative flex-1 min-w-0 overflow-y-auto">
        {undo && (
          <div role="status" className="absolute bottom-5 left-8 z-10 flex items-center gap-3 h-10 pl-4 pr-2 rounded-lg bg-[#1C1E22] border border-[#34363C] shadow-2xl text-[13px] factory-rise-plain">
            <span className="max-w-[420px] truncate">{undo}</span>
            <button onClick={undoLast} className="h-7 px-2.5 rounded-md text-[#8F98E8] hover:bg-[#25272C]">Undo<span className={kbd}>Z</span></button>
          </div>
        )}
        {!c ? (
          <div className="h-full grid place-items-center text-center">
            <div>
              <div className="text-[15px] text-[#E6E7E9]">Nothing needs you</div>
              <div className="mt-1 text-[13px] text-[#9A9DA5]">{auto.length ? `The supervisor answered ${auto.length} on its own.` : 'New questions land here.'}</div>
              <button onClick={onClose} className="mt-4 h-8 px-3 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[13px]">View all work</button>
            </div>
          </div>
        ) : (
          <div className="max-w-[760px] px-8 py-6 space-y-5">
            <div className="flex items-center gap-3 text-[12px]">
              <span className={risk(c) === 0 ? 'text-[#E5534B]' : c.type === 'check' ? 'text-[#8F98E8]' : 'text-[#E2B340]'}>{risk(c) === 0 ? 'High impact' : c.type === 'check' ? 'Spot check' : 'Needs your call'}</span>
              <span className="text-[#9A9DA5]">{c.type === 'step' ? c.s.stage : KIND[c.d.kind]}</span>
              <span className="text-[#63666E]">{c.type === 'check' ? `Answered ${ago(sinceOf(c))} ago` : `Blocked ${ago(sinceOf(c))}`}</span>
              <span className="ml-auto tabular-nums text-[#63666E]">{at + 1} of {cards.length}</span>
            </div>
            <h2 className="text-[20px] font-medium leading-snug text-[#E6E7E9]">{c.type === 'step' ? c.s.title : c.d.title}</h2>

            {c.type === 'check' ? (
              <>
                <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#151619] border border-[#25272C] p-3 text-[12px] leading-relaxed text-[#C9CBD0] font-mono">{c.d.question}</pre>
                <div className="border-l-2 border-[#6E79D6] pl-3 text-[13px]">
                  <div className="text-[#E6E7E9]">The supervisor answered: {optLabel(c.d)}</div>
                  {c.d.advice?.why && <div className="text-[12px] text-[#9A9DA5] mt-0.5">{c.d.advice.why}</div>}
                </div>
                <p className="text-[12px] text-[#63666E]">It answered this on its own. Would you have answered the same? Your call counts toward its agreement rate.</p>
              </>
            ) : c.type === 'question' ? (
              <>
                <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#151619] border border-[#25272C] p-3 text-[12px] leading-relaxed text-[#C9CBD0] font-mono">{c.d.question}</pre>
                {c.d.options.length > 0 && (
                  <div className="grid gap-1.5">
                    {c.d.options.map(o => {
                      const rec = c.d.advice?.answer === o.n
                      return (
                        <button key={o.n} onClick={() => answer({ answer: o.n })}
                          className={`flex items-center gap-3 h-10 px-3 rounded-lg border text-left text-[13px] active:scale-[0.99] ${rec ? 'border-[#6E79D6] bg-[#6E79D6]/10' : 'border-[#25272C] hover:bg-[#151619]'}`}>
                          <span className="w-5 h-5 grid place-items-center rounded border border-[#34363C] text-[11px] font-mono text-[#9A9DA5]">{o.n}</span>
                          <span className="text-[#E6E7E9]">{o.label}</span>
                          {rec && <span className="ml-auto text-[11px] text-[#8F98E8]">Recommended</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
                {c.d.advice && c.d.advice.action !== 'none' && (
                  <div className="border-l-2 border-[#6E79D6] pl-3 text-[13px]">
                    <div className="text-[#E6E7E9]">Supervisor recommends: {c.d.options.find(o => o.n === c.d.advice!.answer)?.label ?? c.d.advice.answer}</div>
                    <div className="text-[12px] text-[#9A9DA5] mt-0.5">{c.d.advice.why}</div>
                  </div>
                )}
                <div>
                  <label htmlFor="own-answer" className="block text-[11px] text-[#63666E] mb-1.5">Your own answer</label>
                  <textarea id="own-answer" value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Type it, then ⌘Enter"
                    className="w-full bg-[#151619] border border-[#25272C] focus:border-[#6E79D6] rounded-lg px-3 py-2 text-[13px] outline-none placeholder-[#63666E]" />
                </div>
              </>
            ) : (
              <div className="rounded-lg bg-[#151619] border border-[#25272C] p-3 text-[13px] text-[#E2B340]">{c.s.detail}</div>
            )}

            <div className="flex items-center gap-2">
              {c.type === 'check' ? (<>
                <button onClick={() => audit('ok')} className="h-8 px-3 rounded-md bg-[#6E79D6] hover:bg-[#7C86E0] text-white text-[13px] font-medium active:scale-[0.98]">Looks right<span className={kbd}>↵</span></button>
                <button onClick={() => audit('wrong')} className="h-8 px-3 rounded-md border border-[#E5534B]/50 text-[#F0A29D] hover:bg-[#E5534B]/10 text-[13px]">Wrong<span className={kbd}>W</span></button>
                <button onClick={open} className="h-8 px-3 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[13px]">Open session<span className={kbd}>O</span></button>
              </>) : (<>
              <button onClick={accept} disabled={c.type === 'question' && !text.trim() && !c.d.advice?.answer}
                className="h-8 px-3 rounded-md bg-[#6E79D6] hover:bg-[#7C86E0] disabled:opacity-40 text-white text-[13px] font-medium active:scale-[0.98]">
                {c.type === 'step' ? c.s.label : text.trim() ? 'Send answer' : 'Accept'}<span className={kbd}>↵</span>
              </button>
              <button onClick={() => c.type === 'question' ? answer({ skip: true }) : setI(at + 1)} className="h-8 px-3 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[13px]">Skip<span className={kbd}>S</span></button>
              <button onClick={open} className="h-8 px-3 rounded-md border border-[#25272C] hover:bg-[#1C1E22] text-[13px]">Open session<span className={kbd}>O</span></button>
              </>)}
              <span className="ml-auto text-[11px] text-[#63666E]">J/K to move, 1-9 to pick, Z to undo, Esc to leave</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
