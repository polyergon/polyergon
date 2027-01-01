import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { randomUUID } from 'crypto'
import { DATA_DIR } from './dataDir'
import { listTasks, addTask, updateTask, type Task } from './taskStore'
import { DEFAULT_AUTO, type AutoSteps } from './pipelineView'
import type { SlackChannel } from './slackBridge'
import { queueOf } from './factoryView'
import { listDecisions, openDecision, closeGone, updateDecision, advicePrompt, parseAdvice, autoAnswer, keyOf, type DecisionKind } from './factoryDecisions'

// The Factory: work comes in (typed, a Slack channel, later Linear), lands as a
// queued task, and the server starts it right away with the default pipeline.
// Config is read from disk on every tick: the API routes and the server load
// separate module copies, so the file is the only shared state.

export interface FactoryDefaults {
  auto: AutoSteps // which pipeline steps run on their own
  maxRounds: number // review rounds and CI fixes, each, per PR
  slackChannel: SlackChannel | null // where each PR is posted for review
  postMergeChecks: string
  maxParallel: number // builds at once; the rest wait in the queue
  supervisor: boolean // an agent recommends an answer on every card
  autoKinds: DecisionKind[] // kinds it may answer on its own; empty = shadow mode (recommend only)
  rules: string // your written rules for the supervisor
  paused: boolean // stop switch: no new work, no Slack intake, no answers on its own
  maxWaiting: number // attention cap: no new work starts while this many items wait on you
}

export interface FactorySource {
  id: string
  kind: 'slack'
  channel: SlackChannel
  cwd: string // repo the work goes to
  epic: string
  orgId: string
  status: 'running' | 'stopped'
  intervalMin: number
  lastRunAt: number
  startedAt: number
  seen: string[] // permalinks already turned into tasks
  log: { t: number; text: string; link?: string }[]
}

export interface FactoryConfig { defaults: FactoryDefaults; sources: FactorySource[] }

export const DEFAULT_FACTORY: FactoryDefaults = { auto: { ...DEFAULT_AUTO }, maxRounds: 3, slackChannel: null, postMergeChecks: '', maxParallel: 5, supervisor: true, autoKinds: [], rules: '', paused: false, maxWaiting: 8 }
const FILE = join(DATA_DIR, 'factory.json')

export function readFactory(file = FILE): FactoryConfig {
  try {
    const c = JSON.parse(readFileSync(file, 'utf-8'))
    return { defaults: { ...DEFAULT_FACTORY, ...c.defaults, auto: { ...DEFAULT_AUTO, ...c.defaults?.auto } }, sources: Array.isArray(c.sources) ? c.sources : [] }
  } catch { return { defaults: { ...DEFAULT_FACTORY, auto: { ...DEFAULT_AUTO } }, sources: [] } }
}

export function writeFactory(c: FactoryConfig, file = FILE) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(c, null, 2))
}

export function addSource(input: Pick<FactorySource, 'channel' | 'cwd' | 'epic' | 'orgId'> & { intervalMin?: number }, file = FILE): FactorySource {
  const c = readFactory(file)
  const s: FactorySource = { id: randomUUID(), kind: 'slack', channel: input.channel, cwd: input.cwd, epic: input.epic.trim(), orgId: input.orgId || 'default', status: 'running', intervalMin: Math.max(2, input.intervalMin ?? 5), lastRunAt: 0, startedAt: Date.now(), seen: [], log: [] }
  c.sources.push(s)
  writeFactory(c, file)
  return s
}

export function updateSource(id: string, fn: (s: FactorySource) => void, file = FILE) {
  const c = readFactory(file)
  const s = c.sources.find(x => x.id === id)
  if (s) { fn(s); s.log = s.log.slice(-50); writeFactory(c, file) }
  return s ?? null
}

// A Slack request as a task title: its first line, trimmed
export const titleOf = (text: string) => {
  const line = text.replace(/<[^>|]+\|([^>]+)>/g, '$1').split('\n').map(l => l.trim()).find(Boolean) ?? 'Slack request'
  return line.length > 90 ? line.slice(0, 87) + '…' : line
}

export interface SlackRequest { permalink: string; author: string; text: string }

// Turn new requests into queued tasks; returns the ones created
export function intake(src: FactorySource, reqs: SlackRequest[], file = FILE, tasksFile?: string): Task[] {
  const fresh = reqs.filter(r => r.permalink && !src.seen.includes(r.permalink))
  const made = fresh.map(r => addTask({
    title: titleOf(r.text),
    details: `Request from ${r.author} in #${src.channel.name}: ${r.permalink}\n\n${r.text}`,
    cwd: src.cwd, worktree: src.cwd !== 'general', orgId: src.orgId, epic: src.epic,
    ship: src.cwd !== 'general', queued: true, source: { kind: 'slack', link: r.permalink, who: r.author },
  }, tasksFile))
  updateSource(src.id, s => {
    s.seen = [...s.seen, ...fresh.map(r => r.permalink)].slice(-500)
    s.lastRunAt = Date.now()
    for (const t of made) s.log.push({ t: Date.now(), text: `New task: ${t.title}`, link: t.source?.link })
  }, file)
  return made
}

