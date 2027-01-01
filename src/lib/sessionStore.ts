import fs from 'fs'
import path from 'path'
import { DATA_DIR } from './dataDir'
import { createInterface } from 'readline'
import { getGitRoot } from './gitUtils'
import { orgRegistry } from './orgRegistry'

// ---------------------------------------------------------------------------
// Session metadata types (previously in sessionParser.ts)
// ---------------------------------------------------------------------------

interface ContentPart {
  type: string
  text?: string
}

export interface SessionMetadata {
  sessionId: string
  cwd: string | null
  messageCount: number
  lastTimestamp: string | null
  firstUserMessage: string | null
  // Started by `claude -p` (Polyergon's meeting assistant, Slack lookups…), not a person
  headless?: boolean
  // Claude's own title: /rename (custom-title) or its auto title (ai-title)
  title?: string | null
}

/**
 * Decode the encoded project directory name back to a path.
 * NOTE: This replacement is ambiguous — it cannot distinguish between
 * path separators and dashes that are part of directory/project names.
 */
export function decodeProjectPath(encoded: string): string {
  return encoded.replace(/-/g, '/')
}

// Only scan the first 20 lines — fast enough to get cwd + firstUserMessage
function extractSessionMetadata(content: string, sessionId: string, mtime: Date): SessionMetadata {
  let cwd: string | null = null
  let firstUserMessage: string | null = null
  let messageCount = 0
  let headless = false

  const lines = content.split('\n')
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line)
      if (entry.entrypoint === 'sdk-cli') headless = true
      if (entry.type === 'user' && entry.message?.role === 'user') {
        if (cwd === null && entry.cwd) cwd = entry.cwd
        const text: string = typeof entry.message.content === 'string'
          ? entry.message.content
          : entry.message.content?.[0]?.text ?? ''
        if (firstUserMessage === null && text) firstUserMessage = text.slice(0, 100)
        messageCount++
      } else if (entry.type === 'assistant' && entry.message?.role === 'assistant') {
        messageCount++
      }
    } catch { /* skip malformed lines */ }
  }

  return { sessionId, cwd, messageCount, lastTimestamp: mtime.toISOString(), firstUserMessage, headless }
}

// ---------------------------------------------------------------------------
// SessionSummary — the public type used by the UI
// ---------------------------------------------------------------------------

/**
 * projectPath is a best-effort decode of the encoded directory name.
 * It may be inaccurate for projects with hyphens in their path components.
 * Use `cwd` for the authoritative working directory.
 */
export interface SessionSummary extends SessionMetadata {
  projectPath: string
  projectEncoded: string
  filePath: string
  gitRoot: string | null
  orgId: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: string | null
  id?: string // transcript entry uuid; fork point
}

function messageOf(entry: { type?: string; uuid?: string; timestamp?: string; message?: { role?: string; content?: unknown } }): ChatMessage | null {
  if (entry.type === 'user' && entry.message?.role === 'user') {
    const c = entry.message.content as string | { text?: string }[] | undefined
    const text = typeof c === 'string' ? c : c?.[0]?.text ?? ''
    return text ? { role: 'user', content: text, timestamp: entry.timestamp ?? null } : null
  }
  if (entry.type === 'assistant' && entry.message?.role === 'assistant') {
    const parts = (entry.message.content ?? []) as ContentPart[]
    const text = parts.filter(p => p.type === 'text').map(p => p.text).join('')
    return text ? { role: 'assistant', content: text, timestamp: entry.timestamp ?? null, id: entry.uuid } : null
  }
  return null
}

// The last `keep` messages, reading only the end of the file (1 MB, doubling
// up to 32 MB until enough messages are found). For live views of huge transcripts.
export function getRecentMessages(filePath: string, keep = 30): ChatMessage[] {
  const size = fs.statSync(filePath).size
  let win = 1024 * 1024
  for (;;) {
    const len = Math.min(size, win)
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(filePath, 'r')
    try { fs.readSync(fd, buf, 0, len, size - len) } finally { fs.closeSync(fd) }
    const lines = buf.toString('utf-8').split('\n')
    if (len < size) lines.shift() // first line is cut
    const msgs: ChatMessage[] = []
    for (const line of lines) {
      if (!line.trim()) continue
      try { const m = messageOf(JSON.parse(line)); if (m) msgs.push(m) } catch { /* partial */ }
    }
    if (msgs.length >= keep || len >= size || win >= 32 * 1024 * 1024) return msgs.slice(-keep)
    win *= 2
  }
}

// Streams the transcript line by line and keeps only the last `keepLast`
// messages. Transcripts reach hundreds of MB (a 209 MB one exists); reading
// the whole file into a string OOM-killed the server even at an 8 GB heap.
export async function getSessionMessages(filePath: string, keepLast = 30): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = []
  const rl = createInterface({ input: fs.createReadStream(filePath, { encoding: 'utf-8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line)
      if (entry.type === 'user' && entry.message?.role === 'user') {
        const text: string = typeof entry.message.content === 'string'
          ? entry.message.content
          : entry.message.content?.[0]?.text ?? ''
        if (text) messages.push({ role: 'user', content: text, timestamp: entry.timestamp ?? null })
      } else if (entry.type === 'assistant' && entry.message?.role === 'assistant') {
        const parts: ContentPart[] = entry.message.content ?? []
        const text = parts.filter(p => p.type === 'text').map(p => p.text).join('')
        if (text) messages.push({ role: 'assistant', content: text, timestamp: entry.timestamp ?? null })
      }
      if (messages.length > keepLast) messages.shift()
    } catch { /* skip malformed */ }
  }
  return messages
}

// Cheap title for a transcript: first user message from its first 64KB.
export function firstUserMessageSync(filePath: string): string | null {
  try {
    const fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(65536)
    const n = fs.readSync(fd, buf, 0, 65536, 0)
    fs.closeSync(fd)
    const head = buf.subarray(0, n).toString('utf-8')
    return extractSessionMetadata(head.slice(0, head.lastIndexOf('\n') + 1), '', new Date(0)).firstUserMessage
  } catch { return null }
}

// Claude appends title entries as the session goes, so the newest is near the
// end: prefer the last /rename (custom-title), else the last auto title.
export function titleFromLines(text: string): string | null {
  let custom: string | null = null, ai: string | null = null
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const e = JSON.parse(line)
      if (e.type === 'custom-title' && e.customTitle) custom = String(e.customTitle)
      else if (e.type === 'ai-title' && e.aiTitle) ai = String(e.aiTitle)
    } catch { /* partial line */ }
  }
  return custom ?? ai
}

