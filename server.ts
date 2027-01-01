import { createServer } from 'http'
import { parse } from 'url'
import path from 'path'
import os from 'os'
import { existsSync, statSync, mkdirSync, writeFileSync } from 'fs'
import { getGitRoot } from './src/lib/gitUtils'
import next from 'next'
import { WebSocketServer, WebSocket } from 'ws'
import { isAllowedRequest } from './src/lib/requestGuard'
import { v4 as uuid } from 'uuid'
import { liveSessionStore, LiveSessionStore } from './src/lib/liveSessionStore'
import { transcriptOf } from './src/lib/sessionPrs'
import { forkTranscript } from './src/lib/fork'
import { listSubagents, subagentsDir } from './src/lib/subagents'
import { spawnSession, writeToSession, submitLine, sendWhenReady, isRunning, resizeSession, killSession, onOutput, onStatusChange, onAnyStatusChange, onExitCommand, setWaker, lastOutputAt, onAnyPrUrlChange, onAnyRcUrlChange, onAnySessionId, getSerializedScreen, getLastKnownSize, findSessionIdSince, screenText } from './src/lib/ptyManager'
import { parseScreenQuestion, activityLine, decisionKind } from './src/lib/screenQuestion'
import { orgRegistry, DEFAULT_ORG_ID } from './src/lib/orgRegistry'
import { DEFAULT_BACKEND, availableBackends, getBackend } from './src/lib/backends'
import { meetingManager } from './src/lib/meetingManager'
import { pipelineEngine, type PipelineConfig, type PrReview } from './src/lib/pipelines'
import { keepAwake } from './src/lib/keepAwake'
import { startUsagePing } from './src/lib/installPing'
import { sessionWatch } from './src/lib/sessionWatch'
import { createWorktree, removeWorktree } from './src/lib/worktrees'
import { updateTask, listTasks } from './src/lib/taskStore'
import { activityOf } from './src/lib/factoryView'
import { factoryEngine, readFactory } from './src/lib/factory'
import { DATA_DIR } from './src/lib/dataDir'
import { runClaude } from './src/lib/meetingAssistant'
import { listDecisions } from './src/lib/factoryDecisions'
import { newChannelRequests, replyInThread } from './src/lib/slackBridge'
import type { LiveSession } from './src/lib/liveSessionStore'

// A missing CLI makes every session exit at once and sit "idle": say so instead.
function missingCli(backendId: unknown): string | null {
  const b = getBackend((backendId as string) || DEFAULT_BACKEND)
  if (availableBackends().some(x => x.id === b.id)) return null
  return b.id === 'claude'
    ? 'Claude Code is not installed. Install it (curl -fsSL https://claude.ai/install.sh | bash), run `claude` once to sign in, then try again.'
    : `${b.label} is not installed on this Mac (\`${b.bin}\` not found).`
}

// What the browser sees of a live session
const sessionView = (s: LiveSession) => ({ id: s.id, cwd: s.cwd, gitRoot: s.gitRoot ?? getGitRoot(s.cwd), // restored sessions may lack it (cached lookup)
  status: s.status, claudeSessionId: s.claudeSessionId, createdAt: s.createdAt, prUrl: s.prUrl, rcUrl: s.rcUrl ?? null, rc: !!s.rc, orgId: s.orgId, backend: s.backend ?? 'claude', limitResetAt: sessionWatch.limitResetAt.get(s.id) ?? null, stalledSince: sessionWatch.stalledSince.get(s.id) ?? null, worktree: s.worktree ? { branch: s.worktree.branch, repo: s.worktree.repo } : null })
import { slackWatchers } from './src/lib/slackWatchers'
import { saveDropped, quotePath } from './src/lib/dropFiles'
import { meetingStore, type ContextKind } from './src/lib/meetingStore'
import { sessionNameStore } from './src/lib/sessionNameStore'
import { firstUserMessageSync } from './src/lib/sessionStore'
import { realpathSync } from 'fs'

// Agent CLIs install to these folders, which a Terminal or Dock launch may not have
// on PATH yet (e.g. ~/.local/bin added to .zshrc after this shell started).
// Sessions and the "is it installed" check both read PATH.
process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(':').filter(Boolean),
  path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'])].join(':')

const PORT = Number(process.env.PORT) || 3030
const dev = process.env.NODE_ENV !== 'production'
// Compiled builds run from .server-dist/; the Next app lives one level up.
const appDir = existsSync(path.join(__dirname, 'package.json')) ? __dirname : path.join(__dirname, '..')
const app = next({ dev, dir: appDir })
const handle = app.getRequestHandler()

