'use client'
// Dev-only: real components with made-up data, for website / README screenshots.
import { useEffect, useState } from 'react'
import { notFound } from 'next/navigation'
import { PipelinePage } from '../components/PipelinePage'
import { TaskBoard } from '../components/TaskBoard'
import { FactoryPage } from '../components/FactoryPage'
import type { Decision } from '@/lib/factoryDecisions'
import { Sidebar } from '../components/Sidebar'
import { NewSessionDialog } from '../components/NewSessionDialog'
import { AgentsView } from '../components/AgentsView'
import type { Org } from '@/lib/orgRegistry'
import type { Pipeline, PrTrack } from '@/lib/pipelines'
import type { Task } from '@/lib/taskStore'
import type { LiveSessionInfo } from '@/hooks/useTerminal'

const now = Date.now()
const m = (min: number) => now - min * 60_000

const pipeline: Pipeline = {
  id: 'demo', liveId: 'demo', template: 'ship-it',
  config: { slackChannel: { id: 'C0', name: 'ledger-reviews' }, maxRounds: 3, auto: { openPr: true, review: true, ci: true, ready: true, merge: false, postMerge: false } },
  phase: 'tracking', workingOn: null, actedAt: m(9), createdAt: m(120), updatedAt: m(1),
  prs: [
    {
      url: 'https://github.com/tidewater/ledger/pull/482', state: 'in-review', seenFeedback: 4, reviewRounds: 1, ciFixes: 1,
      view: { number: 482, title: 'Retry failed invoice webhooks with exponential backoff', state: 'OPEN', isDraft: false, reviewDecision: null, checks: 'passing',
        requested: ['tomas-reyes'], reviews: [{ login: 'mira-osei', state: 'CHANGES_REQUESTED', at: null }, { login: 'copilot-pull-request-reviewer[bot]', state: 'COMMENTED', at: null }], fetchedAt: m(1) },
      slack: { channel: 'ledger-reviews', permalink: 'https://example.slack.com/archives/C0/p1', checkedAt: m(2), reviewers: ['Tomás'], reactions: [],
        replies: [{ user: 'Mira', text: 'Left two notes on the retry cap, otherwise looks good' }, { user: 'Tomás', text: 'Taking a look after standup' }] },
    },
    {
      url: 'https://github.com/tidewater/ledger/pull/479', state: 'ready', seenFeedback: 2, reviewRounds: 0, ciFixes: 0,
      suggestion: { kind: 'merge', text: 'https://github.com/tidewater/ledger/pull/479 is approved and CI is green. Merge it with gh pr merge, using the merge method this repo uses, and delete the branch.', at: m(3) },
      view: { number: 479, title: 'Add idempotency keys to the payouts API', state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', checks: 'passing',
        requested: [], reviews: [{ login: 'mira-osei', state: 'APPROVED', at: null }, { login: 'jun-park', state: 'APPROVED', at: null }], fetchedAt: m(1) },
      slack: { channel: 'ledger-reviews', permalink: 'https://example.slack.com/archives/C0/p2', checkedAt: m(2), reviewers: ['Mira', 'Jun'], reactions: [], replies: [{ user: 'Jun', text: 'Approved, nice cleanup' }] },
    },
  ],
  log: [
    { t: m(118), text: 'Started' },
    { t: m(96), text: 'Automatic: asking the session to open a PR' },
    { t: m(90), text: 'PR opened tidewater/ledger#479' },
    { t: m(89), text: 'Posted tidewater/ledger#479 to #ledger-reviews' },
    { t: m(41), text: 'PR opened tidewater/ledger#482' },
    { t: m(33), text: 'CI failing on tidewater/ledger#482' },
    { t: m(33), text: 'Automatic: fix CI on tidewater/ledger#482' },
    { t: m(14), text: 'New review feedback on tidewater/ledger#482' },
    { t: m(14), text: 'Automatic: fix review comments on tidewater/ledger#482' },
    { t: m(9), text: 'Session finished work on tidewater/ledger#482' },
    { t: m(3), text: 'tidewater/ledger#479 approved and CI is green. Ready to merge' },
  ],
}