async function titleFromTail(filePath: string, size = 262144): Promise<string | null> {
  try {
    const fd = await fs.promises.open(filePath, 'r')
    const { size: total } = await fd.stat()
    const start = Math.max(0, total - size)
    const buf = Buffer.alloc(Math.min(size, total))
    const { bytesRead } = await fd.read(buf, 0, buf.length, start)
    await fd.close()
    return titleFromLines(buf.subarray(0, bytesRead).toString('utf-8'))
  } catch { return null }
}

// Every tab polls this every 30s, and /api/prs calls it too. Re-reading all
// transcripts each time (thousands, 320 KB each) blocked the server for seconds,
// so a file is re-read only when its mtime or size changed, and concurrent
// callers share one scan.
// Persisted, so a restart doesn't re-read ~24k transcripts (a cold scan took ~5 minutes)
const CACHE_FILE = path.join(DATA_DIR, 'history-cache.json')
const summaryCache: Map<string, { key: string; summary: SessionSummary }> = (() => {
  try { return new Map(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))) } catch { return new Map() }
})()
let inFlight: Promise<SessionSummary[]> | null = null

export function listAllSessions(): Promise<SessionSummary[]> {
  return inFlight ??= scanAllSessions().finally(() => { inFlight = null })
}

async function scanAllSessions(): Promise<SessionSummary[]> {
  // Collect all .jsonl files with their mtime first (cheap stat), across
  // every registered org's projects root.
  const files: { filePath: string; projectDir: string; sessionId: string; mtime: Date; size: number; orgId: string }[] = []

  for (const { orgId, root } of orgRegistry.projectRoots()) {
    let projectDirs: string[]
    try { projectDirs = await fs.promises.readdir(root) } catch { continue }

    for (const projectDir of projectDirs) {
      const projectFullPath = path.join(root, projectDir)
      let dirStat: fs.Stats
      try { dirStat = await fs.promises.stat(projectFullPath) } catch { continue }
      if (!dirStat.isDirectory()) continue

      for (const file of await fs.promises.readdir(projectFullPath)) {
        if (!file.endsWith('.jsonl')) continue
        const filePath = path.join(projectFullPath, file)
        try {
          const s = await fs.promises.stat(filePath)
          files.push({ filePath, projectDir, sessionId: file.replace('.jsonl', ''), mtime: s.mtime, size: s.size, orgId })
        } catch { /* skip */ }
      }
    }
  }

  // Parse metadata from the first 64 KB of each file (covers large preambles)
  const READ_SIZE = 65536
  const summaries: SessionSummary[] = []
  const seen = new Set<string>()
  // At most 32 files open at once: all ~24k at once held ~320 KB of buffers each (7+ GB) on a cold cache
  let next = 0
  const one = async ({ filePath, projectDir, sessionId, mtime, size, orgId }: typeof files[number]) => {
    seen.add(filePath)
    const key = `${mtime.getTime()}:${size}:${orgId}`
    const hit = summaryCache.get(filePath)
    if (hit?.key === key) { summaries.push(hit.summary); return }
    try {
      const fd = await fs.promises.open(filePath, 'r')
      const buf = Buffer.alloc(READ_SIZE)
      const { bytesRead } = await fd.read(buf, 0, READ_SIZE, 0)
      await fd.close()
      const head = buf.subarray(0, bytesRead).toString('utf-8')
      // Trim last (possibly incomplete) line
      const content = head.slice(0, head.lastIndexOf('\n') + 1)
      const metadata = extractSessionMetadata(content, sessionId, mtime)
      metadata.title = await titleFromTail(filePath)
      const gitRoot = metadata.cwd ? getGitRoot(metadata.cwd) : null
      const summary = { ...metadata, projectPath: decodeProjectPath(projectDir), projectEncoded: projectDir, filePath, gitRoot, orgId }
      summaryCache.set(filePath, { key, summary })
      summaries.push(summary)
    } catch { /* skip unreadable */ }
  }
  await Promise.all(Array.from({ length: Math.min(32, files.length) }, async () => { while (next < files.length) await one(files[next++]) }))
  for (const k of summaryCache.keys()) if (!seen.has(k)) summaryCache.delete(k)
  fs.promises.writeFile(CACHE_FILE, JSON.stringify([...summaryCache])).catch(() => {})

  return summaries.sort((a, b) => {
    const ta = a.lastTimestamp ?? ''
    const tb = b.lastTimestamp ?? ''
    return tb > ta ? 1 : tb < ta ? -1 : 0
  })
}
