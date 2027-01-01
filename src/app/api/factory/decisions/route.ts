import { NextRequest, NextResponse } from 'next/server'
import { listDecisions, updateDecision } from '@/lib/factoryDecisions'

export const dynamic = 'force-dynamic'

// Open cards first, then the latest the supervisor answered (for the audit list)
export async function GET() {
  const all = listDecisions()
  return NextResponse.json({ open: all.filter(d => d.status === 'open' || d.status === 'thinking'), auto: all.filter(d => d.status === 'auto').slice(-50).reverse() })
}

// POST { id, answer } or { id, skip: true }: the server sends the answer to the session
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null)
  if (!b?.id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const answer = typeof b.answer === 'string' ? b.answer.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim().slice(0, 4000) : ''
  if (!b.skip && !answer) return NextResponse.json({ error: 'Empty answer' }, { status: 400 })
  const d = updateDecision(b.id, b.skip ? { status: 'skipped', answeredAt: Date.now() } : { status: 'answered', answer, delivered: false, answeredAt: Date.now() })
  return d ? NextResponse.json(d) : NextResponse.json({ error: 'Not found' }, { status: 404 })
}