// /demo?scene=board: one task walks the board (To do → In progress → Your review → PR in review → Ready to merge)
const REPO = '/home/dev/tidewater/ledger'
const task = (id: string, title: string, min: number, extra: Partial<Task> = {}): Task =>
  ({ id, title, details: '', cwd: REPO, worktree: true, ship: true, orgId: 'default', liveId: null, done: false, createdAt: m(min), ...extra })
const session = (id: string, status: LiveSessionInfo['status'], branch: string): LiveSessionInfo =>
  ({ id, cwd: REPO, gitRoot: REPO, status, claudeSessionId: null, createdAt: m(30), prUrl: null, orgId: 'default', worktree: { branch, repo: REPO } })
const shipIt = (id: string, liveId: string, prs: PrTrack[], phase: Pipeline['phase'] = 'tracking'): Pipeline =>
  ({ id, liveId, template: 'ship-it', config: { slackChannel: { id: 'C0', name: 'ledger-reviews' }, maxRounds: 3 }, phase, prs, workingOn: null, actedAt: m(5), log: [], createdAt: m(60), updatedAt: m(1) })
const pr = (n: number, title: string, state: PrTrack['state'], checks: 'pending' | 'passing' | 'failing', approved: boolean, slack: boolean): PrTrack => ({
  url: `https://github.com/tidewater/ledger/pull/${n}`, state, seenFeedback: 0, reviewRounds: 0, ciFixes: 0,
  suggestion: state === 'ready' ? { kind: 'merge', text: '', at: m(0) } : null,
  view: { number: n, title, state: 'OPEN', isDraft: false, reviewDecision: approved ? 'APPROVED' : null, checks, requested: [],
    reviews: approved ? [{ login: 'mira-osei', state: 'APPROVED', at: null }] : [], fetchedAt: m(0) },
  slack: slack ? { channel: 'ledger-reviews', permalink: null, checkedAt: m(1) } : undefined,
})

const HERO = 'Retry failed invoice webhooks with exponential backoff'
const STEPS_MS = [1800, 4600, 6800, 9000, 11000] // start, needs review, PR opened, CI green, approved
function boardAt(step: number) {
  const tasks = [
    task('t1', 'Fix currency rounding in the CSV export', 50, { liveId: 's1' }),
    task('t2', 'Add idempotency keys to the payouts API', 90, { liveId: 's2' }),
    task('t3', HERO, 20, step >= 1 ? { liveId: 'hero' } : {}),
    task('t4', 'Rate-limit the public export endpoint', 10),
    task('t5', 'Document the refund state machine', 5, { cwd: 'general', worktree: false, ship: false }),
    task('t6', 'Upgrade the test runner to Node 22', 200, { liveId: 's3', done: true, doneAt: m(40) }),
  ]
  const sessions = [
    session('s1', 'thinking', 'csv-rounding'), session('s2', 'idle', 'payout-idempotency'), session('s3', 'idle', 'node-22'),
    ...(step >= 1 ? [session('hero', step === 1 ? 'thinking' : step === 2 ? 'waiting' : 'idle', 'webhook-retries')] : []),
  ]
  const pipelines = [
    shipIt('p2', 's2', [pr(479, 'Add idempotency keys to the payouts API', 'in-review', 'passing', false, true)]),
    ...(step === 2 ? [shipIt('ph', 'hero', [], 'waiting-for-session')] : []),
    ...(step >= 3 ? [shipIt('ph', 'hero', [pr(486, HERO, step >= 5 ? 'ready' : 'in-review', step >= 4 ? 'passing' : 'pending', step >= 5, step >= 4)])] : []),
  ]
  return { tasks, sessions, pipelines }
}

