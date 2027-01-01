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

export interface WorkItem {
  id: string
  title: string
  project: string // repo folder name, or 'General'
  createdAt: number
  task: Task | null
  liveId: string | null
  pipeline: Pipeline | null
  stages: Stage[]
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

export function stagesOf(task: Task | null, s: SessionLite | undefined, p: Pipeline | null): Stage[] {
  const st = (id: StageId, state: StageState, detail: string): Stage => ({ id, label: STAGES.find(x => x[0] === id)![1], state, detail })
  const pr = laggingPr(p)
  const v = pr?.view
  const merged = v?.state === 'MERGED'
  const hasPr = !!pr
  const shipping = !!p || !!task?.ship
  const out: Stage[] = [st('intake', 'done', task ? 'Typed task' : 'From a session')]

  // Build: the session doing the work
  const liveId = task?.liveId ?? p?.liveId ?? null
  if (task?.done && !hasPr) return [...out, st('build', 'done', 'Finished'), ...(['pr', 'review', 'ci', 'merge', 'verify'] as StageId[]).map(id => st(id, 'skipped', 'No PR'))]
  if (hasPr || p?.phase === 'opening-pr' || p?.suggestion?.kind === 'open-pr') out.push(st('build', 'done', 'Code written'))
  else if (!liveId) out.push(st('build', 'todo', 'Not started'))
  else if (!s) out.push(st('build', 'failed', 'Session stopped'))
  else if (s.limitResetAt) out.push(st('build', 'active', `Usage limit: resumes at ${new Date(s.limitResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`))
  else if (s.status === 'thinking') out.push(st('build', 'active', 'Agent is working'))
  else if (s.status === 'waiting') out.push(st('build', 'needs-you', 'Agent asks you something'))
  else out.push(st('build', shipping ? 'needs-you' : 'done', shipping ? 'Check the changes' : 'Finished'))

  if (!shipping) return [...out, ...(['pr', 'review', 'ci', 'merge', 'verify'] as StageId[]).map(id => st(id, 'skipped', 'Not shipped'))]

  // Pull request
  if (hasPr) out.push(st('pr', 'done', `#${v?.number ?? pr!.url.split('/').at(-1)}${(p?.prs.length ?? 0) > 1 ? ` +${p!.prs.length - 1}` : ''}`))
  else if (p?.phase === 'opening-pr') out.push(st('pr', 'active', 'Opening the PR'))
  else if (p?.suggestion?.kind === 'open-pr') out.push(st('pr', 'needs-you', 'Approve opening the PR'))
  else out.push(st('pr', 'todo', 'Waits for the code'))

  // Review
  const approved = merged || v?.reviewDecision === 'APPROVED' || pr?.state === 'ready'
  if (!hasPr) out.push(st('review', 'todo', ''))
  else if (approved) out.push(st('review', 'done', v?.reviews.find(r => r.state === 'APPROVED')?.login ? `Approved by ${v.reviews.find(r => r.state === 'APPROVED')!.login}` : 'Approved'))
  else if (pr!.state === 'working') out.push(st('review', 'active', 'Agent is fixing comments'))
  else if (v?.reviewDecision === 'CHANGES_REQUESTED') out.push(st('review', pr!.suggestion?.kind === 'review' ? 'needs-you' : 'failed', 'Changes requested'))
  else if (v?.isDraft) out.push(st('review', 'needs-you', 'Still a draft'))
  else out.push(st('review', 'active', v?.requested.length ? `Waiting for ${v.requested[0]}` : 'Waiting for reviewers'))

  // CI
  if (!hasPr) out.push(st('ci', 'todo', ''))
  else if (merged || v?.checks === 'passing' || v?.checks === 'none') out.push(st('ci', 'done', 'Checks passing'))
  else if (v?.checks === 'failing') out.push(st('ci', pr!.suggestion?.kind === 'ci' ? 'needs-you' : 'failed', 'Checks failing'))
  else out.push(st('ci', 'active', 'Checks running'))

  // Merge: always your click
  if (merged) out.push(st('merge', 'done', 'Merged'))
  else if (pr?.state === 'ready') out.push(st('merge', 'needs-you', 'Ready: approve the merge'))
  else out.push(st('merge', 'todo', ''))

  // Verify: optional post-merge checks
  const verifyOn = !!p?.config.postMergeOn || !!pr?.postMergeRan
  if (!verifyOn) out.push(st('verify', 'skipped', 'Off'))
  else if (!merged) out.push(st('verify', 'todo', ''))
  else if (pr!.state === 'done' || pr!.postMergeRan) out.push(st('verify', 'done', 'Verified'))
  else out.push(st('verify', 'active', 'Running post-merge checks'))
  return out
}

const projectOf = (cwd: string | undefined) => !cwd || cwd === 'general' ? 'General' : cwd.split('/').filter(Boolean).at(-1) ?? cwd

// Tasks plus Ship-it sessions that have no task, newest activity first
export function workItems(tasks: Task[], sessions: (SessionLite & { cwd?: string; gitRoot?: string | null })[], pipelines: Pipeline[]): WorkItem[] {
  const latest = (liveId: string | null) => liveId ? [...pipelines].reverse().find(p => p.liveId === liveId) ?? null : null
  const items: WorkItem[] = tasks.map(t => {
    const p = latest(t.liveId), s = sessions.find(x => x.id === t.liveId)
    const stages = stagesOf(t, s, p)
    return { id: t.id, title: t.title, project: projectOf(t.cwd), createdAt: t.createdAt, task: t, liveId: t.liveId, pipeline: p, stages, current: currentOf(stages), updatedAt: Math.max(t.doneAt ?? 0, p?.updatedAt ?? 0, t.createdAt) }
  })
  const taken = new Set(tasks.map(t => t.liveId).filter(Boolean))
  for (const p of pipelines) {
    if (taken.has(p.liveId) || p.phase === 'stopped') continue
    taken.add(p.liveId)
    const lp = latest(p.liveId)!, s = sessions.find(x => x.id === p.liveId)
    const stages = stagesOf(null, s, lp)
    items.push({ id: lp.id, title: laggingPr(lp)?.view?.title ?? 'Session with Ship it', project: projectOf(s?.gitRoot ?? s?.cwd), createdAt: lp.createdAt, task: null, liveId: lp.liveId, pipeline: lp, stages, current: currentOf(stages), updatedAt: lp.updatedAt })
  }
  return items.sort((a, b) => RANK[a.current.state] - RANK[b.current.state] || b.updatedAt - a.updatedAt)
}

export function currentOf(stages: Stage[]): Stage {
  return stages.find(s => s.state === 'needs-you' || s.state === 'failed')
    ?? stages.find(s => s.state === 'active')
    ?? stages.find(s => s.state === 'todo')
    ?? [...stages].reverse().find(s => s.state === 'done')!
}

export const isDone = (w: WorkItem) => w.stages.every(s => s.state === 'done' || s.state === 'skipped')
