import { NextRequest, NextResponse } from 'next/server'
import { readFactory, writeFactory, addSource, updateSource } from '@/lib/factory'
import { DEFAULT_AUTO } from '@/lib/pipelineView'

export const dynamic = 'force-dynamic'

export async function GET() {
  return NextResponse.json(readFactory())
}

// PUT { defaults }: the default pipeline every new Factory task runs
export async function PUT(req: NextRequest) {
  const b = await req.json().catch(() => null)
  const d = b?.defaults
  if (!d) return NextResponse.json({ error: 'Missing defaults' }, { status: 400 })
  const c = readFactory()
  const auto = Object.fromEntries(Object.keys(DEFAULT_AUTO).map(k => [k, d.auto?.[k] === true])) as unknown as typeof DEFAULT_AUTO
  c.defaults = {
    auto,
    maxRounds: Math.min(10, Math.max(1, Math.round(Number(d.maxRounds)) || 3)),
    slackChannel: d.slackChannel?.name ? { id: String(d.slackChannel.id ?? '').replace(/[^A-Z0-9]/gi, ''), name: String(d.slackChannel.name).replace(/^#/, '').slice(0, 80) } : null,
    postMergeChecks: String(d.postMergeChecks ?? '').slice(0, 2000),
    supervisor: d.supervisor !== false,
    autoKinds: Array.isArray(d.autoKinds) ? d.autoKinds.filter((k: unknown) => ['permission', 'plan', 'question', 'turn'].includes(k as string)) : [],
    rules: String(d.rules ?? '').slice(0, 3000),
    paused: d.paused === true,
    maxWaiting: Math.min(100, Math.max(1, Math.round(Number(d.maxWaiting)) || 8)),
    maxParallel: Math.min(50, Math.max(1, Math.round(Number(d.maxParallel)) || 5)),
  }
  writeFactory(c)
  return NextResponse.json(c)
}

// POST { channel, cwd, epic, orgId }: watch a Slack channel; every new request becomes a task
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null)
  if (!b?.channel?.name || typeof b.cwd !== 'string') return NextResponse.json({ error: 'Pick a channel and a repo' }, { status: 400 })
  const channel = { id: String(b.channel.id ?? '').replace(/[^A-Z0-9]/gi, ''), name: String(b.channel.name).replace(/^#/, '').slice(0, 80) }
  return NextResponse.json(addSource({ channel, cwd: b.cwd, epic: String(b.epic ?? ''), orgId: String(b.orgId ?? 'default') }))
}

// PATCH { id, status }
export async function PATCH(req: NextRequest) {
  const b = await req.json().catch(() => null)
  if (!b?.id || !['running', 'stopped'].includes(b.status)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const s = updateSource(b.id, x => { x.status = b.status; if (b.status === 'running') x.lastRunAt = 0 })
  return s ? NextResponse.json(s) : NextResponse.json({ error: 'Not found' }, { status: 404 })
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id')
  const c = readFactory()
  c.sources = c.sources.filter(s => s.id !== id)
  writeFactory(c)
  return NextResponse.json({ ok: true })
}