// /demo?scene=factory: work in every stage across two repos
const API = '/home/dev/tidewater/api'
function FactoryScene() {
  const noop = () => {}
  const withPr = (p: PrTrack, x: Partial<PrTrack> = {}, v: Partial<NonNullable<PrTrack['view']>> = {}): PrTrack => ({ ...p, ...x, view: { ...p.view!, ...v } })
  const tasks: Task[] = [
    task('f1', 'Retry failed invoice webhooks with exponential backoff', 180, { liveId: 'a1' }),
    task('f2', 'Add idempotency keys to the payouts API', 240, { liveId: 'a2', epic: 'Payouts v2' }),
    task('f3', 'Fix currency rounding in the CSV export', 35, { liveId: 'a3' }),
    task('f4', 'Rate-limit the public export endpoint', 50, { liveId: 'a4' }),
    task('f5', 'Show refund status on the invoice page', 8, { liveId: 'a5' }),
    task('f6', 'Move session tokens to HttpOnly cookies', 120, { liveId: 'b1', cwd: API }),
    task('f7', 'Payout webhooks: send and verify signatures', 95, { liveId: 'b2', cwd: API, epic: 'Payouts v2' }),
    task('f11', 'Payout status page for finance', 15, { epic: 'Payouts v2' }),
    task('f8', 'Add OpenTelemetry traces to the job runner', 3, { cwd: API }),
    task('f9', 'Upgrade the test runner to Node 22', 600, { liveId: 'a9', done: true, doneAt: m(300) }),
    task('f10', 'Remove the legacy v1 export route', 900, { liveId: 'b9', cwd: API, done: true, doneAt: m(500) }),
  ]
  const sessions: LiveSessionInfo[] = [
    session('a1', 'idle', 'webhook-retries'), session('a2', 'idle', 'payout-idempotency'), session('a3', 'thinking', 'csv-rounding'),
    session('a4', 'idle', 'export-rate-limit'), session('a5', 'waiting', 'refund-status'),
    { ...session('b1', 'idle', 'httponly-cookies'), cwd: API, gitRoot: API }, { ...session('b2', 'thinking', 'audit-pagination'), cwd: API, gitRoot: API },
  ]
  const slow = (x: PrTrack) => ({ ...x, url: x.url.replace('ledger', 'api') })
  const pipelines: Pipeline[] = [
    { ...shipIt('q1', 'a1', [withPr(pr(486, 'Retry failed invoice webhooks with exponential backoff', 'ready', 'passing', true, true))]),
      log: [{ t: m(170), text: 'Watching the session' }, { t: m(120), text: 'Opened tidewater/ledger#486' }, { t: m(110), text: 'Posted to #ledger-reviews' }, { t: m(60), text: 'Automatic: fix review comments on tidewater/ledger#486' }, { t: m(40), text: 'CI passing' }, { t: m(6), text: 'Approved by mira-osei: ready to merge' }] },
    shipIt('q2', 'a2', [withPr(pr(479, 'Add idempotency keys to the payouts API', 'in-review', 'failing', false, true))]),
    { ...shipIt('q4', 'a4', [], 'waiting-for-session'), suggestion: { kind: 'open-pr', text: '', at: m(2) } },
    shipIt('q6', 'b1', [slow(withPr(pr(212, 'Move session tokens to HttpOnly cookies', 'in-review', 'passing', false, true), {}, { requested: ['dan-k'] }))]),
    shipIt('q7', 'b2', [
      slow(withPr(pr(215, 'Sign payout webhooks with HMAC', 'ready', 'passing', true, true), {}, { state: 'MERGED' })),
      withPr(pr(491, 'Verify payout webhook signatures in ledger', 'working', 'pending', false, true)),
      slow(withPr(pr(218, 'Document the webhook signature header', 'in-review', 'passing', false, false), {}, { requested: ['mira-osei'] })),
    ]),
  ]
  // ?n=70: a realistic load across repos and epics
  const n = Number(new URLSearchParams(location.search).get('n') ?? 0)
  if (n) {
    const repos = [REPO, API, '/home/dev/tidewater/web', '/home/dev/tidewater/infra']
    const epics = ['Payouts v2', 'SOC 2 controls', 'Search revamp', '', '', '']
    const verbs = ['Add', 'Fix', 'Remove', 'Speed up', 'Paginate', 'Cache', 'Validate', 'Log', 'Retry', 'Document']
    const things = ['invoice export', 'webhook retries', 'audit log API', 'refund flow', 'session cookies', 'rate limiter', 'search index', 'payout report', 'Terraform state', 'CSV import']
    const kinds = ['queued', 'build', 'ask', 'pr', 'review', 'ci', 'merge', 'stuck'] as const
    for (let i = 0; i < n; i++) {
      const k = kinds[(i * 7) % kinds.length], id = `x${i}`, live = `l${i}`, cwd = repos[i % repos.length]
      const title = `${verbs[i % verbs.length]} ${things[(i * 3) % things.length]}${i > 9 ? ` (${i})` : ''}`
      const epic = epics[i % epics.length] || undefined
      tasks.push(task(id, title, 30 + i * 11, k === 'queued' ? { queued: true, liveId: null, cwd, epic } : { liveId: live, cwd, epic }))
      if (k === 'queued') continue
      sessions.push({ ...session(live, k === 'build' || k === 'stuck' ? 'thinking' : k === 'ask' ? 'waiting' : 'idle', `b${i}`), cwd, gitRoot: cwd })
      const num = 500 + i
      if (k === 'pr') pipelines.push({ ...shipIt(`y${i}`, live, [], 'waiting-for-session'), suggestion: { kind: 'open-pr', text: '', at: m(3) } })
      if (k === 'review') pipelines.push(shipIt(`y${i}`, live, [withPr(pr(num, title, 'in-review', 'passing', false, true), {}, { requested: ['mira-osei'] })]))
      if (k === 'ci') pipelines.push(shipIt(`y${i}`, live, [withPr(pr(num, title, 'working', 'failing', false, true))]))
      if (k === 'merge') pipelines.push(shipIt(`y${i}`, live, [withPr(pr(num, title, 'ready', 'passing', true, true))]))
      if (k === 'stuck') pipelines.push({ ...shipIt(`y${i}`, live, [], 'waiting-for-session'), updatedAt: m(60 * 20) })
    }
  }
  return (
    <div className="fixed inset-0">
      <FactoryPage initialPanel={new URLSearchParams(location.search).get('panel') as 'pipeline' | 'sources' | null} orgId="all" folders={[REPO, API]} liveSessions={sessions} pipelines={pipelines} demoTasks={tasks}
        initialInbox={new URLSearchParams(location.search).get('inbox') === '1'} demoActivity={{ a3: 'Editing csvExport.ts', b2: 'Running npm test -- webhooks', b1: 'Reading session.ts' }} initialSel={new URLSearchParams(location.search).get('sel')} demoDecisions={DEMO_DECISIONS}
        onOpenSession={noop} onReview={noop} onAutomate={noop} onAct={noop} />
    </div>
  )
}

