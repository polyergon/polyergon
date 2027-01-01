import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { createHash, randomUUID } from 'crypto'
import { DATA_DIR } from './dataDir'
import type { Task } from './taskStore'

// What a Factory agent asks, who answered it, and why. The supervisor answers
// what it safely can; the rest becomes a card in your decision inbox. Your
// answers are kept as examples for the supervisor's next calls.

export type DecisionKind = 'permission' | 'plan' | 'question' | 'turn'
export interface Advice { action: 'answer' | 'escalate' | 'none'; answer: string; why: string; risk: 'low' | 'high' }

export interface Decision {
  id: string
  key: string // same question on the same session = same decision
  taskId: string
  liveId: string
  title: string // the task
  kind: DecisionKind
  question: string
  options: { n: string; label: string }[]
  status: 'thinking' | 'open' | 'auto' | 'answered' | 'skipped' | 'gone'
  advice?: Advice
  answer?: string
  delivered?: boolean
  at: number
  answeredAt?: number
  agreed?: boolean // your answer matched the supervisor's recommendation
  audit?: boolean // an auto-answer picked for you to check
  audited?: boolean
}

const FILE = join(DATA_DIR, 'factory-decisions.json')
const KEEP = 500

export function listDecisions(file = FILE): Decision[] {
  try { const d = JSON.parse(readFileSync(file, 'utf-8')); return Array.isArray(d) ? d : [] } catch { return [] }
}
function save(list: Decision[], file: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(list.slice(-KEEP), null, 2))
}
export function updateDecision(id: string, patch: Partial<Decision>, file = FILE): Decision | null {
  const list = listDecisions(file)
  const d = list.find(x => x.id === id)
  if (!d) return null
  Object.assign(d, patch)
  save(list, file)
  return d
}

export const keyOf = (liveId: string, question: string, options: { label: string }[]) =>
  createHash('sha1').update(liveId + '\n' + question.trim() + '\n' + options.map(o => o.label).join('|')).digest('hex').slice(0, 16)

// A new waiting question on a Factory session → a 'thinking' decision (null if we already have it)
export function openDecision(t: Task, liveId: string, kind: DecisionKind, question: string, options: Decision['options'], file = FILE): Decision | null {
  const list = listDecisions(file)
  const key = keyOf(liveId, question, options)
  if (list.some(d => d.key === key && d.status !== 'gone')) return null
  const d: Decision = { id: randomUUID(), key, taskId: t.id, liveId, title: t.title, kind, question: question.slice(0, 4000), options, status: 'thinking', at: Date.now() }
  save([...list, d], file)
  return d
}

// The session moved on (you answered in the terminal, or it continued): close stale cards
export function closeGone(liveId: string, keepKey: string | null, file = FILE) {
  const list = listDecisions(file)
  let changed = false
  for (const d of list) if (d.liveId === liveId && (d.status === 'open' || d.status === 'thinking') && d.key !== keepKey) { d.status = 'gone'; changed = true }
  if (changed) save(list, file)
}

// The prompt for the supervisor. Past answers from you are the examples.
export function advicePrompt(t: Task, d: Pick<Decision, 'kind' | 'question' | 'options'>, screen: string, past: Decision[], rules = ''): string {
  const examples = past.filter(x => x.status === 'answered' && x.answer).slice(-15)
    .map(x => `- Q: ${x.question.replace(/\s+/g, ' ').slice(0, 200)}\n  A (by the owner): ${x.answer!.slice(0, 200)}`).join('\n')
  return [
    'You supervise a coding agent working on a task. The agent is waiting for input. Decide if you can answer for the owner.',
    `Task: ${t.title}${t.details ? `\n${t.details.slice(0, 3000)}` : ''}`,
    `What the agent shows (${d.kind}):\n${d.question}`,
    d.options.length ? `Options:\n${d.options.map(o => `${o.n}. ${o.label}`).join('\n')}` : '',
    `Recent terminal screen:\n${screen.slice(-3000)}`,
    examples ? `How the owner answered similar questions before:\n${examples}` : '',
    rules.trim() ? `The owner's rules (follow these first):\n${rules.trim().slice(0, 3000)}` : '',
    'Rules:',
    '- ANSWER when the task, the screen or the owner\'s past answers make the choice clear and it is low risk: reading files, running tests or builds, editing code in the task\'s repo, picking the obvious technical option, continuing the agreed plan.',
    '- ESCALATE (with your recommendation) when it touches production, deletes data or branches, uses secrets, spends money, sends messages to people (Slack, email, PR comments to humans), merges, force-pushes, changes scope, or is a product/UX choice the task does not settle. Also escalate when unsure.',
    '- NONE when the agent only finished its turn and asks nothing (the pipeline takes it from there).',
    '- For a numbered menu, the answer is the option number only. Otherwise a short reply the agent can act on.',
    'Reply with ONLY JSON: {"action":"answer"|"escalate"|"none","answer":"...","why":"one sentence","risk":"low"|"high"}',
  ].filter(Boolean).join('\n\n')
}

export function parseAdvice(text: string): Advice | null {
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    const a = JSON.parse(m[0])
    if (!['answer', 'escalate', 'none'].includes(a.action)) return null
    return { action: a.action, answer: String(a.answer ?? '').slice(0, 2000), why: String(a.why ?? '').slice(0, 500), risk: a.risk === 'low' ? 'low' : 'high' }
  } catch { return null }
}

// Hard rule, checked before the model: these always come to you, whatever it says
const MUST_ASK = /\b(merge|deploy|release|push|force|rebase|reset --hard|prod|production|secret|token|password|credential|api[_ -]?key|\.env\b|slack|email|send|post|comment|notify|delete|remove|rm -|drop|truncate|destroy|kubectl|terraform|helm|aws|gcloud|az |billing|payment|invoice|charge|sudo|chmod|curl|wget|ssh)/i
export const mustAsk = (d: Pick<Decision, 'question' | 'options'>) => MUST_ASK.test(d.question + ' ' + d.options.map(o => o.label).join(' '))

const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ')
export const sameAnswer = (a: string, b: string) => norm(a) === norm(b)

// How often the supervisor's recommendation matched your answer, per kind (shadow mode)
export function agreement(list: Decision[]): Record<DecisionKind, { n: number; agreed: number }> {
  const r = { permission: { n: 0, agreed: 0 }, plan: { n: 0, agreed: 0 }, question: { n: 0, agreed: 0 }, turn: { n: 0, agreed: 0 } }
  for (const d of list) if (d.agreed !== undefined) { r[d.kind].n++; if (d.agreed) r[d.kind].agreed++ }
  return r
}

// Only a low-risk 'answer' outside the hard rules is sent without you; a menu answer must be one of its options
export function autoAnswer(a: Advice, d: Pick<Decision, 'options' | 'question'>): string | null {
  if (a.action !== 'answer' || a.risk !== 'low' || !a.answer.trim() || mustAsk(d)) return null
  if (d.options.length) return d.options.some(o => o.n === a.answer.trim()) ? a.answer.trim() : null
  return a.answer.trim()
}
