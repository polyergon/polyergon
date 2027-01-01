import { NextRequest, NextResponse } from 'next/server'
import { listDecisions, updateDecision, agreement, sameAnswer } from '@/lib/factoryDecisions'

export const dynamic = 'force-dynamic'

// Open cards, auto-answers picked for you to check, the latest auto-answers, and how
// often the supervisor's recommendation matched yours (shadow mode)
export async function GET() {
  const all = listDecisions()
  return NextResponse.json({
    open: all.filter(d => d.status === 'open' || d.status === 'thinking'),
    check: all.filter(d => d.status === 'auto' && d.audit && !d.audited),
    auto: all.filter(d => d.status === 'auto').slice(-50).reverse(),
    stats: agreement(all),
  })
}

// POST { id, answer } | { id, skip: true } | { id, audit: 'ok' | 'wrong' }
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null)
  if (!b?.id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  if (b.audit === 'ok' || b.audit === 'wrong') {
    const d = updateDecision(b.id, { audited: true, agreed: b.audit === 'ok' })
    return d ? NextResponse.json(d) : NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const answer = typeof b.answer === 'string' ? b.answer.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim().slice(0, 4000) : ''
  if (!b.skip && !answer) return NextResponse.json({ error: 'Empty answer' }, { status: 400 })
  const rec = listDecisions().find(d => d.id === b.id)?.advice
  const agreed = !b.skip && rec && rec.action !== 'none' && rec.answer ? sameAnswer(answer, rec.answer) : undefined
  const d = updateDecision(b.id, b.skip ? { status: 'skipped', answeredAt: Date.now() } : { status: 'answered', answer, delivered: false, answeredAt: Date.now(), agreed })
  return d ? NextResponse.json(d) : NextResponse.json({ error: 'Not found' }, { status: 404 })
}