const DEMO_DECISIONS: { open: Decision[]; auto: Decision[]; check: Decision[]; stats: Record<'permission' | 'plan' | 'question' | 'turn', { n: number; agreed: number }> } = (() => {
  const at = Date.now()
  const base = { key: '', taskId: '', liveId: 'demo', status: 'open' as const }
  return {
    open: [
      { ...base, id: 'd1', title: 'Add idempotency keys to the payouts API', kind: 'permission', at: at - 42 * 60000,
        question: 'Bash command\n\n  psql "$PROD_DATABASE_URL" -c "ALTER TABLE payouts ADD COLUMN idempotency_key text"\n\nDo you want to proceed?',
        options: [{ n: '1', label: 'Yes' }, { n: '2', label: "Yes, and don't ask again for psql" }, { n: '3', label: 'No, tell Claude what to do differently' }],
        advice: { action: 'escalate', answer: '3', risk: 'high', why: 'Writes to the production database. Migrations should go through the migration file in the PR, not a live ALTER.' } },
      { ...base, id: 'd2', title: 'Payout status page for finance', kind: 'plan', at: at - 18 * 60000,
        question: 'Plan\n1. Add /finance/payouts route behind the finance role\n2. Table of payouts with status, amount, retries\n3. CSV export\n\nWould you like to proceed?',
        options: [{ n: '1', label: 'Yes, auto-accept edits' }, { n: '2', label: 'Yes, manually approve edits' }, { n: '3', label: 'No, keep planning' }],
        advice: { action: 'escalate', answer: '2', risk: 'low', why: 'Product scope: a new page for another team. Plan looks right; CSV export was not in the request.' } },
      { ...base, id: 'd3', title: 'Retry session cookies (48)', kind: 'question', at: at - 6 * 60000,
        question: 'Should expired cookies be refreshed silently or should the user be logged out?',
        options: [{ n: '1', label: 'Refresh silently' }, { n: '2', label: 'Log the user out' }],
        advice: { action: 'escalate', answer: '1', risk: 'low', why: 'UX choice. The existing session code refreshes silently in two other places.' } },
    ] as Decision[],
    auto: [
      { ...base, id: 'a1', status: 'auto', title: 'Remove search index (12)', kind: 'permission', at: at - 30 * 60000, answeredAt: at - 29 * 60000, answer: '1',
        question: 'Bash command\n\n  npm test -- search\n\nDo you want to proceed?', options: [{ n: '1', label: 'Yes' }, { n: '2', label: 'No' }],
        advice: { action: 'answer', answer: '1', risk: 'low', why: 'Runs the local test suite. No side effects.' } },
    ] as Decision[],
    check: [
      { ...base, id: 'c1', status: 'auto', audit: true, title: 'Fix currency rounding in the CSV export', kind: 'question', at: at - 12 * 60000, answeredAt: at - 11 * 60000, answer: '1',
        question: 'Round with banker\'s rounding or half-up?', options: [{ n: '1', label: 'Half-up (matches the invoice page)' }, { n: '2', label: "Banker's rounding" }],
        advice: { action: 'answer', answer: '1', risk: 'low', why: 'The invoice page already rounds half-up; the export should match it.' } },
    ] as Decision[],
    stats: { permission: { n: 23, agreed: 22 }, question: { n: 9, agreed: 6 }, plan: { n: 4, agreed: 3 }, turn: { n: 0, agreed: 0 } },
  }
})()

