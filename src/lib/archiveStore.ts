import { DATA_DIR } from './dataDir'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { LiveSession } from './liveSessionStore'

// Sessions the user archived (Archive in a card's menu, or /exit). Archiving
// takes the card off Live; this list is what the Live pane's "Archived"
// section shows, so a session can be put back exactly as it was: same id
// (so its name and folder come back too), folder, org, backend and model.
// The conversation itself is Claude's own transcript and is never touched here.

export type ArchivedSession = Pick<LiveSession, 'id' | 'cwd' | 'gitRoot' | 'claudeSessionId' | 'createdAt' | 'prUrl' | 'orgId' | 'backend' | 'model' | 'rc' | 'worktree'> & {
  claudeSessionId: string
  archivedAt: number
}

const FILE = join(DATA_DIR, 'archived-sessions.json')
const CAP = 300 // oldest drop off; they stay in History

export class ArchiveStore {
  private items: ArchivedSession[]

  // Tests pass an isolated path so they never touch the user's real data.
  constructor(private file: string = FILE) {
    try {
      const d = JSON.parse(readFileSync(file, 'utf-8'))
      this.items = Array.isArray(d) ? d.filter(x => x && x.id && x.cwd && x.claudeSessionId) : []
    } catch { this.items = [] }
  }

  // Newest first
  list(): ArchivedSession[] {
    return [...this.items]
  }

  // A session with no Claude session id has nothing to resume, so it isn't kept.
  add(s: LiveSession, now = Date.now()): boolean {
    if (!s.claudeSessionId) return false
    const entry: ArchivedSession = {
      id: s.id, cwd: s.cwd, gitRoot: s.gitRoot, claudeSessionId: s.claudeSessionId, createdAt: s.createdAt,
      prUrl: s.prUrl, orgId: s.orgId, backend: s.backend, model: s.model, rc: s.rc, worktree: s.worktree, archivedAt: now,
    }
    this.items = [entry, ...this.items.filter(x => x.id !== s.id && x.claudeSessionId !== s.claudeSessionId)].slice(0, CAP)
    this.save()
    return true
  }

  // Removes and returns the entry (Restore)
  take(id: string): ArchivedSession | undefined {
    const found = this.items.find(x => x.id === id)
    if (found) this.remove(x => x.id === id)
    return found
  }

  // "Remove from list": the conversation stays in History
  forget(id: string): boolean {
    return this.remove(x => x.id === id)
  }

  // The same conversation was opened again some other way (History, ⌘K, Resume by ID)
  forgetClaudeSession(claudeSessionId: string): boolean {
    return this.remove(x => x.claudeSessionId === claudeSessionId)
  }

  private remove(match: (x: ArchivedSession) => boolean): boolean {
    const before = this.items.length
    this.items = this.items.filter(x => !match(x))
    if (this.items.length === before) return false
    this.save()
    return true
  }

  private save() {
    try {
      mkdirSync(join(this.file, '..'), { recursive: true })
      writeFileSync(this.file, JSON.stringify(this.items))
    } catch {}
  }
}

declare global { var __archiveStore: ArchiveStore | undefined }
export const archiveStore: ArchiveStore = global.__archiveStore ?? (global.__archiveStore = new ArchiveStore())
