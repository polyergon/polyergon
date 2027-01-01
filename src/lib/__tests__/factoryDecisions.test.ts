import { mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { openDecision, closeGone, listDecisions, parseAdvice, autoAnswer, advicePrompt, updateDecision } from '../factoryDecisions'
import type { Task } from '../taskStore'

const t: Task = { id: 't1', title: 'Add retries', details: 'Use exponential backoff', cwd: '/r', worktree: true, ship: true, orgId: 'default', liveId: 'L', done: false, createdAt: 1 }
const menu = [{ n: '1', label: 'Yes' }, { n: '2', label: 'No' }]

test('one decision per question; stale ones close when the session moves on', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'dec-')), 'd.json')
  const d = openDecision(t, 'L', 'permission', 'Run npm test?', menu, f)!
  expect(openDecision(t, 'L', 'permission', 'Run npm test?', menu, f)).toBeNull()
  closeGone('L', d.key, f)
  expect(listDecisions(f)[0].status).toBe('thinking')
  closeGone('L', null, f)
  expect(listDecisions(f)[0].status).toBe('gone')
})

test('only low-risk answers go out on their own, menu answers must be an option', () => {
  expect(autoAnswer({ action: 'answer', answer: '1', why: '', risk: 'low' }, { options: menu })).toBe('1')
  expect(autoAnswer({ action: 'answer', answer: '3', why: '', risk: 'low' }, { options: menu })).toBeNull()
  expect(autoAnswer({ action: 'answer', answer: '1', why: '', risk: 'high' }, { options: menu })).toBeNull()
  expect(autoAnswer({ action: 'escalate', answer: '2', why: '', risk: 'low' }, { options: menu })).toBeNull()
  expect(autoAnswer({ action: 'answer', answer: 'Use Postgres', why: '', risk: 'low' }, { options: [] })).toBe('Use Postgres')
})

test('advice parsing tolerates prose around the JSON and rejects junk', () => {
  expect(parseAdvice('Sure:\n{"action":"answer","answer":"1","why":"tests are safe","risk":"low"}')).toEqual({ action: 'answer', answer: '1', why: 'tests are safe', risk: 'low' })
  expect(parseAdvice('{"action":"maybe"}')).toBeNull()
  expect(parseAdvice('no json')).toBeNull()
})

test('your past answers are examples in the prompt', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'dec-')), 'd.json')
  const d = openDecision(t, 'L', 'question', 'Which DB?', [], f)!
  updateDecision(d.id, { status: 'answered', answer: 'Postgres' }, f)
  expect(advicePrompt(t, d, 'screen', listDecisions(f))).toContain('A (by the owner): Postgres')
})
