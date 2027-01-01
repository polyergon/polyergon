import { mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { openDecision, closeGone, listDecisions, parseAdvice, autoAnswer, advicePrompt, updateDecision, mustAsk, agreement } from '../factoryDecisions'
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
  expect(autoAnswer({ action: 'answer', answer: '1', why: '', risk: 'low' }, { options: menu, question: 'Run npm test?' })).toBe('1')
  expect(autoAnswer({ action: 'answer', answer: '3', why: '', risk: 'low' }, { options: menu, question: 'Run npm test?' })).toBeNull()
  expect(autoAnswer({ action: 'answer', answer: '1', why: '', risk: 'high' }, { options: menu, question: 'Run npm test?' })).toBeNull()
  expect(autoAnswer({ action: 'escalate', answer: '2', why: '', risk: 'low' }, { options: menu, question: 'Run npm test?' })).toBeNull()
  expect(autoAnswer({ action: 'answer', answer: 'Use Postgres', why: '', risk: 'low' }, { options: [], question: 'Which library?' })).toBe('Use Postgres')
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

test('hard rules: merges, pushes, prod, secrets and messages never go out on their own', () => {
  const yes = { action: 'answer' as const, answer: '1', why: '', risk: 'low' as const }
  for (const q of ['Run gh pr merge 12?', 'git push --force origin main', 'psql $PROD_DATABASE_URL', 'Read .env for the API key?', 'Post this in Slack?', 'rm -rf dist'])
    expect(autoAnswer(yes, { options: menu, question: q })).toBeNull()
  expect(mustAsk({ question: 'Run npm test?', options: menu })).toBe(false)
})

test('shadow mode: agreement per kind, and your rules go into the prompt', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'dec-')), 'd.json')
  const a = openDecision(t, 'L', 'permission', 'Run npm test?', menu, f)!
  const b = openDecision(t, 'L', 'permission', 'Run npm run lint?', menu, f)!
  updateDecision(a.id, { agreed: true }, f)
  updateDecision(b.id, { agreed: false }, f)
  expect(agreement(listDecisions(f)).permission).toEqual({ n: 2, agreed: 1 })
  expect(advicePrompt(t, a, '', [], 'Never touch the billing module')).toContain('Never touch the billing module')
})