class FactoryEngine {
  // Set by the server: starts a session for the task with the default pipeline; returns an error or null
  launch: (t: Task, defaults: FactoryDefaults) => string | null = () => 'Not ready'
  // Set by the server: how many Factory builds run now (a session working, no PR yet)
  busyCount: () => number = () => 0
  // Set by the server: open decisions + pipeline steps that wait for your click
  waitingOnYou: () => number = () => 0
  // Set by the server (Slack connector calls)
  readChannel: (channel: SlackChannel, sinceIso: string, orgId: string) => Promise<SlackRequest[]> = async () => []
  ack: (permalink: string, text: string, orgId: string) => Promise<void> = async () => {}
  // Set by the server: what a Factory session waits for (null = not waiting), its advice call and the reply
  waiting: (liveId: string) => { kind: DecisionKind; question: string; options: { n: string; label: string }[]; screen: string } | null = () => null
  advise: (prompt: string, orgId: string) => Promise<string> = async () => ''
  reply: (liveId: string, answer: string, menu: boolean) => void = () => {}
  private advising = 0
  private busy = new Set<string>()
  private started = false

  start() {
    if (this.started) return
    this.started = true
    setInterval(() => this.tick(), 5000)
  }

  tick() {
    const { defaults, sources } = readFactory()
    // Two caps: build slots, and your attention (new work would only add cards you can't get to)
    let free = defaults.paused || this.waitingOnYou() >= defaults.maxWaiting ? 0 : defaults.maxParallel - this.busyCount()
    for (const t of queueOf(listTasks())) {
      if ((!t.now || defaults.paused) && free <= 0) break
      free--
      const err = this.launch(t, defaults)
      updateTask(t.id, err ? { queued: false, error: err } : { queued: false, error: undefined })
    }
    this.supervise(defaults)
    for (const s of sources) {
      if (defaults.paused || s.status !== 'running' || this.busy.has(s.id) || Date.now() - s.lastRunAt < s.intervalMin * 60_000) continue
      this.busy.add(s.id)
      // First look: only what was posted after the source was added
      const since = new Date(Math.max(s.lastRunAt, s.startedAt) - 60_000).toISOString()
      this.readChannel(s.channel, since, s.orgId)
        .then(reqs => intake(s, reqs))
        .then(made => Promise.all(made.map(t => this.ack(t.source!.link!, `On it. I started working on this (Polyergon Factory) and will post the PR here.`, s.orgId).catch(() => {}))))
        .catch(e => updateSource(s.id, x => { x.lastRunAt = Date.now(); x.log.push({ t: Date.now(), text: `Could not read #${s.channel.name}: ${(e as Error).message}` }) }))
        .finally(() => this.busy.delete(s.id))
    }
  }

  // Each waiting Factory session: the supervisor answers what is safe, the rest waits in your inbox
  supervise(defaults: FactoryDefaults) {
    const all = listDecisions()
    for (const d of all.filter(x => x.status === 'answered' && !x.delivered && x.answer)) {
      // Only into the same question: if the session moved on, your answer no longer applies
      const w = this.waiting(d.liveId)
      if (w && keyOf(d.liveId, w.question, w.options) === d.key) { this.reply(d.liveId, d.answer!, d.options.length > 0); updateDecision(d.id, { delivered: true }) }
      else if (w || !listTasks().some(t => t.liveId === d.liveId && !t.done)) updateDecision(d.id, { status: 'gone' })
    }
    for (const t of listTasks().filter(x => x.liveId && !x.done)) {
      const w = this.waiting(t.liveId!)
      if (!w) { closeGone(t.liveId!, null); continue }
      closeGone(t.liveId!, keyOf(t.liveId!, w.question, w.options))
      if (this.advising >= 3) continue
      const d = openDecision(t, t.liveId!, w.kind, w.question, w.options)
      if (!d) continue
      if (!defaults.supervisor) { updateDecision(d.id, { status: 'open' }); continue }
      this.advising++
      this.advise(advicePrompt(t, d, w.screen, all, defaults.rules), t.orgId)
        .then(text => {
          const a = parseAdvice(text)
          // Shadow mode unless you turned on this kind; re-read so the stop switch wins mid-call
          const now = readFactory().defaults
          const auto = a && now.supervisor && !now.paused && now.autoKinds.includes(d.kind) ? autoAnswer(a, d) : null
          if (a?.action === 'none' && d.kind === 'turn') updateDecision(d.id, { status: 'gone', advice: a })
          else if (auto) { this.reply(d.liveId, auto, d.options.length > 0); updateDecision(d.id, { status: 'auto', advice: a!, answer: auto, delivered: true, answeredAt: Date.now(), audit: Math.random() < 0.2 }) }
          else updateDecision(d.id, { status: 'open', ...(a ? { advice: a } : {}) })
        })
        .catch(() => updateDecision(d.id, { status: 'open' }))
        .finally(() => { this.advising-- })
    }
  }
}

declare global { var __factoryEngine: FactoryEngine | undefined }
export const factoryEngine: FactoryEngine = global.__factoryEngine ?? (global.__factoryEngine = new FactoryEngine())