// Label for the Remote Control list on the phone: the user's saved name, else
// the session's first message, else the folder. (Folder was a bare hash.)
function rcNameFor(s: { id: string; cwd: string; claudeSessionId: string | null; orgId: string }, explicit?: string | null): string {
  if (explicit) return explicit
  const names = sessionNameStore.all()
  const saved = names[s.id] ?? (s.claudeSessionId ? names[s.claudeSessionId] : undefined)
  if (saved) return saved
  if (s.claudeSessionId) {
    const root = orgRegistry.get(s.orgId)?.configDir ?? path.join(process.env.HOME!, '.claude')
    let real = s.cwd; try { real = realpathSync(s.cwd) } catch {}
    const file = path.join(root, 'projects', real.replace(/\//g, '-'), `${s.claudeSessionId}.jsonl`)
    const first = firstUserMessageSync(file)
    if (first) return first.slice(0, 60)
  }
  return path.basename(s.cwd)
}

// Session renames waiting for the Claude prompt to be idle (see 'rename-live')
const pendingRenames = new Map<string, string>()
function flushRename(id: string) {
  const name = pendingRenames.get(id)
  if (!name) return
  pendingRenames.delete(id)
  submitLine(id, `/rename ${name}`)
}

app.prepare().then(async () => {
  // A restarted server can't resume audio capture — mark stale recordings
  meetingStore.markInterrupted()

  // Restore live sessions from previous server run.
  // Only the most recent AUTO_RESUME_CAP sessions are actually respawned with
  // --resume; the rest restore as idle (one click resumes them). Respawning
  // everything at once (observed: 87 simultaneous `claude` processes) pins the
  // machine for minutes and starves the dev server itself.
  const AUTO_RESUME_CAP = 15
  LiveSessionStore.backupSaved()
  const saved = LiveSessionStore.loadSaved().filter(s => s.cwd && existsSync(s.cwd))
  const autoResumeIds = new Set(
    [...saved].sort((a, b) => b.createdAt - a.createdAt).slice(0, AUTO_RESUME_CAP).map(s => s.id)
  )
  for (const s of saved) {
    // Pre-existing persisted entries from before orgId was added default to 'default'.
    const orgId = s.orgId ?? DEFAULT_ORG_ID
    const org = orgRegistry.get(orgId)
    const configDir = org?.configDir ?? null
    // Sessions with null claudeSessionId hadn't finished detection before this
    // restart — retroactively scan for the .jsonl Claude created since this
    // session's createdAt before giving up and marking it idle.
    const claudeSessionId = s.claudeSessionId ?? findSessionIdSince(s.cwd, s.createdAt, configDir)
    // Pre-existing persisted entries from before prUrl was added won't have it.
    const prUrl = s.prUrl ?? null
    if (claudeSessionId && autoResumeIds.has(s.id)) {
      liveSessionStore.add({ ...s, claudeSessionId, status: 'thinking', prUrl, orgId })
      // A spawn failure must not abort the restore loop — the store persists
      // on every add(), so bailing here wiped every not-yet-added session.
      try {
        spawnSession(s.id, s.cwd, claudeSessionId, configDir, s.model ?? org?.model, rcNameFor({ ...s, claudeSessionId, orgId }), s.backend, s.rc)
      } catch (e) {
        console.error(`restore: spawn failed for ${s.id}:`, e)
        liveSessionStore.setStatus(s.id, 'idle')
      }
      // Stagger even the capped spawns — a burst still spikes memory/CPU.
      await new Promise(r => setTimeout(r, 150))
    } else {
      liveSessionStore.add({ ...s, claudeSessionId, status: 'idle', prUrl, orgId })
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nextUpgrade: ((req: unknown, socket: unknown, head: unknown) => void) | undefined = (app as any).getUpgradeHandler?.()

  const server = createServer((req, res) => {
    if (!isAllowedRequest(req.headers)) { res.writeHead(403).end('Forbidden'); return }
    const parsedUrl = parse(req.url!, true)
    handle(req, res, parsedUrl)
  })

  const wss = new WebSocketServer({ noServer: true })
  const viewing = new Map<WebSocket, string>() // client → session it has open

  // Meeting events go to every connected client — a meeting isn't "attached"
  // like a terminal session; any open tab shows its state.
  pipelineEngine.start()

  // A new session (New session dialog, Board, Factory). A task with "ship" gets
  // the Factory's default pipeline right away.
  function startSession(o: { cwd?: string; worktree?: boolean; name?: string; orgId?: string; backend?: string; model?: string; rc?: boolean; prompt?: string; taskId?: string }): { id: string; cwd: string; gitRoot: string | null; orgId: string } | { error: string } {
    const noCli = missingCli(o.backend)
    if (noCli) return { error: noCli }
    let cwd = o.cwd || process.env.HOME!
    if (cwd === 'general') {
      cwd = path.join(process.env.HOME!, 'General', uuid().slice(0, 8))
      mkdirSync(cwd, { recursive: true })
    }
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { error: `Directory not found: ${cwd}` }
    // Isolated copy: new branch + worktree folder for this session
    let worktree: LiveSession['worktree']
    if (o.worktree) {
      try { worktree = createWorktree(cwd, o.name || path.basename(cwd)); cwd = worktree.path }
      catch (e) { return { error: /not a git repository/i.test(String((e as { stderr?: Buffer }).stderr ?? e)) ? 'That folder is not a git repository, so it can\'t get its own worktree.' : `Could not create a worktree: ${(e as Error).message}` } }
    }
    const orgId = o.orgId || DEFAULT_ORG_ID
    const org = orgRegistry.get(orgId)
    const id = uuid()
    const gitRoot = getGitRoot(cwd)
    // Name shown in the Claude mobile app / claude.ai Remote Control list
    const rcName = o.name || path.basename(cwd)
    const backend = o.backend || DEFAULT_BACKEND
    const model = o.model || org?.model || null
    const rc = !!o.rc
    liveSessionStore.add({ id, cwd, gitRoot, claudeSessionId: null, status: 'thinking', createdAt: Date.now(), prUrl: null, orgId, backend, model, rc, worktree })
    spawnSession(id, cwd, undefined, org?.configDir ?? null, model, rcName, backend, rc)
    if (o.taskId) {
      const task = updateTask(o.taskId, { liveId: id })
      if (task?.ship && gitRoot && backend === 'claude') {
        const d = readFactory().defaults
        pipelineEngine.create(id, { slackChannel: task.slackChannel ?? d.slackChannel, maxRounds: d.maxRounds, auto: d.auto, postMergeOn: d.auto.postMerge, postMergeChecks: d.postMergeChecks })
      }
    }
    // First prompt: sent only once Claude is at its input prompt
    if (o.prompt?.trim()) sendWhenReady(id, o.prompt.slice(0, 20000))
    return { id, cwd, gitRoot, orgId }
  }

  factoryEngine.launch = t => {
    const r = startSession({ cwd: t.cwd, worktree: t.worktree, name: t.title.slice(0, 60), orgId: t.orgId, prompt: t.details ? `${t.title}\n\n${t.details}` : t.title, taskId: t.id })
    if ('error' in r) return r.error
    sessionNameStore.set(r.id, t.title.slice(0, 60))
    const sessions = liveSessionStore.list().map(sessionView)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions })) })
    return null
  }
  // A Factory build holds a slot while its session runs and it has no PR yet
  const factoryBuilding = () => {
    const withPrs = new Set(pipelineEngine.list().filter(p => p.prs.length).map(p => p.liveId))
    return listTasks().filter(t => t.liveId && !t.done && !withPrs.has(t.liveId) && isRunning(t.liveId)).length
  }
  factoryEngine.busyCount = factoryBuilding
  factoryEngine.waitingOnYou = () => {
    const mine = new Set(listTasks().filter(t => t.liveId && !t.done).map(t => t.liveId))
    const steps = pipelineEngine.list().filter(p => mine.has(p.liveId) && (p.suggestion || p.prs.some(t => t.suggestion || t.state === 'needs-you'))).length
    return steps + listDecisions().filter(d => d.status === 'open').length
  }
  // Supervisor hooks: a session counts as waiting once its screen has been quiet 15s
  factoryEngine.waiting = id => {
    const s = liveSessionStore.get(id)
    if (s?.status !== 'waiting' || !isRunning(id) || Date.now() - (lastOutputAt.get(id) ?? 0) < 15_000) return null
    const screen = screenText(id)
    const q = parseScreenQuestion(screen)
    const tail = screen.split('\n').map(l => l.trimEnd()).filter(l => l.trim()).slice(-25).join('\n')
    return { kind: decisionKind(q), question: q?.text || tail, options: q?.options ?? [], screen }
  }
  factoryEngine.advise = (prompt, orgId) => {
    const org = orgRegistry.get(orgId) ?? orgRegistry.get(DEFAULT_ORG_ID)
    return runClaude(prompt, { cwd: DATA_DIR, configDir: org?.configDir ?? null, model: 'claude-sonnet-5-5', timeoutMs: 120_000 }).then(r => r.result)
  }
  factoryEngine.reply = (id, answer, menu) => { if (menu) writeToSession(id, answer); else submitLine(id, answer) }
  factoryEngine.readChannel = (ch, since, orgId) => newChannelRequests(ch, since, orgId)
  factoryEngine.ack = (link, text, orgId) => replyInThread(link, text, orgId)
  factoryEngine.start()
  // Factory rows show what each running agent is doing now; pushed every 2s when it changes
  let lastActivity = '{}'
  const heldActivity = new Map<string, { a: string; at: number }>()
  setInterval(() => {
    const activity: Record<string, string> = {}
    for (const t of listTasks()) if (t.liveId && !t.done && isRunning(t.liveId) && liveSessionStore.get(t.liveId)?.status !== 'waiting') {
      const a = activityOf(screenText(t.liveId, 40))
      const h = heldActivity.get(t.liveId)
      // A bare spinner word ("Perusing…") doesn't replace a real step seen in the last 10s
      if (a && /^[A-Z][a-z]+…$/.test(a) && h && !/^[A-Z][a-z]+…$/.test(h.a) && Date.now() - h.at < 10_000) activity[t.liveId] = h.a
      else if (a) { activity[t.liveId] = a; heldActivity.set(t.liveId, { a, at: Date.now() }) }
    }
    // Keep the last line 6s through brief gaps (between tool calls), so rows don't blink
    for (const [id, h] of heldActivity) {
      if (activity[id]) continue
      if (Date.now() - h.at < 6000 && isRunning(id)) activity[id] = h.a
      else heldActivity.delete(id)
    }
    const json = JSON.stringify(activity)
    if (json === lastActivity) return
    lastActivity = json
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'factory-activity', activity })) })
  }, 2000)
  slackWatchers.wake = (id) => {
    const s = liveSessionStore.get(id)
    if (!s?.claudeSessionId || missingCli(s.backend)) return false
    const org = orgRegistry.get(s.orgId)
    liveSessionStore.setStatus(id, 'thinking')
    spawnSession(id, s.cwd, s.claudeSessionId, org?.configDir ?? null, s.model ?? org?.model, rcNameFor(s), s.backend, s.rc)
    const sessions = liveSessionStore.list().map(sessionView)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions })) })
    return true
  }
  setWaker(slackWatchers.wake)
  // Sleep idle sessions: a waiting claude process holds ~250 MB. Asleep = stopped card,
  // woken by Resume, Chat view, Ship it or a Slack watcher. Skips open, Remote Control
  // and usage-limit sessions (those wait to auto-continue).
  // ponytail: fixed 60 min, make it a setting if people ask
  setInterval(() => {
    const open = new Set(viewing.values())
    // Factory sessions whose PRs wait on review or CI sleep after 10 min: the pipeline wakes them when there is work
    const factoryWaiting = new Set(listTasks().map(t => t.liveId).filter(id => id && pipelineEngine.list().some(p => p.liveId === id && p.prs.length)))
    for (const s of liveSessionStore.list()) {
      if (s.status !== 'waiting' || !isRunning(s.id) || s.rc || open.has(s.id) || sessionWatch.limitResetAt.has(s.id)) continue
      if (Date.now() - (lastOutputAt.get(s.id) ?? 0) < (factoryWaiting.has(s.id) ? 10 : 60) * 60_000) continue
      const t = s.claudeSessionId ? transcriptOf(s.claudeSessionId) : null
      if (t && listSubagents(subagentsDir(t, s.claudeSessionId!)).some(a => a.running)) continue // background subagents still working
      killSession(s.id)
    }
  }, 2 * 60_000)
  slackWatchers.start()
  keepAwake.start()
  startUsagePing()
  sessionWatch.start()
  // Limit / stall alerts go to every open window (desktop notification + card)
  sessionWatch.onAlert(a => {
    const sessions = liveSessionStore.list().map(sessionView)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) { c.send(JSON.stringify({ type: 'session-alert', ...a })); c.send(JSON.stringify({ type: 'sessions', sessions })) } })
  })
  slackWatchers.on((ev) => {
    const msg = JSON.stringify(ev)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg) })
  })
  onAnyStatusChange((id, status) => { if (status === 'waiting') flushRename(id); slackWatchers.sessionStatus(id, status) })
  // /exit in a session = done with it: archive the card, like the Archive button
  onExitCommand(id => {
    liveSessionStore.remove(id)
    const sessions = liveSessionStore.list().map(sessionView)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions })) })
  })
  pipelineEngine.on((ev) => {
    const msg = JSON.stringify(ev)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg) })
  })

  meetingManager.on((ev) => {
    const msg = JSON.stringify(ev)
    wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg) })
  })

  server.on('upgrade', (request, socket, head) => {
    if (!isAllowedRequest(request.headers)) { socket.destroy(); return }
    const { pathname } = parse(request.url!, true)
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (client) => {
        wss.emit('connection', client, request)
      })
    } else if (nextUpgrade) {
      nextUpgrade(request, socket, head)
    } else {
      socket.destroy()
    }
  })

  wss.on('connection', (ws: WebSocket) => {
    let currentSessionId: string | null = null
    let cleanupOutput: (() => void) | null = null
    let cleanupStatus: (() => void) | null = null

    function send(msg: object) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
    }

    // Lets the client track every session's status (not just the attached
    // one), so background-session completion can be surfaced in the sidebar
    // and trigger alerts/notifications regardless of what's currently open.
    send({ type: 'pipelines', items: pipelineEngine.list() })
    send({ type: 'slack-watchers', items: slackWatchers.list() })
    const cleanupAnyStatus = onAnyStatusChange((id, status) => send({ type: 'sessionStatus', id, status }))
    const cleanupAnyPrUrl = onAnyPrUrlChange((id, prUrl) => send({ type: 'sessionPrUrl', id, prUrl }))
    const cleanupAnyRcUrl = onAnyRcUrlChange((id, rcUrl) => send({ type: 'sessionRcUrl', id, rcUrl }))
    const cleanupAnySessionId = onAnySessionId((id, claudeSessionId) => send({ type: 'sessionClaudeId', id, claudeSessionId }))

    function attachToSession(sessionId: string) {
      cleanupOutput?.()
      cleanupStatus?.()
      currentSessionId = sessionId
      viewing.set(ws, sessionId)

      // Bring this session's PTY/headless-buffer size in line with the
      // client's actual viewport before snapshotting its screen state.
      const { cols, rows } = getLastKnownSize()
      resizeSession(sessionId, cols, rows)

      send({ type: 'clear' })
      const snapshot = getSerializedScreen(sessionId)
      if (snapshot) send({ type: 'output', data: snapshot })

      const session = liveSessionStore.get(sessionId)
      if (session) send({ type: 'status', status: session.status })

      cleanupOutput = onOutput(sessionId, (data) => send({ type: 'output', data }))
      cleanupStatus = onStatusChange(sessionId, (status) => send({ type: 'status', status }))
    }

    ws.on('message', (raw) => {
      let msg: { type: string; [k: string]: unknown }
      try { msg = JSON.parse(raw.toString()) } catch { return }

      if (msg.type === 'list') {
        send({ type: 'factory-activity', activity: JSON.parse(lastActivity) })
        send({ type: 'sessions', sessions: liveSessionStore.list().map(sessionView) })

      } else if (msg.type === 'create') {
        const r = startSession({ cwd: msg.cwd as string, worktree: msg.worktree === true, name: msg.name as string, orgId: msg.orgId as string, backend: msg.backend as string, model: msg.model as string, rc: !!msg.rc, prompt: msg.prompt as string, taskId: msg.taskId as string })
        if ('error' in r) { send({ type: 'error', message: r.error }); return }
        // claudeSessionId is known at spawn (--session-id): the Chat view needs it from the start
        send({ type: 'created', id: r.id, cwd: r.cwd, gitRoot: r.gitRoot, orgId: r.orgId, claudeSessionId: liveSessionStore.get(r.id)?.claudeSessionId ?? null })
        attachToSession(r.id)

      } else if (msg.type === 'resume') {
        const noCli = missingCli(msg.backend)
        if (noCli) { send({ type: 'error', message: noCli }); return }
        let cwd = (msg.cwd as string) || process.env.HOME!
        if (cwd === 'general') {
          cwd = path.join(process.env.HOME!, 'General', uuid().slice(0, 8))
          mkdirSync(cwd, { recursive: true })
        }
        const rawSessionId = msg.claudeSessionId as string
        if (!/^[a-f0-9-]{36}$/i.test(rawSessionId)) return
        // If already live and running, just attach — don't spawn a second PTY
        const existing = liveSessionStore.list().find(s => s.claudeSessionId === rawSessionId)
        if (existing) {
          // Resuming a RUNNING session with a different model = "move it to that
          // model": kill the PTY and fall through to the re-spawn below.
          const wantModel = (msg.model as string) || null
          if (existing.status !== 'idle' && wantModel && wantModel !== existing.model) {
            killSession(existing.id)
            liveSessionStore.setStatus(existing.id, 'idle')
          }
          if (liveSessionStore.get(existing.id)?.status === 'idle') {
            // PTY exited — re-spawn it on the same store entry. Always uses the
            // session's OWN stored org, never whatever orgId the client sent —
            // a resume must never silently move a session to a different org.
            const org = orgRegistry.get(existing.orgId)
            liveSessionStore.setStatus(existing.id, 'thinking')
            // Re-spawn on the session's OWN persisted backend/model, not the
            // client-sent backend. A client-sent model DOES win, so "Resume by ID"
            // with a different model picked moves the session to that model
            // (persisted, so later resumes stay on it).
            const model = (msg.model as string) || existing.model || org?.model || null
            if (model !== existing.model) { existing.model = model; liveSessionStore.add(existing) }
            spawnSession(existing.id, existing.cwd, rawSessionId, org?.configDir ?? null, model, rcNameFor(existing, msg.name as string | undefined), existing.backend, existing.rc)
          }
          send({ type: 'attached', id: existing.id, cwd: existing.cwd })
          attachToSession(existing.id)
          return
        }
        const orgId = (msg.orgId as string) || DEFAULT_ORG_ID
        const org = orgRegistry.get(orgId)
        const id = uuid()
        const gitRoot = getGitRoot(cwd)
        const rcName = (msg.name as string) || path.basename(cwd)
        const backend = (msg.backend as string) || DEFAULT_BACKEND
        const model = (msg.model as string) || org?.model || null
        liveSessionStore.add({ id, cwd, gitRoot, claudeSessionId: rawSessionId, status: 'thinking', createdAt: Date.now(), prUrl: null, orgId, backend, model, rc: !!msg.rc })
        spawnSession(id, cwd, rawSessionId, org?.configDir ?? null, model, rcNameFor({ id, cwd, claudeSessionId: rawSessionId, orgId }, msg.name as string | undefined), backend, !!msg.rc)
        send({ type: 'created', id, cwd, gitRoot, claudeSessionId: rawSessionId, orgId })
        attachToSession(id)

      } else if (msg.type === 'fork') {
        // New live session with the source's history up to message `at` (Chat view → Fork from here)
        const src = liveSessionStore.get(msg.liveId as string)
        const at = String(msg.at ?? '')
        if (!src?.claudeSessionId || !/^[a-f0-9-]{36}$/i.test(at)) return
        if ((src.backend ?? 'claude') !== 'claude') { send({ type: 'error', message: 'Fork works for Claude sessions only' }); return }
        const file = transcriptOf(src.claudeSessionId)
        const newClaudeId = uuid()
        if (!file || !forkTranscript(file, at, newClaudeId)) { send({ type: 'error', message: 'Could not find that message in the conversation' }); return }
        const org = orgRegistry.get(src.orgId)
        const id = uuid()
        liveSessionStore.add({ id, cwd: src.cwd, gitRoot: src.gitRoot, claudeSessionId: newClaudeId, status: 'thinking', createdAt: Date.now(), prUrl: null, orgId: src.orgId, backend: src.backend, model: src.model, rc: false })
        spawnSession(id, src.cwd, newClaudeId, org?.configDir ?? null, src.model ?? org?.model, null, src.backend, false)
        send({ type: 'created', id, cwd: src.cwd, gitRoot: src.gitRoot, orgId: src.orgId, claudeSessionId: newClaudeId })
        attachToSession(id)
        const forked = liveSessionStore.list().map(sessionView)
        wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions: forked })) })

      } else if (msg.type === 'resume-all') {
        // Staggered so resuming dozens of sessions doesn't recreate the
        // restart-storm this replaces; clients get one list update at the end.
        ;(async () => {
          const idle = liveSessionStore.list().filter(s => s.status === 'idle' && s.claudeSessionId)
          for (const s of idle) {
            if (liveSessionStore.get(s.id)?.status !== 'idle') continue // resumed via click meanwhile
            const org = orgRegistry.get(s.orgId)
            liveSessionStore.setStatus(s.id, 'thinking')
            spawnSession(s.id, s.cwd, s.claudeSessionId!, org?.configDir ?? null, s.model ?? org?.model, rcNameFor(s), s.backend, s.rc)
            await new Promise(r => setTimeout(r, 300))
          }
          const updated = liveSessionStore.list().map(sessionView)
          wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions: updated })) })
        })()

      } else if (msg.type === 'attach') {
        const sessionId = msg.sessionId as string
        if (liveSessionStore.get(sessionId)) attachToSession(sessionId)

      } else if (msg.type === 'restart') {
        // Re-spawn a session's pty in place (same store entry, same model) —
        // e.g. to pick up flags like --remote-control after a config change.
        const target = liveSessionStore.get(msg.sessionId as string)
        if (target?.claudeSessionId) {
          killSession(target.id)
          const org = orgRegistry.get(target.orgId)
          liveSessionStore.setStatus(target.id, 'thinking')
          spawnSession(target.id, target.cwd, target.claudeSessionId, org?.configDir ?? null, target.model ?? org?.model, rcNameFor(target), target.backend, target.rc)
        }

      } else if (msg.type === 'set-rc') {
        // Toggle Remote Control for one session. Persisted; a running session
        // is re-spawned in place so the flag takes effect now.
        const target = liveSessionStore.get(msg.sessionId as string)
        if (target) {
          target.rc = !!msg.on
          liveSessionStore.add(target)
          if (target.status !== 'idle' && target.claudeSessionId) {
            killSession(target.id)
            const org = orgRegistry.get(target.orgId)
            liveSessionStore.setStatus(target.id, 'thinking')
            spawnSession(target.id, target.cwd, target.claudeSessionId, org?.configDir ?? null, target.model ?? org?.model, rcNameFor(target), target.backend, target.rc)
          }
          const updated = liveSessionStore.list().map(sessionView)
          wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions: updated })) })
        }

      } else if (msg.type === 'stop') {
        // Stop the pty but keep the card (idle, resumable) — unlike 'kill' (archive).
        const target = liveSessionStore.get(msg.sessionId as string)
        if (target) { killSession(target.id); liveSessionStore.setRcUrl(target.id, null) }

      } else if (msg.type === 'compact') {
        // One-click /compact for any session card (not just the attached one).
        const target = msg.sessionId as string
        if (liveSessionStore.get(target)) writeToSession(target, '/compact\r')

      } else if (msg.type === 'kill') {
        const targetId = msg.sessionId as string
        killSession(targetId)
        liveSessionStore.remove(targetId)
        const updated = liveSessionStore.list().map(sessionView)
        wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions: updated })) })

      } else if (msg.type === 'worktree-remove') {
        // Stops the session, deletes its worktree folder (branch kept). Conversation stays in History.
        const target = liveSessionStore.get(msg.sessionId as string)
        if (!target?.worktree) return
        killSession(target.id)
        try { removeWorktree(target.worktree) } catch (e) { send({ type: 'error', message: (e as Error).message }); return }
        liveSessionStore.remove(target.id)
        const updated = liveSessionStore.list().map(sessionView)
        wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({ type: 'sessions', sessions: updated })) })

      } else if (msg.type === 'paste-image') {
        if (!currentSessionId) return
        const base64 = msg.data as string
        const mimeType = (msg.mimeType as string) || 'image/png'
        const ext = mimeType.split('/')[1].replace('jpeg', 'jpg').split('+')[0]
        const tmpPath = path.join(os.tmpdir(), `claude-paste-${uuid().slice(0, 8)}.${ext}`)
        writeFileSync(tmpPath, Buffer.from(base64, 'base64'))
        writeToSession(currentSessionId, tmpPath)
        send({ type: 'image-pasted', path: tmpPath })

      } else if (msg.type === 'drop-files') {
        // Files dropped on the terminal: save copies (original names) and type their paths
        if (!currentSessionId || !Array.isArray(msg.files)) return
        const paths = saveDropped(msg.files as { name?: unknown; data?: unknown }[])
        if (paths.length) writeToSession(currentSessionId, paths.map(quotePath).join(' ') + ' ')
        send({ type: 'files-dropped', paths })

      } else if (msg.type === 'meeting-start') {
        const result = meetingManager.start((msg.title as string) ?? '', (msg.orgId as string) ?? DEFAULT_ORG_ID)
        if ('error' in result) send({ type: 'meeting-error', meetingId: null, message: result.error })
        else send({ type: 'meeting-started', meeting: result })

      } else if (msg.type === 'rename-live') {
        // Rename the running Claude conversation too, so Remote Control and
        // claude.ai show the title. Sent now if the prompt is idle, else on next idle.
        const name = String(msg.name ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80)
        const target = liveSessionStore.get(msg.id as string)
        if (name && target && (target.backend ?? 'claude') === 'claude') { // /rename is Claude-only
          pendingRenames.set(target.id, name)
          if (target.status === 'waiting') flushRename(target.id)
        }
      } else if (msg.type === 'pipeline-start') {
        const cfg = (msg.config ?? {}) as { slackChannel?: { id?: string; name?: string } | null; maxRounds?: number; auto?: object }
        const ch = cfg.slackChannel?.name ? { id: String(cfg.slackChannel.id ?? '').replace(/[^A-Z0-9]/gi, ''), name: cfg.slackChannel.name.replace(/^#/, '').slice(0, 80) } : null
        const result = pipelineEngine.create(msg.liveId as string, { slackChannel: ch, maxRounds: Number(cfg.maxRounds) || 3, auto: cfg.auto as PipelineConfig['auto'] })
        if ('error' in result) send({ type: 'pipeline-error', liveId: msg.liveId, message: result.error })
      } else if (msg.type === 'pipeline-add-pr') {
        const err = pipelineEngine.addPr(msg.id as string, String(msg.url ?? '').trim(), msg.review as PrReview | undefined)
        if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error })
      } else if (msg.type === 'pipeline-instruct') {
        const err = pipelineEngine.instruct(msg.id as string, String(msg.url ?? ''), String(msg.text ?? ''))
        if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error })
      } else if (msg.type === 'pipeline-pr-review') {
        const err = pipelineEngine.setPrReview(msg.id as string, String(msg.url ?? ''), (msg.review ?? { channel: null, reviewers: [] }) as PrReview)
        if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error })
      } else if (msg.type === 'watcher-create') {
        const c = (msg.channel ?? {}) as { id?: string; name?: string }
        const result = slackWatchers.create({
          channel: { id: String(c.id ?? '').replace(/[^A-Z0-9]/gi, ''), name: String(c.name ?? '').replace(/^#/, '').slice(0, 80) },
          liveId: (msg.liveId as string) || null, mode: msg.mode === 'auto' ? 'auto' : 'approve', intervalMin: Number(msg.intervalMin) || 5,
          orgId: typeof msg.orgId === 'string' && orgRegistry.get(msg.orgId) ? msg.orgId : DEFAULT_ORG_ID,
          knowledge: typeof msg.knowledge === 'string' ? msg.knowledge : '', instructions: typeof msg.instructions === 'string' ? msg.instructions : '',
        })
        if ('error' in result) send({ type: 'watcher-error', message: result.error })
        else slackWatchers.run(result.id)
      } else if (msg.type === 'watcher-stop') {
        slackWatchers.stop(msg.id as string)
      } else if (msg.type === 'watcher-update') {
        const err = slackWatchers.update(msg.id as string, (msg.patch ?? {}) as Parameters<typeof slackWatchers.update>[1])
        if (err) send({ type: 'watcher-error', message: err.error })
      } else if (msg.type === 'watcher-set-session') {
        slackWatchers.setSession(msg.id as string, (msg.liveId as string | null) || null)
      } else if (msg.type === 'watcher-run') {
        slackWatchers.run(msg.id as string)
      } else if (msg.type === 'watcher-send') {
        slackWatchers.send(msg.id as string, msg.permalink as string, String(msg.text ?? '')).then(err => { if (err) send({ type: 'watcher-error', message: err.error }) })
      } else if (msg.type === 'watcher-dismiss') {
        slackWatchers.dismiss(msg.id as string, msg.permalink as string)
      } else if (msg.type === 'watcher-delegate') {
        const err = slackWatchers.delegate(msg.id as string, msg.permalink as string)
        if (err) send({ type: 'watcher-error', message: err.error })
      } else if (msg.type === 'watcher-instruct') {
        const err = slackWatchers.instruct(msg.id as string, String(msg.text ?? ''))
        if (err) send({ type: 'watcher-error', message: err.error })
      } else if (msg.type === 'watcher-redraft') {
        slackWatchers.redraft(msg.id as string, msg.permalink as string, msg.hint as string | undefined)
      } else if (msg.type === 'pipeline-act') {
        // The one place an automation's message reaches a session: your click
        const err = pipelineEngine.act(msg.id as string, (msg.prUrl as string) || null)
        if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error })
      } else if (msg.type === 'pipeline-find-prs') {
        pipelineEngine.findPrsNow(msg.id as string).then(r => send({ type: 'pipeline-found-prs', id: msg.id, ...r }))
      } else if (msg.type === 'pipeline-mark-ready') {
        pipelineEngine.markReady(msg.id as string, String(msg.url ?? '')).then(err => { if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error }) })
      } else if (msg.type === 'pipeline-remove-pr') {
        const err = pipelineEngine.removePr(msg.id as string, String(msg.url ?? ''), msg.reopen === true)
        if (err) send({ type: 'pipeline-error', liveId: msg.liveId, message: err.error })
      } else if (msg.type === 'pipeline-post-merge') {
        pipelineEngine.setPostMerge(msg.id as string, msg.on === true, typeof msg.checks === 'string' ? msg.checks : undefined)
      } else if (msg.type === 'pipeline-auto') {
        pipelineEngine.setAuto(msg.id as string, (msg.auto ?? {}) as object)
      } else if (msg.type === 'pipeline-dismiss') {
        pipelineEngine.dismiss(msg.id as string, (msg.prUrl as string) || null)
      } else if (msg.type === 'pipeline-remove') {
        pipelineEngine.remove(msg.id as string)
      } else if (msg.type === 'pipeline-stop') {
        pipelineEngine.stop(msg.id as string)
      } else if (msg.type === 'meeting-resume') {
        const result = meetingManager.resume(msg.meetingId as string)
        if ('error' in result) send({ type: 'meeting-error', meetingId: msg.meetingId ?? null, message: result.error })
        else send({ type: 'meeting-started', meeting: result })
      } else if (msg.type === 'meeting-stop') {
        // stop() emits a 'meeting-status' (ended) itself, but if it throws
        // before that (e.g. ffmpeg teardown rejects) the UI would be stuck
        // showing "recording" forever — surface the failure so it isn't silent.
        meetingManager.stop(msg.meetingId as string).catch(err => {
          send({ type: 'meeting-error', meetingId: msg.meetingId as string, message: `Failed to stop meeting: ${err instanceof Error ? err.message : 'unknown'}` })
        })

      } else if (msg.type === 'meeting-ask') {
        meetingManager.ask(msg.meetingId as string, msg.question as string)

      } else if (msg.type === 'meeting-add-context') {
        const kinds = ['text', 'link', 'slack', 'session', 'meeting']
        if (typeof msg.meetingId === 'string' && kinds.includes(msg.kind as string) && typeof msg.value === 'string' && msg.value.trim() && msg.value.length <= 500_000) {
          meetingManager.addContext(msg.meetingId, msg.kind as ContextKind, msg.value)
        }
      } else if (msg.type === 'meeting-audio') {
        if (typeof msg.data === 'string') meetingManager.addAudio(msg.meetingId as string, msg.data)

      } else if (msg.type === 'send-to-live') {
        // User clicked "Ask session" on a Slack card: queue the text for when the session is idle
        const text = String(msg.text ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim().slice(0, 20000)
        if (text && liveSessionStore.get(msg.id as string)) {
          if (!isRunning(msg.id as string)) slackWatchers.wake(msg.id as string) // stopped session: resume, then send
          sendWhenReady(msg.id as string, text, 3 * 60 * 60_000)
        }

      } else if (msg.type === 'peek') {
        // Agents view: what every running session is doing or asking, read off its screen
        const items = liveSessionStore.list().filter(s => isRunning(s.id) && s.status !== 'idle').map(s => {
          const screen = screenText(s.id, 40)
          const question = s.status === 'waiting' ? parseScreenQuestion(screen) : null
          return { id: s.id, status: s.status, since: lastOutputAt.get(s.id) ?? s.createdAt, activity: activityLine(screen),
            question, kind: s.status === 'waiting' ? decisionKind(question) : null }
        })
        send({ type: 'peek', items })

      } else if (msg.type === 'factory-reply') {
        // Factory: a message to a running agent from its row (steers it; Claude queues it if busy)
        const target = liveSessionStore.get(msg.sessionId as string)
        const text = String(msg.text ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim().slice(0, 4000)
        if (target && text && isRunning(target.id)) { submitLine(target.id, text); send({ type: 'factory-replied', sessionId: target.id }) }
        else send({ type: 'error', message: 'That agent is not running. Open the session to resume it.' })

      } else if (msg.type === 'answer-menu') {
        // Decisions inbox: pick option N of the menu on that session's screen
        const target = msg.sessionId as string, n = String(msg.n ?? '')
        if (/^[1-9]$/.test(n) && liveSessionStore.get(target)?.status === 'waiting') writeToSession(target, n)

      } else if (msg.type === 'input') {
        if (currentSessionId) writeToSession(currentSessionId, msg.data as string)

      } else if (msg.type === 'resize') {
        if (currentSessionId) resizeSession(currentSessionId, msg.cols as number, msg.rows as number)
      }
    })

    ws.on('close', () => {
      viewing.delete(ws)
      cleanupOutput?.()
      cleanupStatus?.()
      cleanupAnyStatus()
      cleanupAnyPrUrl()
      cleanupAnyRcUrl(); cleanupAnySessionId()
    })
  })

  server.listen(PORT, '127.0.0.1', () => {
    const appUrl = `http://polyergon.localhost:${PORT}`
    if (process.env.POLYERGON_OPEN === '1') {
      // Own window (no tabs or address bar) when Chrome is installed; POLYERGON_WINDOW=browser opens a normal tab
      import('child_process').then(cp => {
        const chrome = '/Applications/Google Chrome.app'
        const [cmd, args] = process.platform !== 'darwin' ? ['xdg-open', [appUrl]]
          : process.env.POLYERGON_WINDOW !== 'browser' && existsSync(chrome) ? ['open', ['-na', chrome, '--args', `--app=${appUrl}`]]
          : ['open', [appUrl]]
        cp.spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
      })
    }
    console.log(`> Polyergon ready on ${appUrl}`)
  })
})