function BoardScene() {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const timers = STEPS_MS.map((ms, i) => setTimeout(() => setStep(i + 1), ms))
    return () => timers.forEach(clearTimeout)
  }, [])
  const { tasks, sessions, pipelines } = boardAt(step)
  const noop = () => {}
  return (
    <div className="fixed inset-0">
      <TaskBoard orgId="all" folders={[REPO]} liveSessions={sessions} pipelines={pipelines} demoTasks={tasks}
        onStart={noop} onOpenSession={noop} onReview={noop} onAutomate={noop} onAct={noop} onDismiss={noop} />
    </div>
  )
}

// /demo?scene=sessions (and &dialog=1): the sessions view with made-up sessions.
// Session names, settings and model lists are stubbed in the browser so nothing
// real shows and nothing is saved.
const DEMO_SESSIONS: [string, string, LiveSessionInfo['status'], number][] = [
  ['s1', 'ledger: webhook retries', 'thinking', 6],
  ['s2', 'payouts: idempotency keys', 'waiting', 14],
  ['s3', 'docs: API reference cleanup', 'waiting', 31],
  ['s4', 'web: settings page a11y', 'thinking', 48],
  ['s5', 'infra: queue autoscaling', 'idle', 180],
  ['s6', 'chat: release notes draft', 'idle', 300],
]
const ORGS = [{ id: 'default', name: 'Acme', configDir: null }, { id: 'side', name: 'Side project', configDir: null }] as Org[]
function stubFetch() {
  const real = window.fetch.bind(window)
  const json = (d: unknown) => Promise.resolve(new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } }))
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/api/session-folders')) return json(init?.method === 'PUT' ? {} : {
      folders: [{ id: 'f1', name: 'Payments' }, { id: 'f2', name: 'Docs & web' }],
      assign: { s1: 'f1', s2: 'f1', s3: 'f2', s4: 'f2' },
    })
    if (url.includes('/api/session-names')) return json({ names: Object.fromEntries(DEMO_SESSIONS.map(([id, n]) => [id, n])) })
    if (url.includes('/api/settings')) return json({ autoCompact: { enabled: true, windowTokens: 300000 }, notifications: { enabled: true } })
    if (url.includes('/api/backends')) return json({ backends: [{ id: 'claude', label: 'Claude' }, { id: 'copilot', label: 'Copilot' }] })
    if (url.includes('/api/models')) return json({ models: [{ id: 'claude-opus-5-5', displayName: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }] })
    return real(input, init)
  }) as typeof fetch
}
const TERMINAL = `╭───────────────────────────────────────────────╮
│ ✻ Welcome to Claude Code                      │
╰───────────────────────────────────────────────╯

> Retry failed invoice webhooks with exponential backoff, with tests.

⏺ I'll add a retry queue for failed webhook deliveries.

⏺ Read(src/webhooks/deliver.ts)
  ⎿  Read 142 lines

⏺ Update(src/webhooks/deliver.ts)
  ⎿  Added 38 lines, removed 6 lines

⏺ Bash(npm test -- webhooks)
  ⎿  PASS  src/webhooks/deliver.test.ts (14 tests)

✻ Opening the pull request… (41s · esc to interrupt)`

