// The Factory: every piece of work (a task, or a session with Ship it) as one
// row of stages, so you can see where it is and what it waits for.
import type { Task } from './taskStore'
import type { Pipeline, PrTrack } from './pipelines'

export type StageId = 'intake' | 'build' | 'pr' | 'review' | 'ci' | 'merge' | 'verify'
export type StageState = 'done' | 'active' | 'needs-you' | 'failed' | 'todo' | 'skipped'
export interface Stage { id: StageId; label: string; state: StageState; detail: string }

export const STAGES: [StageId, string][] = [
  ['intake', 'Intake'], ['build', 'Build'], ['pr', 'Pull request'], ['review', 'Review'], ['ci', 'CI'], ['merge', 'Merge'], ['verify', 'Verify'],
]

// What the Factory needs to know about the session behind a work item
export interface SessionLite { id: string; status: string; limitResetAt?: number | null }

export interface Lane { url: string; label: string; title: string; stages: Stage[]; current: Stage }

export interface WorkItem {
  id: string
  title: string
  project: string // repo folder name, or 'General'
  createdAt: number
  task: Task | null
  liveId: string | null
  pipeline: Pipeline | null
  epic: string | null // tasks that share an epic are grouped together
  lanes: Lane[] // one track per PR; a pipeline can ship several
  stages: Stage[] // overall: the PR furthest behind decides
  current: Stage // the stage to look at: first one not done
  updatedAt: number
}

const RANK: Record<StageState, number> = { 'needs-you': 0, failed: 1, active: 2, todo: 3, skipped: 4, done: 5 }

// The PR that holds the work back: open before merged, least advanced first
function laggingPr(p: Pipeline | null): PrTrack | null {
  const prs = (p?.prs ?? []).filter(t => !t.closed)
  if (!prs.length) return null
  const order = (t: PrTrack) => t.view?.state === 'MERGED' ? 9 : t.state === 'needs-you' ? 0 : t.state === 'working' ? 1 : t.state === 'in-review' ? 2 : t.state === 'ready' ? 3 : 4
  return [...prs].sort((a, b) => order(a) - order(b))[0]
}

const st = (id: StageId, state: StageState, detail: string): Stage => ({ id, label: STAGES.find(x => x[0] === id)![1], state, detail })

// One PR's own track: Pull request → Review → CI → Merge → Verify
export function prStages(pr: PrTrack, p: Pipeline): Stage[] {
  const v = pr.view
  const merged = v?.state === 'MERGED'
  const out: Stage[] = [st('pr', 'done', `#${v?.number ?? pr.url.split('/').at(-1)}`)]
  const approved = merged || v?.reviewDecision === 'APPROVED' || pr.state === 'ready'
  const approver = v?.reviews.find(r => r.state === 'APPROVED')?.login
  if (approved) out.push(st('review', 'done', approver ? `Approved by ${approver}` : 'Approved'))
  else if (pr.state === 'working') out.push(st('review', 'active', 'Agent is fixing comments'))
  else if (v?.reviewDecision === 'CHANGES_REQUESTED') out.push(st('review', pr.suggestion?.kind === 'review' ? 'needs-you' : 'failed', 'Changes requested'))
  else if (v?.isDraft) out.push(st('review', 'needs-you', 'Still a draft'))
  else out.push(st('review', 'active', v?.requested.length ? `Waiting for ${v.requested[0]}` : 'Waiting for reviewers'))

  if (merged || v?.checks === 'passing' || v?.checks === 'none') out.push(st('ci', 'done', 'Checks passing'))
  else if (v?.checks === 'failing') out.push(st('ci', pr.suggestion?.kind === 'ci' ? 'needs-you' : 'failed', 'Checks failing'))
  else out.push(st('ci', 'active', 'Checks running'))

  // Merge: always your click
  if (merged) out.push(st('merge', 'done', 'Merged'))
  else if (pr.state === 'ready') out.push(st('merge', 'needs-you', 'Ready: approve the merge'))
  else out.push(st('merge', 'todo', ''))

  // Verify: optional post-merge checks
  if (!p.config.postMergeOn && !pr.postMergeRan) out.push(st('verify', 'skipped', 'Off'))
  else if (!merged) out.push(st('verify', 'todo', ''))
  else if (pr.state === 'done' || pr.postMergeRan) out.push(st('verify', 'done', 'Verified'))
  else out.push(st('verify', 'active', 'Running post-merge checks'))
  return out
}

