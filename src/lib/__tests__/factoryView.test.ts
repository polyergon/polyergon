import { stagesOf, workItems, currentOf, queueOf } from '../factoryView'
import type { Task } from '../taskStore'
import type { Pipeline, PrTrack } from '../pipelines'

const task = (x: Partial<Task> = {}): Task => ({ id: 't', title: 'T', details: '', cwd: '/r/app', worktree: true, ship: true, orgId: 'default', liveId: 's', done: false, createdAt: 1, ...x })
const pr = (x: Partial<PrTrack> = {}, v: Partial<NonNullable<PrTrack['view']>> = {}): PrTrack => ({
  url: 'https://github.com/o/r/pull/7', state: 'in-review', seenFeedback: 0, reviewRounds: 0, ciFixes: 0, ...x,
  view: { number: 7, title: 'P', state: 'OPEN', isDraft: false, reviewDecision: null, checks: 'pending', requested: [], reviews: [], fetchedAt: 1, ...v },
})
const pipe = (prs: PrTrack[], x: Partial<Pipeline> = {}): Pipeline => ({ id: 'p', liveId: 's', template: 'ship-it', config: { slackChannel: null, maxRounds: 3 }, phase: 'tracking', prs, workingOn: null, actedAt: 0, log: [], createdAt: 1, updatedAt: 2, ...x })
const state = (stages: ReturnType<typeof stagesOf>) => Object.fromEntries(stages.map(s => [s.id, s.state]))

test('not started task waits at build', () => {
  const s = stagesOf(task({ liveId: null }), undefined, null)
  expect(currentOf(s).id).toBe('build')
  expect(state(s).build).toBe('todo')
})

test('agent question needs you at build', () => {
  expect(currentOf(stagesOf(task(), { id: 's', status: 'waiting' }, null))).toMatchObject({ id: 'build', state: 'needs-you' })
})

test('failing CI is the current stage while review waits', () => {
  const s = stagesOf(task(), { id: 's', status: 'idle' }, pipe([pr({}, { checks: 'failing' })]))
  expect(state(s)).toMatchObject({ build: 'done', pr: 'done', review: 'active', ci: 'failed', merge: 'todo', verify: 'skipped' })
  expect(currentOf(s).id).toBe('ci')
})

test('ready PR asks you to merge', () => {
  const s = stagesOf(task(), { id: 's', status: 'idle' }, pipe([pr({ state: 'ready' }, { checks: 'passing', reviewDecision: 'APPROVED' })]))
  expect(currentOf(s)).toMatchObject({ id: 'merge', state: 'needs-you' })
})

test('the least advanced PR decides', () => {
  const merged = pr({ url: 'u1', state: 'done' }, { state: 'MERGED', checks: 'passing' })
  const open = pr({ url: 'u2' }, { checks: 'pending' })
  expect(state(stagesOf(task(), { id: 's', status: 'idle' }, pipe([merged, open]))).merge).toBe('todo')
})

test('plain chat task skips shipping stages', () => {
  const s = stagesOf(task({ cwd: 'general', ship: false }), { id: 's', status: 'idle' }, null)
  expect(state(s)).toMatchObject({ build: 'done', pr: 'skipped', verify: 'skipped' })
})

test('work items: tasks only, needs-you first, one lane per PR', () => {
  const items = workItems(
    [task({ id: 'a', liveId: null, createdAt: 5 }), task({ id: 'b', liveId: 's1', epic: 'E' })],
    [{ id: 's1', status: 'idle' }, { id: 's2', status: 'idle' }],
    [pipe([pr({ state: 'ready' }, { checks: 'passing' }), pr({ url: 'https://github.com/o/api/pull/9' })], { liveId: 's1' }), pipe([pr()], { id: 'p2', liveId: 's2' })],
  )
  expect(items.map(i => i.id)).toEqual(['b', 'a'])
  expect(items[0].epic).toBe('E')
  expect(items[0].lanes.map(l => [l.label, l.current.id, l.current.state])).toEqual([['r#7', 'merge', 'needs-you'], ['api#7', 'review', 'active']])
})

test('queued task shows as starting, a launch error as failed', () => {
  expect(currentOf(stagesOf(task({ liveId: null, queued: true }), undefined, null))).toMatchObject({ id: 'build', state: 'active', detail: 'Starting…' })
  expect(currentOf(stagesOf(task({ liveId: null, error: 'No repo' }), undefined, null))).toMatchObject({ id: 'build', state: 'failed' })
})

test('a done task without a PR is finished', () => {
  const s = stagesOf(task({ done: true }), undefined, null)
  expect(s.every(x => x.state === 'done' || x.state === 'skipped')).toBe(true)
})

test('an open-PR proposal waits at the PR stage, not build', () => {
  const s = stagesOf(task(), { id: 's', status: 'idle' }, pipe([], { phase: 'waiting-for-session', suggestion: { kind: 'open-pr', text: '', at: 1 } }))
  expect(currentOf(s)).toMatchObject({ id: 'pr', state: 'needs-you' })
})

test('queue: start-now first, then oldest; shown with its place in line', () => {
  const ts = [task({ id: 'new', liveId: null, queued: true, createdAt: 3 }), task({ id: 'old', liveId: null, queued: true, createdAt: 1 }), task({ id: 'vip', liveId: null, queued: true, now: true, createdAt: 9 })]
  expect(queueOf(ts).map(t => t.id)).toEqual(['vip', 'old', 'new'])
  const byId = Object.fromEntries(workItems(ts, [], []).map(w => [w.id, w.current.detail]))
  expect(byId).toEqual({ vip: 'Starting now', old: 'In queue · #2', new: 'In queue · #3' })
})

test('activity line: last tool call, else text, else spinner', () => {
  const { activityOf } = require('../factoryView')
  expect(activityOf('⏺ Read(src/a.ts)\n  ⎿  Read 20 lines\n⏺ Update(src/lib/auth.ts)\n  ⎿  Updated\n✻ Pondering… (12s · esc to interrupt)')).toBe('Editing auth.ts')
  expect(activityOf('⏺ Bash(npm test -- auth)\n')).toBe('Running npm test -- auth')
  expect(activityOf('⏺ I will add retries next.')).toBe('I will add retries next.')
  expect(activityOf('some output\n✶ Thinking… (3s)')).toBe('Thinking…')
  expect(activityOf('⏺ Bash(sleep 20)\n⏺ Background command "Sleep 20" completed (exit code 0)')).toBe('Running sleep 20')
  expect(activityOf('')).toBe('')
})