function SessionsScene({ dialog }: { dialog: boolean }) {
  const [ready, setReady] = useState(false)
  useEffect(() => { stubFetch(); setReady(true) }, [])
  if (!ready) return null
  const noop = () => {}
  const live: LiveSessionInfo[] = DEMO_SESSIONS.map(([id, , status, min], i) => ({
    id, cwd: `/Users/you/code/${['ledger', 'payouts', 'docs', 'web', 'infra', 'chat'][i]}`, gitRoot: null, status, claudeSessionId: status === 'idle' ? `demo-${id}` : null,
    createdAt: m(min), prUrl: i === 1 ? 'https://github.com/tidewater/ledger/pull/479' : null, orgId: 'default', backend: 'claude',
  }))
  return (
    <div className="fixed inset-0 flex bg-[#0d1117] text-white [&_.bg-amber-500]:hidden">
      <div style={{ width: 476, flexShrink: 0 }} className="h-screen overflow-hidden border-r border-gray-800">
      <Sidebar tab="live" onTab={noop} viewMode="live" liveSessions={live} orgs={ORGS} activeOrgId="default" onSwitchOrg={noop} historySessions={[]} historyLoading={false}
        activeSessionId="s1" selectedHistoryId={null} onAttachLive={noop} onKillLive={noop} onDeleteLive={noop} onRemoveWorktree={noop}
        onReview={noop} onResumeLive={noop} onResumeAll={noop} onCompact={noop} onSetRemote={noop} onNewSession={noop}
        onSelectHistory={noop} onDeleteSession={noop} inbox={null} inboxLoading={false} inboxRefreshing={false} onRefreshInbox={noop}
        onOpenPrDashboard={noop} meetings={[]} selectedMeetingId={null} onSelectMeeting={noop} onRecordMeeting={noop}
        onOpenMeetingLibrary={noop} pipelines={[pipeline]} onOrgsChanged={noop} onRenameLive={noop} notes={[]} setNotes={noop}
        onOpenNotes={noop} onOpenSkills={noop} onOpenSettings={noop} onOpenBoard={noop} onOpenAgents={noop} onOpenAutomations={noop} onHome={noop}
        selectedNoteId={null} selectedSkill={null} skillsVersion={0} onAutomate={noop} usage={null} onOpenUsage={noop} />
      </div>
      <div className="flex-1 relative bg-[#111827]">
        <pre className="p-5 text-[13px] leading-[1.45] text-gray-100 font-mono whitespace-pre-wrap">{TERMINAL}</pre>
        <span className="absolute top-2 right-4 text-xs px-2.5 py-1 rounded border border-gray-700 bg-gray-900/90 text-gray-300">Chat view</span>
      </div>
      {dialog && <NewSessionDialog knownCwds={['/Users/you/code/ledger', '/Users/you/code/payouts', '/Users/you/code/web', '/Users/you/code/infra']}
        orgs={ORGS} defaultOrgId="default" onAddOrg={async () => ORGS[0]} onConfirm={noop} onResumeById={noop} onCancel={noop} />}
    </div>
  )
}