export function stagesOf(task: Task | null, s: SessionLite | undefined, p: Pipeline | null): Stage[] {
  const pr = laggingPr(p)
  const hasPr = !!pr
  const shipping = !!p || !!task?.ship
  const out: Stage[] = [st('intake', 'done', task?.source?.kind === 'slack' ? `Slack${task.source.who ? ` · ${task.source.who}` : ''}` : task?.source?.kind === 'linear' ? 'Linear' : task ? 'Typed' : 'From a session')]

  // Build: the session doing the work
  const liveId = task?.liveId ?? p?.liveId ?? null
  if (task?.done && !hasPr) return [...out, st('build', 'done', 'Finished'), ...(['pr', 'review', 'ci', 'merge', 'verify'] as StageId[]).map(id => st(id, 'skipped', 'No PR'))]
  if (hasPr || p?.phase === 'opening-pr' || p?.suggestion?.kind === 'open-pr') out.push(st('build', 'done', 'Code written'))
  else if (task?.queued && !liveId) out.push(st('build', 'active', 'Starting…'))
  else if (task?.error && !liveId) out.push(st('build', 'failed', `Could not start: ${task.error}`))
  else if (!liveId) out.push(st('build', 'todo', 'Not started'))
  else if (!s) out.push(st('build', 'failed', 'Session stopped'))
  else if (s.limitResetAt) out.push(st('build', 'active', `Usage limit: resumes at ${new Date(s.limitResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`))
  else if (s.status === 'thinking') out.push(st('build', 'active', 'Agent is working'))
  else if (s.status === 'waiting') out.push(st('build', 'needs-you', 'Agent asks you something'))
  else out.push(st('build', shipping ? 'needs-you' : 'done', shipping ? 'Check the changes' : 'Finished'))

  if (!shipping) return [...out, ...(['pr', 'review', 'ci', 'merge', 'verify'] as StageId[]).map(id => st(id, 'skipped', 'Not shipped'))]

  // Pull request
  if (hasPr) { /* its own track below */ }
  else if (p?.phase === 'opening-pr') out.push(st('pr', 'active', 'Opening the PR'))
  else if (p?.suggestion?.kind === 'open-pr') out.push(st('pr', 'needs-you', 'Approve opening the PR'))
  else out.push(st('pr', 'todo', 'Waits for the code'))
  if (hasPr) return [...out, ...prStages(pr!, p!)]

  return [...out, ...(pr ? prStages(pr, p!).slice(1) : (['review', 'ci', 'merge', 'verify'] as StageId[]).map(id => st(id, id === 'verify' && !p?.config.postMergeOn ? 'skipped' : 'todo', id === 'verify' && !p?.config.postMergeOn ? 'Off' : '')))]
}

const repoOf = (url: string) => url.replace(/^https:\/\/github\.com\/[^/]+\//, '').replace(/\/pull\/\d+.*/, '')
const lanesOf = (p: Pipeline | null): Lane[] => (p?.prs ?? []).filter(t => !t.closed).map(t => {
  const stages = prStages(t, p!)
  return { url: t.url, label: `${repoOf(t.url)}#${t.view?.number ?? t.url.split('/').at(-1)}`, title: t.view?.title ?? '', stages, current: currentOf(stages) }
})

const projectOf = (cwd: string | undefined) => !cwd || cwd === 'general' ? 'General' : cwd.split('/').filter(Boolean).at(-1) ?? cwd

// Factory work = tasks (typed, Slack, Linear); waiting on you first, then newest activity
export function workItems(tasks: Task[], sessions: (SessionLite & { cwd?: string; gitRoot?: string | null })[], pipelines: Pipeline[]): WorkItem[] {
  const latest = (liveId: string | null) => liveId ? [...pipelines].reverse().find(p => p.liveId === liveId) ?? null : null
  const items: WorkItem[] = tasks.map(t => {
    const p = latest(t.liveId), s = sessions.find(x => x.id === t.liveId)
    const stages = stagesOf(t, s, p)
    return { id: t.id, title: t.title, project: projectOf(t.cwd), epic: t.epic?.trim() || null, lanes: lanesOf(p), createdAt: t.createdAt, task: t, liveId: t.liveId, pipeline: p, stages, current: currentOf(stages), updatedAt: Math.max(t.doneAt ?? 0, p?.updatedAt ?? 0, t.createdAt) }
  })
  queueOf(tasks).forEach((t, i) => {
    const w = items.find(x => x.id === t.id)!
    w.stages = w.stages.map(x => x.id === 'build' ? { ...x, state: 'todo', detail: t.now ? 'Starting now' : `In queue · #${i + 1}` } : x)
    w.current = currentOf(w.stages)
  })
  return items.sort((a, b) => RANK[a.current.state] - RANK[b.current.state] || b.updatedAt - a.updatedAt)
}

// Waiting to start: 'Start now' first, then oldest first
export const queueOf = (tasks: Task[]) => tasks.filter(x => x.queued && !x.liveId && !x.done).sort((a, b) => Number(!!b.now) - Number(!!a.now) || a.createdAt - b.createdAt)

export function currentOf(stages: Stage[]): Stage {
  return stages.find(s => s.state === 'needs-you' || s.state === 'failed')
    ?? stages.find(s => s.state === 'active')
    ?? stages.find(s => s.state === 'todo')
    ?? [...stages].reverse().find(s => s.state === 'done')!
}

export const isDone = (w: WorkItem) => w.stages.every(s => s.state === 'done' || s.state === 'skipped')

// What the agent is doing right now, from its terminal screen: the last tool call
// ("Editing auth.ts", "Running npm test"), else its last line of text, else the spinner verb.
const VERB: Record<string, string> = { Update: 'Editing', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Read: 'Reading', Bash: 'Running', Grep: 'Searching', Glob: 'Searching', Search: 'Searching', WebFetch: 'Reading', WebSearch: 'Searching the web for', Task: 'Subagent:', Agent: 'Subagent:' }
export function activityOf(screen: string): string {
  const lines = screen.split('\n').map(l => l.trimEnd())
  for (let i = lines.length - 1; i >= 0; i--) {
    const tool = lines[i].match(/^\s*[⏺●]\s+([A-Z][A-Za-z]+)\((.*?)\)?\s*$/)
    if (tool) {
      const [, name, arg] = tool
      const a = /Edit|Update|Write|Read/.test(name) ? arg.split('/').at(-1)! : arg
      return `${VERB[name] ?? name} ${a}`.slice(0, 80)
    }
    const text = lines[i].match(/^\s*[⏺●]\s+(.+)$/)
    // Notices about finished background commands are not what it is doing now
    if (text && !/^(Background command|Ran \d+ (shell|background))/i.test(text[1])) return text[1].slice(0, 80)
  }
  const spin = lines.reverse().find(l => /^\s*[✢✳✶✻✽·*]\s+[A-Z][a-z]+…/.test(l))
  return spin ? spin.trim().replace(/^[✢✳✶✻✽·*]\s+/, '').replace(/\s*\(.*$/, '') : ''
}