// /demo?scene=agents: the Agents page with made-up decisions and working agents.
const AGENTS: [string, string, string][] = [
  ['a1', 'payouts: idempotency keys', 'payouts'], ['a2', 'ledger: webhook retries', 'ledger'], ['a3', 'web: settings page a11y', 'web'],
  ['a4', 'infra: queue autoscaling', 'infra'], ['a5', 'docs: API reference cleanup', 'docs'], ['a6', 'web: dark mode tokens', 'web'],
  ['a7', 'ledger: refund export', 'ledger'], ['a8', 'mobile: push opt-in', 'mobile'],
]
const yesNo = (cmd: string) => ({ text: `Bash command\n${cmd}\nDo you want to proceed?`, options: [{ n: '1', label: 'Yes' }, { n: '2', label: "Yes, and don't ask again for this command" }, { n: '3', label: 'No, and tell Claude what to do differently' }] })
const PEEK = [
  { id: 'a1', status: 'waiting', since: m(12), activity: null, kind: 'permission', question: yesNo('npm run db:migrate') },
  { id: 'a7', status: 'waiting', since: m(4), activity: null, kind: 'permission', question: yesNo('npm run db:migrate') },
  { id: 'a2', status: 'waiting', since: m(9), activity: null, kind: 'plan', question: { text: 'Plan: retry failed deliveries with a capped backoff (1s, 4s, 16s, max 5 tries), store attempts in webhook_attempts, add tests.\nWould you like to proceed?', options: [{ n: '1', label: 'Yes, and auto-accept edits' }, { n: '2', label: 'Yes, and manually approve edits' }, { n: '3', label: 'No, keep planning' }] } },
  { id: 'a3', status: 'waiting', since: m(21), activity: null, kind: 'question', question: { text: 'The color contrast on disabled buttons fails WCAG AA. Which fix do you prefer?', options: [{ n: '1', label: 'Darken the text to gray-400' }, { n: '2', label: 'Keep the color, add an outline' }] } },
  { id: 'a5', status: 'waiting', since: m(38), activity: 'Updated 14 endpoint pages. Want me to open a PR?', kind: 'turn', question: null },
  { id: 'a4', status: 'thinking', since: m(2), activity: '✻ Running load test against staging… (48s)', kind: null, question: null },
  { id: 'a6', status: 'thinking', since: m(1), activity: '⏺ Update(src/styles/tokens.css)', kind: null, question: null },
  { id: 'a8', status: 'thinking', since: m(3), activity: '⏺ Bash(npm test -- push)', kind: null, question: null },
]
function fakeWs(): WebSocket {
  const fns: ((e: MessageEvent) => void)[] = []
  return {
    readyState: 1,
    addEventListener: (_: string, fn: (e: MessageEvent) => void) => { fns.push(fn) },
    removeEventListener: () => {},
    send: (raw: string) => { if (JSON.parse(raw).type === 'peek') setTimeout(() => fns.forEach(f => f({ data: JSON.stringify({ type: 'peek', items: PEEK }) } as MessageEvent))) },
  } as unknown as WebSocket
}
function AgentsScene() {
  const [ws] = useState(fakeWs)
  const [ready, setReady] = useState(false)
  useEffect(() => { stubFetch(); setReady(true) }, [])
  if (!ready) return null
  const noop = () => {}
  const live: LiveSessionInfo[] = AGENTS.map(([id, , dir]) => ({ id, cwd: `/Users/you/code/${dir}`, gitRoot: null, status: (PEEK.find(p => p.id === id)?.status ?? 'idle') as LiveSessionInfo['status'],
    claudeSessionId: null, createdAt: m(60), prUrl: null, orgId: 'default', backend: 'claude' }))
  return (
    <div className="fixed inset-0 flex bg-[#0d1117] text-white">
      <div className="h-screen flex-shrink-0">
      <Sidebar tab="live" onTab={noop} viewMode="agents" liveSessions={live} orgs={ORGS} activeOrgId="default" onSwitchOrg={noop} historySessions={[]} historyLoading={false}
        activeSessionId={null} selectedHistoryId={null} onAttachLive={noop} onKillLive={noop} onDeleteLive={noop} onRemoveWorktree={noop}
        onReview={noop} onResumeLive={noop} onResumeAll={noop} onCompact={noop} onSetRemote={noop} onNewSession={noop}
        onSelectHistory={noop} onDeleteSession={noop} inbox={null} inboxLoading={false} inboxRefreshing={false} onRefreshInbox={noop}
        onOpenPrDashboard={noop} meetings={[]} selectedMeetingId={null} onSelectMeeting={noop} onRecordMeeting={noop}
        onOpenMeetingLibrary={noop} pipelines={[]} onOrgsChanged={noop} onRenameLive={noop} notes={[]} setNotes={noop}
        onOpenNotes={noop} onOpenSkills={noop} onOpenSettings={noop} onOpenBoard={noop} onOpenAgents={noop} onOpenAutomations={noop} onHome={noop}
        selectedNoteId={null} selectedSkill={null} skillsVersion={0} onAutomate={noop} usage={null} onOpenUsage={noop} />
      </div>
      <div className="flex-1 relative">
        <AgentsView ws={ws} ids={AGENTS.map(a => a[0])} nameOf={id => AGENTS.find(a => a[0] === id)?.[1] ?? id}
          folderOf={id => AGENTS.find(a => a[0] === id)?.[2] ?? ''} onOpen={noop} onReply={noop} />
      </div>
    </div>
  )
}

export default function Demo() {
  const [scene, setScene] = useState<string | null>(null)
  useEffect(() => { setScene(new URLSearchParams(location.search).get('scene') ?? 'pipeline') }, [])
  if (process.env.NEXT_PUBLIC_POLYERGON_ENV !== 'dev') notFound()
  if (scene === 'board') return <BoardScene />
  if (scene === 'factory') return <FactoryScene />
  if (scene === 'agents') return <AgentsScene />
  if (scene === 'sessions') return <SessionsScene dialog={new URLSearchParams(location.search).get('dialog') === '1'} />
  if (!scene) return null
  const noop = () => {}
  return (
    <div className="fixed inset-0">
      <div className="relative w-full h-full">
        <PipelinePage sessionName="ledger: webhook retries" pipeline={new URLSearchParams(location.search).get('setup') ? null : pipeline} error={null}
          onOpenSession={noop} onStart={noop} onStop={noop} onAddPr={noop} onSetPrReview={noop} onTell={noop} onSetPostMerge={noop} onRemovePr={noop} onFindPrs={noop} onMarkReady={noop} onAct={noop} onDismiss={noop} onSetAuto={noop} />
      </div>
    </div>
  )
}
