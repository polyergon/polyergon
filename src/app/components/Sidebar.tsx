'use client'
import { AppRail, type RailItem } from './AppRail'
import { withOrg } from '@/lib/activeOrg'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { SessionSummary } from '@/lib/sessionStore'
import type { SessionFolders } from '@/lib/sessionFolderStore'
import type { LiveSessionInfo, SessionStatus, ArchivedSessionInfo } from '@/hooks/useTerminal'
import type { PrSessionEntry, PrStatus } from '@/lib/prTypes'
import type { PrInbox, InboxPr } from '@/lib/ghInbox'
import { repoInOrg } from '@/lib/orgFilter'
import { useSessionNames } from '@/hooks/useSessionNames'
import type { Note } from '@/lib/notesStore'
import { findDueReminder } from '@/lib/reminders'
import { OrgsDialog } from './OrgsDialog'
import { SETTINGS_CHANGED_EVENT } from '@/hooks/useDesktopNotifications'
import type { Pipeline } from '@/lib/pipelines'
import { pipelineSummary, isRunning } from '@/lib/pipelineView'
import type { Org } from '@/lib/orgRegistry'
import type { Meeting } from '@/lib/meetingStore'
import type { UsageReport, OrgUsage } from '@/lib/usageStore'
import { notificationsEnabled } from '@/hooks/useDesktopNotifications'

// Session status: blue = working, green dot + label = needs you, gray = idle.
const STATUS_DOT: Record<SessionStatus, string> = {
  thinking: 'border-2 border-blue-400 border-t-transparent animate-spin motion-reduce:animate-none',
  waiting:  'bg-emerald-400',
  idle:     'bg-gray-600',
}

const STATUS_LABEL: Record<SessionStatus, string> = {
  thinking: 'thinking…',
  waiting:  'waiting for input',
  idle:     'idle',
}

const STATUS_TEXT: Record<SessionStatus, string> = {
  thinking: 'text-blue-300',
  waiting:  'text-emerald-300',
  idle:     'text-gray-500',
}

export type SidebarTab = 'live' | 'history' | 'prs' | 'notes' | 'meetings' | 'usage' | 'skills' | 'slack' | 'automations'
// Tabs that show a list in the sidebar column; the others are full pages
export const LIST_TABS: SidebarTab[] = ['live', 'history', 'prs', 'usage']
// Board, Agents and Settings take the whole page, so the list column steps aside.
const FULL_PAGE = ['board', 'agents', 'settings']
export const listVisible = (tab: SidebarTab, viewMode: string) =>
  LIST_TABS.includes(tab) && !FULL_PAGE.includes(viewMode)

interface Props {
  tab: SidebarTab
  onTab: (t: SidebarTab) => void
  viewMode: string // page view; highlights Board / Settings in the rail
  liveSessions: LiveSessionInfo[]
  orgs: Org[]
  activeOrgId: string // 'all' or an org id — scopes every tab
  onSwitchOrg: (id: string) => void
  historySessions: SessionSummary[]
  historyLoading: boolean
  activeSessionId: string | null
  selectedHistoryId: string | null
  sessionNameOverrides?: Record<string, string>
  onAttachLive: (id: string) => void
  onKillLive: (id: string) => void
  archivedSessions?: ArchivedSessionInfo[]
  onRestoreArchived?: (id: string) => void
  onForgetArchived?: (id: string) => void
  onRemoveWorktree: (id: string) => void
  onReview: (id: string) => void
  onDeleteLive: (id: string, claudeSessionId: string | null) => void
  onResumeLive: (id: string) => void
  onResumeAll: () => void
  onCompact: (id: string) => void
  onSetRemote: (id: string, on: boolean) => void
  onNewSession: () => void
  onSelectHistory: (sessionId: string, cwd: string | null, orgId?: string) => void
  onDeleteSession: (sessionId: string) => void
  inbox: PrInbox | null
  inboxLoading: boolean
  inboxRefreshing: boolean
  onRefreshInbox: () => void
  onOpenPrDashboard: () => void
  meetings: Meeting[]
  selectedMeetingId: string | null
  onSelectMeeting: (id: string) => void
  onRecordMeeting: () => void
  onOpenMeetingLibrary: () => void
  pipelines: Pipeline[]
  onOrgsChanged: () => void
  onRenameLive: (id: string, name: string) => void
  notes: Note[]
  setNotes: (updater: (prev: Note[]) => Note[]) => void
  onOpenNotes: (id: string | null) => void
  onOpenSkills: (name: string | null) => void
  onOpenSettings: () => void
  onOpenBoard: () => void
  onOpenAgents: () => void
  onOpenSlack?: () => void // undefined = Slack not set up for this org: tab hidden
  onOpenAutomations: () => void
  onHome: () => void
  selectedNoteId: string | null
  selectedSkill: string | null
  skillsVersion: number
  onAutomate: (liveId: string) => void
  usage: UsageReport | null
  onOpenUsage: () => void
}

function isPrActionable(status: PrStatus | null): boolean {
  return status?.state === 'OPEN' && (status.reviewDecision === 'CHANGES_REQUESTED' || status.checks === 'failing')
}

function getPrBadge(status: PrStatus | null): { label: string; className: string } {
  if (!status) return { label: 'Unknown', className: 'bg-gray-800 text-gray-500' }
  if (status.state === 'MERGED') return { label: 'Merged', className: 'bg-purple-500/20 text-purple-400' }
  if (status.state === 'CLOSED') return { label: 'Closed', className: 'bg-gray-800 text-gray-500' }
  if (status.reviewDecision === 'CHANGES_REQUESTED') return { label: 'Changes requested', className: 'bg-red-500/20 text-red-400' }
  if (status.checks === 'failing') return { label: 'Checks failing', className: 'bg-red-500/20 text-red-400' }
  if (status.reviewDecision === 'APPROVED') return { label: 'Approved', className: 'bg-green-500/20 text-green-400' }
  if (status.checks === 'pending') return { label: 'Checks running', className: 'bg-yellow-500/20 text-yellow-400' }
  return { label: 'Review pending', className: 'bg-gray-800 text-gray-400' }
}

function getPrRepoLabel(prUrl: string): string {
  const match = prUrl.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/)
  return match ? `${match[1]}#${match[2]}` : prUrl
}

// The PR's own GitHub last-updated time once known (post-refresh); falls
// back to the session's own date so every entry always has something to
// sort/display by, even before a refresh has ever run.
function getPrEffectiveDate(e: PrSessionEntry): number {
  return e.status?.updatedAt ?? e.sessionDate
}

// Context thresholds (tokens). Bentzy's data + our own: quality degrades and
// cache cost balloons past ~600–700k; nudge from 400k.
const CTX_WARN = 400_000
const CTX_RED = 600_000
function fmtCtx(n: number): string { return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k` }

// datetime-local wants local wall-clock "YYYY-MM-DDTHH:mm" (no zone)
function toLocalInput(ms: number): string {
  const d = new Date(ms)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function fmtCost(v: number): string {
  if (v >= 100) return `$${Math.round(v)}`
  if (v >= 1) return `$${v.toFixed(2)}`
  if (v > 0) return `$${v.toFixed(2)}`
  return '$0'
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

function formatRelativeDate(ms: number): string {
  if (!ms) return ''
  const diff = Date.now() - ms
  const minute = 60_000, hour = 3_600_000, day = 86_400_000
  if (diff < minute) return 'just now'
  if (diff < hour) return `${Math.round(diff / minute)}m ago`
  if (diff < day) return `${Math.round(diff / hour)}h ago`
  if (diff < day * 30) return `${Math.round(diff / day)}d ago`
  return new Date(ms).toLocaleDateString()
}

// History has tens of thousands of sessions and titles are looked up for every
// card on every render: index it once per list instead of scanning it each time
const historyIndex = new WeakMap<SessionSummary[], Map<string, SessionSummary>>()
export function findHistory(historySessions: SessionSummary[], id: string | null | undefined): SessionSummary | undefined {
  if (!id) return undefined
  let m = historyIndex.get(historySessions)
  if (!m) {
    m = new Map()
    for (const h of historySessions) if (!m.has(h.sessionId)) m.set(h.sessionId, h) // first match, like .find
    historyIndex.set(historySessions, m)
  }
  return m.get(id)
}

function getPrSessionTitle(e: PrSessionEntry, sessionNames: Record<string, string>, historySessions: SessionSummary[]): string {
  const key = e.sessionId
  const historyMatch = key ? findHistory(historySessions, key) : undefined
  const savedName = (e.liveId ? sessionNames[e.liveId] : undefined) ?? (key ? sessionNames[key] : undefined)
  return savedName
    ?? historyMatch?.firstUserMessage
    ?? e.cwd?.split('/').at(-1)
    ?? getPrRepoLabel(e.prUrl)
}

function PrSessionCard({ entry, title, isPinned, isDismissed, onTogglePin, onToggleDismiss, onRename, onAttachLive, onSelectHistory }: {
  entry: PrSessionEntry
  title: string
  isPinned: boolean
  isDismissed: boolean
  onTogglePin: (prUrl: string) => void
  onToggleDismiss: (prUrl: string) => void
  onRename: (entry: PrSessionEntry, name: string) => void
  onAttachLive: (id: string) => void
  onSelectHistory: (sessionId: string, cwd: string | null, orgId?: string) => void
}) {
  const badge = getPrBadge(entry.status)
  const repoLabel = getPrRepoLabel(entry.prUrl)

  function handleClick() {
    if (entry.source === 'live' && entry.liveId) onAttachLive(entry.liveId)
    else if (entry.sessionId) onSelectHistory(entry.sessionId, entry.cwd, entry.orgId)
  }

  return (
    <div className={`group/pr rounded-lg bg-gray-900 hover:bg-gray-800/70 transition-all cursor-pointer ${isPinned ? 'ring-1 ring-yellow-600/50' : ''} ${isDismissed ? 'opacity-50' : ''}`} onClick={handleClick}>
      <div className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              onClick={e => { e.stopPropagation(); onTogglePin(entry.prUrl) }}
              className={`flex-shrink-0 text-sm leading-none ${isPinned ? 'text-yellow-400' : 'text-gray-700 hover:text-gray-400'}`}
              title={isPinned ? 'Unpin' : 'Pin this PR'}
            >📌</button>
            <InlineEdit
              value={title}
              onSave={n => onRename(entry, n)}
              className="text-sm text-gray-100 font-medium truncate"
            />
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <span className={`text-xs rounded-full px-2 py-0.5 font-medium whitespace-nowrap ${badge.className}`}>{badge.label}</span>
            <button
              onClick={e => { e.stopPropagation(); onToggleDismiss(entry.prUrl) }}
              className="opacity-0 group-hover/pr:opacity-100 text-gray-600 hover:text-gray-300 text-xs"
              title={isDismissed ? 'Show again (undo dismiss)' : 'Dismiss — no longer relevant'}
            >{isDismissed ? '↺' : '×'}</button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-gray-600 truncate">
            {entry.status?.title ?? repoLabel}
            {formatRelativeDate(getPrEffectiveDate(entry)) && ` · ${formatRelativeDate(getPrEffectiveDate(entry))}`}
          </span>
          <a
            href={entry.prUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={e => e.stopPropagation()}
            className="text-xs text-blue-500 hover:text-blue-300 flex-shrink-0"
          >{repoLabel}</a>
        </div>
      </div>
    </div>
  )
}

function InboxPrCard({ pr, isDismissed, onToggleDismiss, onAttachLive, onSelectHistory }: {
  pr: InboxPr
  isDismissed: boolean
  onToggleDismiss: (url: string) => void
  onAttachLive: (id: string) => void
  onSelectHistory: (sessionId: string, cwd: string | null) => void
}) {
  const badge = getPrBadge(pr.status)
  const num = pr.url.match(/\/pull\/(\d+)/)?.[1]
  const repoLabel = `${pr.repo.split('/').at(-1)}#${num ?? '?'}`
  const hasSession = !!(pr.liveId || pr.sessionId)

  function handleClick() {
    if (pr.liveId) onAttachLive(pr.liveId)
    else if (pr.sessionId) onSelectHistory(pr.sessionId, pr.cwd)
    else window.open(pr.url, '_blank', 'noopener')
  }

  return (
    <div className={`group/inpr rounded-lg bg-gray-900 hover:bg-gray-800/70 transition-all cursor-pointer ${isDismissed ? 'opacity-50' : ''}`} onClick={handleClick}>
      <div className="px-3 py-2">
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <span className="text-sm text-gray-100 font-medium truncate flex-1" title={pr.title}>{pr.title}</span>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {pr.isDraft && <span className="text-xs rounded-full px-2 py-0.5 bg-gray-800 text-gray-500">Draft</span>}
            <span className={`text-xs rounded-full px-2 py-0.5 font-medium whitespace-nowrap ${badge.className}`}>{badge.label}</span>
            <button
              onClick={e => { e.stopPropagation(); onToggleDismiss(pr.url) }}
              className="opacity-0 group-hover/inpr:opacity-100 text-gray-600 hover:text-gray-300 text-xs"
              title={isDismissed ? 'Show again' : 'Dismiss'}
            >{isDismissed ? '↺' : '×'}</button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-gray-600 truncate">
            {formatRelativeDate(pr.status?.updatedAt ?? pr.updatedAt)}
            {hasSession && <span className="text-blue-500/80"> · has session</span>}
          </span>
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={e => e.stopPropagation()}
            className="text-xs text-blue-500 hover:text-blue-300 flex-shrink-0"
          >{repoLabel}</a>
        </div>
      </div>
    </div>
  )
}

function getLiveSessionTitle(s: Pick<LiveSessionInfo, 'id' | 'cwd' | 'claudeSessionId'>, sessionNames: Record<string, string>, historySessions: SessionSummary[]): string {
  const historyMatch = s.claudeSessionId ? findHistory(historySessions, s.claudeSessionId) : undefined
  // Always use s.id as primary key — it never changes unlike claudeSessionId which is detected later
  const savedName = sessionNames[s.id] ?? (s.claudeSessionId ? sessionNames[s.claudeSessionId] : undefined)
  return savedName
    ?? historyMatch?.firstUserMessage
    ?? s.cwd.split('/').at(-1)
    ?? s.cwd
}

function LiveSessionCard({ s, isActive, sessionNames, historySessions, cost, contextTokens, compactAt, pipeline, onAutomate, onRenameLive, onAttachLive, onKillLive, onRemoveWorktree, onReview, onDeleteLive, onResume, onCompact, onSetRemote, onRename, folders, folderId, onMoveToFolder }: {
  folders?: { id: string; name: string }[]
  folderId?: string | null
  onMoveToFolder?: (id: string, folderId: string | null) => void
  pipeline: Pipeline | null
  onAutomate: (id: string) => void
  onRenameLive: (id: string, name: string) => void
  compactAt: number | null
  s: LiveSessionInfo
  isActive: boolean
  sessionNames: Record<string, string>
  historySessions: SessionSummary[]
  cost?: number
  contextTokens?: number
  onAttachLive: (id: string) => void
  onKillLive: (id: string) => void
  onRemoveWorktree: (id: string) => void
  onReview: (id: string) => void
  onDeleteLive: (id: string, claudeSessionId: string | null) => void
  onResume: (id: string) => void
  onCompact: (id: string) => void
  onSetRemote: (id: string, on: boolean) => void
  onRename: (key: string, name: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const savedName = sessionNames[s.id] ?? (s.claudeSessionId ? sessionNames[s.claudeSessionId] : undefined)
  const baseTitle = getLiveSessionTitle(s, sessionNames, historySessions)
  const time = new Date(s.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const title = baseTitle
  // Folder shown in the meta line — hidden for throwaway "Just chat" scratch
  // dirs (~/General/<hash>), which are noise, not a real project.
  const folderLabel = /\/General\/[^/]+$/.test(s.cwd) ? null : (s.cwd.split('/').at(-1) ?? null)

  function startEdit(e: React.MouseEvent) {
    e.stopPropagation()
    setDraft(savedName ?? s.cwd.split('/').at(-1) ?? s.cwd)
    setEditing(true)
    setTimeout(() => inputRef.current?.focus(), 0)
  }

  function commit() {
    setEditing(false)
    const trimmed = draft.trim()
    if (!trimmed) return
    // Save under s.id (stable) and also claudeSessionId (for history tab lookup)
    onRename(s.id, trimmed)
    if (s.claudeSessionId) onRename(s.claudeSessionId, trimmed)
    onRenameLive(s.id, trimmed)
  }

  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const openMenu = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY }) }
  const hasRepo = !!(s.gitRoot || s.prUrl || pipeline?.prs.length)
  const ctxMax = compactAt ?? CTX_RED
  const ctxLevel = !contextTokens ? 0 : contextTokens >= ctxMax ? 2 : contextTokens >= ctxMax * 0.8 ? 1 : 0
  const auto = pipeline && pipeline.phase !== 'stopped' ? pipeline : null
  const autoTone = !auto ? '' : auto.phase === 'done' || auto.prs.some(t => t.state === 'ready') ? 'bg-emerald-500/15 text-emerald-300'
    : auto.phase === 'needs-you' || auto.prs.some(t => t.state === 'needs-you') ? 'bg-amber-500/15 text-amber-300' : 'bg-blue-500/15 text-blue-300'
  const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn() }
  const menuItems: MenuEntry[] = [
    { label: 'Rename', run: () => { setDraft(savedName ?? s.cwd.split('/').at(-1) ?? s.cwd); setEditing(true); setTimeout(() => inputRef.current?.focus(), 0) } },
    ...(hasRepo ? [{ label: '± Review changes', run: () => onReview(s.id) }] : []),
    { label: isRunning(pipeline) ? '⚡ Open automation' : '⚡ Ship it…', run: () => onAutomate(s.id) },
    ...(s.status === 'idle' && s.claudeSessionId ? [{ label: 'Resume', run: () => onResume(s.id) }] : []),
    ...(s.status === 'waiting' && ctxLevel > 0 ? [{ label: 'Compact context', hint: fmtCtx(contextTokens ?? 0), run: () => onCompact(s.id) }] : []),
    s.rc ? { label: 'Turn Remote Control off', run: () => onSetRemote(s.id, false) } : { label: '📱 Continue on phone', run: () => onSetRemote(s.id, true) },
    ...(s.claudeSessionId ? [{ label: 'Copy session ID', run: () => { navigator.clipboard?.writeText(s.claudeSessionId!).catch(() => {}) } }] : []),
    ...(onMoveToFolder ? ['sep' as const, { header: 'Move to folder' },
      ...(folders ?? []).map(f => ({ label: f.name, checked: folderId === f.id, run: () => onMoveToFolder(s.id, f.id) })),
      ...(folderId ? [{ label: 'No folder', run: () => onMoveToFolder(s.id, null) }] : []),
      { label: '＋ New folder', run: () => onMoveToFolder(s.id, '__new') }] : []),
    'sep',
    { label: 'Archive', hint: 'stops it; restore from Archived', run: () => onKillLive(s.id) },
    ...(s.worktree ? [{ label: 'Remove worktree', danger: true, run: () => { if (window.confirm(`Remove the worktree for branch ${s.worktree!.branch}? The session stops and its folder is deleted. The branch and any commits stay. Uncommitted changes block this.`)) onRemoveWorktree(s.id) } }] : []),
    { label: 'Delete', danger: true, run: () => { if (window.confirm(`Delete "${title}"? It moves to a trash folder (not permanently gone), but stops the live process and disappears from both Live and History.`)) onDeleteLive(s.id, s.claudeSessionId) } },
  ]

  return (
    <div
      className={`group/live rounded-md px-2 py-1.5 cursor-pointer transition-colors ${isActive ? 'bg-blue-500/15' : 'hover:bg-white/5'}`}
      onClick={() => onAttachLive(s.id)}
      onContextMenu={openMenu}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${STATUS_DOT[s.status]}`} />
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false) }}
            onClick={e => e.stopPropagation()}
            className="bg-gray-700 text-white rounded px-1 outline-none flex-1 text-sm min-w-0"
            autoFocus
          />
        ) : (
          <span className="text-[13px] text-gray-100 truncate flex-1" onDoubleClick={startEdit} title={title}>{title}</span>
        )}
        {s.rc && (s.rcUrl
          ? <a href={s.rcUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} className="text-[11px] flex-shrink-0" title="Remote Control is on: open on your phone or claude.ai/code">📱</a>
          : <span className="text-[11px] flex-shrink-0 opacity-40 animate-pulse" title="Remote Control pairing…">📱</span>)}
        {hasRepo && (
          <button onClick={stop(() => onReview(s.id))} title="Review changes"
            className="hidden group-hover/live:block flex-shrink-0 text-gray-500 hover:text-white font-mono text-xs leading-none">±</button>
        )}
        {s.status === 'idle' && s.claudeSessionId && (
          <button onClick={stop(() => onResume(s.id))} title="Resume where it left off"
            className="flex-shrink-0 text-[11px] text-blue-400 hover:text-blue-200">Resume</button>
        )}
        <span className="text-[11px] text-gray-600 tabular-nums flex-shrink-0 group-hover/live:hidden">{time}</span>
        <button onClick={openMenu} title="More (or right-click)" aria-label="More actions"
          className="hidden group-hover/live:block flex-shrink-0 text-gray-500 hover:text-white text-sm leading-none px-0.5">⋯</button>
      </div>

      <div className="flex items-center gap-1.5 mt-0.5 pl-4 text-[11px] min-w-0">
        {s.limitResetAt
          ? <span className="flex-shrink-0 text-amber-300" title="Claude's usage limit was reached. Polyergon sends &quot;continue&quot; a minute after it resets.">limit · resumes {new Date(s.limitResetAt + 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          : s.stalledSince && s.status === 'thinking'
            ? <span className="flex-shrink-0 text-amber-300" title="Says it's working, but nothing has changed for a while. Open it to check.">stalled {Math.round((Date.now() - s.stalledSince) / 60_000)}m</span>
            : <span className={`flex-shrink-0 ${STATUS_TEXT[s.status]}`}>{STATUS_LABEL[s.status]}</span>}
        {s.worktree
          ? <span className="truncate text-gray-500" title={`Own worktree of ${s.worktree.repo} on branch ${s.worktree.branch}`}>· ⑂ {s.worktree.branch.replace(/^polyergon\//, '')}</span>
          : folderLabel && <span className="truncate text-gray-500">· {folderLabel}</span>}
        {ctxLevel > 0 && (
          <span className={`ml-auto flex-shrink-0 tabular-nums ${ctxLevel === 2 ? 'text-red-300' : 'text-amber-300'}`}
            title={`Context: ${contextTokens!.toLocaleString()} tokens of ${fmtCtx(ctxMax)}. Right-click → Compact context.`}>{fmtCtx(contextTokens!)}</span>
        )}
        {cost !== undefined && cost > 0 && (
          <span className={`${ctxLevel > 0 ? '' : 'ml-auto'} flex-shrink-0 text-gray-500 tabular-nums`} title="Estimated API-equivalent cost of this session">{fmtCost(cost)}</span>
        )}
      </div>

      {auto && (
        <button onClick={stop(() => onAutomate(s.id))} title="Open automation"
          className={`mt-1 ml-4 max-w-[calc(100%-1rem)] truncate text-[11px] px-1.5 py-0.5 rounded ${autoTone}`}>
          ⚡ {pipelineSummary(auto)}
        </button>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  )
}

type MenuEntry = 'sep' | { header: string } | { label: string; run: () => void; hint?: string; danger?: boolean; checked?: boolean }

// Right-click menu, rendered in a portal and kept inside the window
function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', onClose)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => { window.removeEventListener('mousedown', onClose); window.removeEventListener('keydown', key); window.removeEventListener('blur', onClose); window.removeEventListener('resize', onClose) }
  }, [onClose])
  return createPortal(
    <div ref={ref} role="menu" style={{ left: pos.x, top: pos.y }}
      onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}
      className="fixed z-[70] min-w-[210px] max-h-[80vh] overflow-y-auto rounded-lg border border-gray-700 bg-gray-900/95 backdrop-blur p-1 shadow-2xl text-[13px]">
      {items.map((it, i) => it === 'sep'
        ? <div key={i} className="my-1 border-t border-gray-800" />
        : 'header' in it
          ? <div key={i} className="px-2.5 pt-1 pb-0.5 text-[10px] uppercase tracking-wide text-gray-500">{it.header}</div>
          : <button key={i} role="menuitem" onClick={() => { onClose(); it.run() }}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left ${it.danger ? 'text-red-300 hover:bg-red-600 hover:text-white' : 'text-gray-200 hover:bg-blue-600 hover:text-white'}`}>
              <span className="w-3 text-[11px]">{it.checked ? '✓' : ''}</span>
              <span className="flex-1 truncate">{it.label}</span>
              {it.hint && <span className="text-[11px] opacity-60">{it.hint}</span>}
            </button>)}
    </div>,
    document.body,
  )
}

// Bottom of the Live pane: sessions taken off Live with Archive or /exit.
// Restore puts one back on Live (same name and folder) and resumes it.
const ARCHIVE_PAGE = 30

function ArchivedSection({ items, open, onToggle, searching, sessionNames, historySessions, onRestore, onForget }: {
  items: ArchivedSessionInfo[]
  open: boolean
  onToggle: () => void
  searching: boolean
  sessionNames: Record<string, string>
  historySessions: SessionSummary[]
  onRestore: (id: string) => void
  onForget: (id: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const expanded = open || searching
  const shown = showAll ? items : items.slice(0, ARCHIVE_PAGE)
  const when = (t: number) => {
    const d = new Date(t)
    return d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  return (
    <div className="mt-4 pt-2 border-t border-gray-800">
      <button onClick={onToggle} className="w-full flex items-center gap-2 px-2 py-1 rounded-md text-gray-500 hover:bg-gray-800/60 hover:text-gray-300"
        title="Sessions you archived. Restore puts one back on Live and resumes it.">
        <span className={`text-[9px] text-gray-600 transition-transform ${expanded ? 'rotate-90' : ''}`}>▶</span>
        <span className="text-[11px] uppercase tracking-wide font-semibold flex-1 text-left">Archived</span>
        <span className="text-[11px] text-gray-600">{items.length}</span>
      </button>
      {expanded && (
        <div className="flex flex-col gap-0.5 mt-1">
          {items.length === 0 && <p className="text-[11px] text-gray-600 px-2 py-1">{searching ? 'No archived sessions match.' : 'Nothing archived in this org.'}</p>}
          {shown.map(a => {
            const title = getLiveSessionTitle(a, sessionNames, historySessions)
            const folder = /\/General\/[^/]+$/.test(a.cwd) ? null : (a.cwd.split('/').at(-1) ?? null)
            return (
              <div key={a.id} className="group/arch flex items-center gap-2 px-2 py-1 rounded-md hover:bg-white/5">
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-gray-400 truncate" title={title}>{title}</div>
                  <div className="text-[11px] text-gray-600 truncate">{folder ? `${folder} · ` : ''}archived {when(a.archivedAt)}</div>
                </div>
                <button onClick={() => onRestore(a.id)} title="Put it back on Live and resume where it left off"
                  className="flex-shrink-0 text-[11px] text-blue-400 hover:text-blue-200">Restore</button>
                <button onClick={() => onForget(a.id)} title="Remove from this list. The conversation stays in History."
                  aria-label="Remove from archived list"
                  className="flex-shrink-0 opacity-0 group-hover/arch:opacity-100 focus:opacity-100 text-gray-600 hover:text-red-400 text-xs">✕</button>
              </div>
            )
          })}
          {items.length > shown.length && (
            <button onClick={() => setShowAll(true)} className="text-[11px] text-gray-500 hover:text-gray-300 px-2 py-1 text-left">Show all {items.length}</button>
          )}
        </div>
      )}
    </div>
  )
}

function useLocalStorage<T>(key: string, initial: T): [T, (v: T) => void] {
  // Initialize with the default and load the saved value after mount —
  // reading localStorage in the initializer makes the server-rendered HTML
  // disagree with the client's first render (hydration error).
  const [val, setVal] = useState<T>(initial)
  useEffect(() => {
    try {
      const s = localStorage.getItem(key)
      if (s !== null) setVal(JSON.parse(s))
    } catch {}
  }, [key])
  function set(v: T) { setVal(v); try { localStorage.setItem(key, JSON.stringify(v)) } catch {} }
  return [val, set]
}

function InlineEdit({ value, onSave, className, forceEdit, onEditDone }: {
  value: string
  onSave: (v: string) => void
  className?: string
  forceEdit?: boolean
  onEditDone?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (editing || forceEdit) inputRef.current?.select() }, [editing, forceEdit])
  useEffect(() => { if (forceEdit) { setDraft(value); setEditing(true) } }, [forceEdit, value])

  function commit() {
    setEditing(false)
    onEditDone?.()
    const trimmed = draft.trim()
    if (trimmed && trimmed !== value) onSave(trimmed)
    else setDraft(value)
  }

  if (editing || forceEdit) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') { setEditing(false); setDraft(value); onEditDone?.() }
        }}
        onClick={e => e.stopPropagation()}
        className={`bg-gray-700 text-white rounded px-1 outline-none w-full ${className}`}
      />
    )
  }
  return (
    <span className={className} onDoubleClick={e => { e.stopPropagation(); setEditing(true) }}>
      {value}
    </span>
  )
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" className="flex-shrink-0">
      {open
        ? <path d="M1.5 3A1.5 1.5 0 000 4.5v8A1.5 1.5 0 001.5 14h13a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H7.621a1.5 1.5 0 01-1.06-.44L5.5 3H1.5z"/>
        : <path d="M.54 3.87L.5 3a2 2 0 012-2h3.672a2 2 0 011.414.586l.828.828A2 2 0 009.828 3h3.982a2 2 0 011.992 2.181l-.637 7A2 2 0 0113.174 14H2.826a2 2 0 01-1.991-1.819l-.637-7a1.99 1.99 0 01.342-1.31z"/>
      }
    </svg>
  )
}

export function Sidebar({ tab, onTab, viewMode, liveSessions, orgs, activeOrgId, onSwitchOrg, historySessions, historyLoading, activeSessionId, selectedHistoryId, sessionNameOverrides, onAttachLive, onKillLive, archivedSessions = [], onRestoreArchived, onForgetArchived, onDeleteLive, onRemoveWorktree, onReview, onResumeLive, onResumeAll, onCompact, onSetRemote, onNewSession, onSelectHistory, onDeleteSession, inbox, inboxLoading, inboxRefreshing, onRefreshInbox, onOpenPrDashboard, meetings, selectedMeetingId, onSelectMeeting, onRecordMeeting, onOpenMeetingLibrary, pipelines, onOrgsChanged, onRenameLive, notes, setNotes, onOpenNotes, onOpenSkills, onOpenSlack, onOpenSettings, onOpenBoard, onOpenAgents, onOpenAutomations, onHome, selectedNoteId, selectedSkill, skillsVersion, onAutomate, usage, onOpenUsage }: Props) {
  // Search text is remembered per org, so switching orgs and back restores
  // whatever you'd typed in each
  const [searchByOrg, setSearchByOrg] = useState<Record<string, string>>({})
  const search = searchByOrg[activeOrgId] ?? ''
  const setSearch = (v: string) => setSearchByOrg(prev => ({ ...prev, [activeOrgId]: v }))
  // Names now live on the server (origin/browser/machine-independent) and are
  // migrated up from the old localStorage key on first load.
  const { names: sessionNames, setName } = useSessionNames()
  const sessionNamesRef = useRef(sessionNames)
  sessionNamesRef.current = sessionNames

  // Names set at creation time (from the New Session dialog) — persist them to
  // the server, but only for keys not already named (never clobber a rename).
  useEffect(() => {
    if (!sessionNameOverrides || Object.keys(sessionNameOverrides).length === 0) return
    for (const [k, v] of Object.entries(sessionNameOverrides)) {
      if (!sessionNamesRef.current[k]) setName(k, v)
    }
  }, [sessionNameOverrides]) // eslint-disable-line react-hooks/exhaustive-deps
  const [groupNames, setGroupNames] = useLocalStorage<Record<string, string>>('claude-group-names', {})
  const [collapsed, setCollapsed] = useLocalStorage<Record<string, boolean>>('claude-group-collapsed', {})
  const [sessionGroupOverrides, setSessionGroupOverrides] = useLocalStorage<Record<string, string>>('claude-session-group-overrides', {})
  const [liveOrder, setLiveOrder] = useLocalStorage<string[]>('claude-live-order', [])
  const [liveSort, setLiveSort] = useLocalStorage<'custom' | 'recent' | 'name'>('claude-live-sort', 'custom')
  const [archivedOpen, setArchivedOpen] = useLocalStorage<boolean>('claude-archived-open', false)
  // Folders for live sessions, stored on the server so every browser sees them
  const [sf, setSf] = useState<SessionFolders>({ folders: [], assign: {} })
  const [newFolderId, setNewFolderId] = useState<string | null>(null)
  useEffect(() => { fetch('/api/session-folders').then(r => r.json()).then(d => { sfRef.current = d; setSf(d) }).catch(() => {}) }, [])
  // Changes build on the latest state (not a render's stale copy) and save in order
  const sfRef = useRef(sf)
  const saving = useRef(Promise.resolve())
  function saveFolders(change: (cur: SessionFolders) => SessionFolders) {
    const next = change(sfRef.current)
    sfRef.current = next
    setSf(next)
    saving.current = saving.current
      .then(() => fetch('/api/session-folders', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) }))
      .then(() => {}, () => {})
  }
  function updateFolder(id: string, patch: { name?: string; collapsed?: boolean }) {
    saveFolders(cur => ({ ...cur, folders: cur.folders.map(f => (f.id === id ? { ...f, ...patch } : f)) }))
  }
  function deleteFolder(id: string) {
    saveFolders(cur => ({ folders: cur.folders.filter(f => f.id !== id), assign: Object.fromEntries(Object.entries(cur.assign).filter(([, f]) => f !== id)) }))
  }
  // folderId '__new' makes a folder (named inline right away) and puts the session in it
  function moveToFolder(sessionId: string | null, folderId: string | null) {
    const created = folderId === '__new' ? crypto.randomUUID() : null
    if (created) { folderId = created; setNewFolderId(created) }
    const sOrg = sessionId ? (liveSessions.find(s => s.id === sessionId)?.orgId ?? 'default') : undefined
    const orgId = sOrg ?? (activeOrgId === 'all' ? undefined : activeOrgId)
    saveFolders(cur => {
      const assign = { ...cur.assign }
      if (sessionId) { if (folderId) assign[sessionId] = folderId; else delete assign[sessionId] }
      const folders = created ? [...cur.folders, { id: created, name: 'New folder', ...(orgId ? { orgId } : {}) }]
        : cur.folders.map(f => (f.id === folderId && !f.orgId && orgId ? { ...f, orgId } : f))
      return { folders, assign }
    })
  }
  // ＋ on a folder: the next session that appears goes into that folder.
  // ponytail: "next new session" heuristic, 2 min window; pass a folder id through create if sessions start in bursts
  const pendingFolder = useRef<{ id: string; at: number } | null>(null)
  const seenLive = useRef<Set<string> | null>(null)
  useEffect(() => {
    const prev = seenLive.current
    seenLive.current = new Set(liveSessions.map(s => s.id))
    const p = pendingFolder.current
    if (!prev || !p) return
    if (Date.now() - p.at > 120_000) { pendingFolder.current = null; return }
    const added = liveSessions.find(s => !prev.has(s.id))
    if (added) { pendingFolder.current = null; moveToFolder(added.id, p.id) }
  }, [liveSessions]) // eslint-disable-line react-hooks/exhaustive-deps
  // Last time each session was opened (ms epoch), for the "Last used" sort.
  const [lastActive, setLastActive] = useLocalStorage<Record<string, number>>('claude-live-last-active', {})
  const lastActiveRef = useRef(lastActive)
  lastActiveRef.current = lastActive
  const [pinnedPrs, setPinnedPrs] = useLocalStorage<Record<string, boolean>>('claude-pinned-prs', {})
  const [dismissedPrs, setDismissedPrs] = useLocalStorage<Record<string, boolean>>('claude-dismissed-prs', {})
  const [showDismissedPrs, setShowDismissedPrs] = useState(false)
  const [mergedCollapsed, setMergedCollapsed] = useState(true)
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null)
  const [dragOverLiveId, setDragOverLiveId] = useState<string | null>(null)
  const setTab = onTab
  const [showOrgs, setShowOrgs] = useState(false)
  const [compactAt, setCompactAt] = useState<number | null>(null)
  useEffect(() => {
    const load = () => fetch('/api/settings').then(r => r.json())
      .then(st => setCompactAt(st?.autoCompact?.enabled ? st.autoCompact.windowTokens : null)).catch(() => {})
    load()
    window.addEventListener(SETTINGS_CHANGED_EVENT, load)
    return () => window.removeEventListener(SETTINGS_CHANGED_EVENT, load)
  }, [])

  // Persists to the server under this key (both s.id and s.claudeSessionId are
  // saved by callers, so the name resolves whichever key a card looks it up by).
  function renameSession(id: string, name: string) {
    setName(id, name)
  }
  function renameGroup(key: string, name: string) { setGroupNames({ ...groupNames, [key]: name }) }
  function toggleGroup(key: string) { setCollapsed({ ...collapsed, [key]: !collapsed[key] }) }

  // Org scoping: every tab shows only the active org's content ('all' = no
  // filter). Entries persisted before orgs existed count as 'default'.
  // historySessions itself stays unfiltered — it doubles as a name-lookup
  // table for live/PR cards, which must work across orgs.
  const inOrg = (orgId: string | null | undefined) =>
    activeOrgId === 'all' || (orgId ?? 'default') === activeOrgId
  const orgLive = liveSessions.filter(s => inOrg(s.orgId))
  const orgHistory = historySessions.filter(s => inOrg(s.orgId) && !s.headless)
  const orgMeetings = meetings.filter(m => inOrg(m.orgId))
  const recordingCount = orgMeetings.filter(m => m.status === 'recording').length

  // Sessions with a recorded position keep it; anything new is appended in
  // its existing (server) order after all explicitly-ordered sessions.
  const orderedLive = [...orgLive].sort((a, b) => {
    if (liveSort === 'recent') {
      // Most-recently-opened first; sessions never opened fall back to createdAt.
      const la = lastActive[a.id] ?? a.createdAt
      const lb = lastActive[b.id] ?? b.createdAt
      return lb - la
    }
    if (liveSort === 'name') {
      return getLiveSessionTitle(a, sessionNames, historySessions)
        .localeCompare(getLiveSessionTitle(b, sessionNames, historySessions), undefined, { sensitivity: 'base' })
    }
    const ia = liveOrder.indexOf(a.id)
    const ib = liveOrder.indexOf(b.id)
    if (ia === -1 && ib === -1) return 0
    if (ia === -1) return 1
    if (ib === -1) return -1
    return ia - ib
  }).filter(s => {
    if (!search) return true
    const title = getLiveSessionTitle(s, sessionNames, historySessions)
    const folder = s.cwd.split('/').at(-1) ?? s.cwd
    return title.toLowerCase().includes(search.toLowerCase()) ||
      folder.toLowerCase().includes(search.toLowerCase())
  })

  function moveLiveSession(draggedId: string, targetId: string) {
    if (draggedId === targetId) return
    const current = orderedLive.map(s => s.id).filter(id => id !== draggedId)
    const targetIdx = current.indexOf(targetId)
    current.splice(targetIdx, 0, draggedId)
    setLiveOrder(current)
  }

  const folderOf = (id: string): string | null => {
    const f = sf.assign[id]
    return f && sf.folders.some(x => x.id === f) ? f : null
  }
  // A folder belongs to one org. Older folders have no orgId: they take the org of a session in them.
  const folderOrg = (f: SessionFolders['folders'][number]): string | null => {
    if (f.orgId) return f.orgId
    const s = liveSessions.find(x => sf.assign[x.id] === f.id)
    return s ? (s.orgId ?? 'default') : null
  }
  const orgArchived = archivedSessions.filter(a => inOrg(a.orgId)).filter(a => {
    if (!search) return true
    const q = search.toLowerCase()
    return getLiveSessionTitle(a, sessionNames, historySessions).toLowerCase().includes(q) ||
      (a.cwd.split('/').at(-1) ?? a.cwd).toLowerCase().includes(q)
  })
  const orgFolders = sf.folders.filter(f => activeOrgId === 'all' || folderOrg(f) === activeOrgId)
  const foldersFor = (s: LiveSessionInfo) => sf.folders.filter(f => { const o = folderOrg(f); return !o || o === (s.orgId ?? 'default') })

  const renderLive = (s: LiveSessionInfo) => (
                  <div
                    key={s.id}
                    draggable
                    onDragStart={e => {
                      e.dataTransfer.setData('text/live-session-id', s.id)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={e => { e.preventDefault(); setDragOverLiveId(s.id) }}
                    onDragLeave={() => setDragOverLiveId(prev => (prev === s.id ? null : prev))}
                    onDrop={e => {
                      e.preventDefault()
                      setDragOverLiveId(null)
                      const draggedId = e.dataTransfer.getData('text/live-session-id')
                      if (draggedId) { moveLiveSession(draggedId, s.id); if (folderOf(draggedId) !== folderOf(s.id)) moveToFolder(draggedId, folderOf(s.id)) }
                    }}
                    className={`cursor-grab active:cursor-grabbing rounded-lg transition-colors ${
                      dragOverLiveId === s.id ? 'ring-2 ring-blue-600' : ''
                    }`}
                  >
                    <LiveSessionCard
                      s={s}
                      isActive={activeSessionId === s.id}
                      sessionNames={sessionNames}
                      historySessions={historySessions}
                      cost={s.claudeSessionId ? usage?.sessions[s.claudeSessionId]?.costUSD : undefined}
                      contextTokens={s.claudeSessionId ? usage?.sessions[s.claudeSessionId]?.contextTokens : undefined}
                      onCompact={onCompact}
                      pipeline={[...pipelines].reverse().find(p => p.liveId === s.id) ?? null}
                      onAutomate={onAutomate}
                      onSetRemote={onSetRemote}
                      onAttachLive={onAttachLive}
                      onKillLive={onKillLive}
                      onRemoveWorktree={onRemoveWorktree}
                      onReview={onReview}
                      onDeleteLive={onDeleteLive}
                      onResume={onResumeLive}
                      onRename={renameSession}
                      onRenameLive={onRenameLive}
                      compactAt={compactAt}
                      folders={foldersFor(s)}
                      folderId={folderOf(s.id)}
                      onMoveToFolder={moveToFolder}
                    />
                  </div>
  )

  function togglePinPr(prUrl: string) {
    setPinnedPrs({ ...pinnedPrs, [prUrl]: !pinnedPrs[prUrl] })
  }

  function toggleDismissPr(prUrl: string) {
    setDismissedPrs({ ...dismissedPrs, [prUrl]: !dismissedPrs[prUrl] })
  }

  // Saves under both the live id and the history session id (like
  // LiveSessionCard.commit does) so the name sticks whichever tab you're
  // looking at it from, and survives the session moving live <-> history.
  function renamePrEntry(entry: PrSessionEntry, name: string) {
    if (entry.liveId) renameSession(entry.liveId, name)
    if (entry.sessionId) renameSession(entry.sessionId, name)
  }

  // (Legacy localStorage notes are migrated up to the server inside useNotes.)

  // --- reminders ---
  const notesRef = useRef(notes)
  notesRef.current = notes
  const [dueNote, setDueNote] = useState<Note | null>(null)

  function setReminder(id: string, localValue: string) {
    const remindAt = localValue ? new Date(localValue).getTime() : undefined
    setNotes(prev => prev.map(n => n.id === id ? { ...n, remindAt, reminderDone: false } : n))
  }

  // Poll every 30s (and on load) for a due reminder: show the in-app banner,
  // fire a desktop notification when allowed, and mark it fired so it doesn't
  // re-alert. Marking goes through setNotes, so it persists server-side.
  useEffect(() => {
    const check = () => {
      const due = findDueReminder(notesRef.current)
      if (!due) return
      setDueNote(due)
      setNotes(prev => prev.map(n => n.id === due.id ? { ...n, reminderDone: true } : n))
      if (notificationsEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('Reminder', { body: due.text.slice(0, 200) })
      }
    }
    check()
    const t = setInterval(check, 30_000)
    return () => clearInterval(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps



  // Inbox sections: scoped to the active org (via GitHub-owner mapping),
  // dismissed items hidden (unless toggled), search filters by title/repo.
  // Section order is the priority order — no sort modes.
  const matchesSearch = (title: string, repo: string) =>
    !search || title.toLowerCase().includes(search.toLowerCase()) || repo.toLowerCase().includes(search.toLowerCase())
  const inOrgRepo = (p: InboxPr) => repoInOrg(p.repo, activeOrgId, orgs)
  const filterInbox = (items: InboxPr[]) => items.filter(p =>
    inOrgRepo(p) && (showDismissedPrs || !dismissedPrs[p.url]) && matchesSearch(p.title, p.repo))
  const inboxSections: { key: string; title: string; accent: string; items: InboxPr[] }[] = inbox ? [
    { key: 'needsReview', title: 'Needs your review', accent: 'text-red-400', items: filterInbox(inbox.sections.needsReview) },
    { key: 'returned', title: 'Returned to you', accent: 'text-orange-400', items: filterInbox(inbox.sections.returned) },
    { key: 'waiting', title: 'Waiting on others', accent: 'text-yellow-500', items: filterInbox(inbox.sections.waiting) },
    { key: 'mergedRecent', title: 'Recently merged', accent: 'text-purple-400', items: filterInbox(inbox.sections.mergedRecent) },
  ] : []
  const fromSessions = (inbox?.fromSessions ?? []).filter(e =>
    inOrg(e.orgId) && (showDismissedPrs || !dismissedPrs[e.prUrl]) &&
    matchesSearch(getPrSessionTitle(e, sessionNames, historySessions), getPrRepoLabel(e.prUrl)))
  const orgInboxAll = inbox ? Object.values(inbox.sections).flat().filter(inOrgRepo) : []
  const dismissedPrCount = inbox
    ? [...orgInboxAll.map(p => p.url), ...inbox.fromSessions.filter(e => inOrg(e.orgId)).map(e => e.prUrl)]
        .filter(url => dismissedPrs[url]).length
    : 0
  // Tab badge: what actually needs you — review requests + returned PRs
  const actionablePrCount = inbox
    ? [...inbox.sections.needsReview, ...inbox.sections.returned].filter(p => inOrgRepo(p) && !dismissedPrs[p.url]).length
    : 0
  const nonDismissedPrCount = orgInboxAll.filter(p => !dismissedPrs[p.url]).length

  const filtered = orgHistory.filter(s => {
    const name = sessionNames[s.sessionId] ?? s.firstUserMessage ?? ''
    const groupKey = sessionGroupOverrides[s.sessionId] ?? s.gitRoot ?? s.cwd ?? s.projectEncoded
    const group = groupNames[groupKey] ?? groupKey.split('/').at(-1) ?? groupKey
    return name.toLowerCase().includes(search.toLowerCase()) ||
      group.toLowerCase().includes(search.toLowerCase())
  })

  const groupMap = new Map<string, SessionSummary[]>()
  for (const s of filtered) {
    const key = sessionGroupOverrides[s.sessionId] ?? s.gitRoot ?? s.cwd ?? s.projectEncoded
    if (!groupMap.has(key)) groupMap.set(key, [])
    groupMap.get(key)!.push(s)
  }
  const groups = Array.from(groupMap.values()).sort((a, b) => {
    const ta = a[0].lastTimestamp ?? '', tb = b[0].lastTimestamp ?? ''
    return tb > ta ? 1 : tb < ta ? -1 : 0
  })

  // Auto-switch to live tab when a new session becomes active, and stamp it as
  // most-recently-used (drives the "Last used" sort).
  useEffect(() => {
    if (!activeSessionId) return
    setTab('live')
    setLastActive({ ...lastActiveRef.current, [activeSessionId]: Date.now() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId])

  const fullPage = FULL_PAGE.includes(viewMode)
  const railItems: RailItem[] = [
    { id: 'live', label: 'Live sessions', onClick: () => { setTab('live'); if (activeSessionId) onAttachLive(activeSessionId); else if (fullPage) onHome() } },
    { id: 'history', label: 'History', onClick: () => { setTab('history'); if (fullPage) onHome() } },
    { id: 'prs', label: 'Pull requests', badge: actionablePrCount, badgeTone: 'red', onClick: () => { setTab('prs'); if (fullPage) onHome() } },
    { id: 'agents', label: 'Agents · decisions', badge: orgLive.filter(s => s.status === 'waiting').length, onClick: onOpenAgents },
    { id: 'board', label: 'Task board', onClick: onOpenBoard },
    { id: 'automations', label: 'Automations', badge: pipelines.filter(isRunning).length, badgeTone: 'gray', onClick: () => { setTab('automations'); onOpenAutomations() } },
    { id: 'meetings', label: 'Meetings', dot: recordingCount > 0, onClick: () => { setTab('meetings'); onOpenMeetingLibrary() } },
    { id: 'notes', label: 'Notes', onClick: () => { setTab('notes'); onOpenNotes(null) } },
    { id: 'skills', label: 'Skills', onClick: () => { setTab('skills'); onOpenSkills(null) } },
    { id: 'usage', label: 'Usage', onClick: () => { setTab('usage'); onOpenUsage() } },
    ...(onOpenSlack ? [{ id: 'slack', label: 'Slack', onClick: () => { setTab('slack'); onOpenSlack() } }] : []),
    { id: 'record', label: 'Record a meeting', bottom: true, onClick: onRecordMeeting },
    { id: 'settings', label: 'Settings', bottom: true, onClick: onOpenSettings },
  ]
  const railActive = FULL_PAGE.includes(viewMode) ? viewMode : viewMode === 'empty' ? '' : tab

  return (
    <div className="flex h-screen w-full">
    <AppRail items={railItems} active={railActive} onHome={onHome} />
    <aside className={`${listVisible(tab, viewMode) ? 'flex' : 'hidden'} flex-1 min-w-0 bg-gray-950 text-white flex-col h-screen`}>
      {/* Header */}
      <div className="px-3 pt-4 pb-3 border-b border-gray-800/60">
        <div className="flex items-center justify-between">
          <span onClick={onHome} title="Home" className="cursor-pointer text-sm font-bold text-white tracking-tight px-1 hover:text-blue-300">Polyergon<span className="ml-1.5 text-[10px] font-normal text-gray-500" title="Polyergon version">v{process.env.NEXT_PUBLIC_POLYERGON_VERSION}</span>{process.env.NEXT_PUBLIC_POLYERGON_ENV === 'dev' && <span className="ml-2 text-[10px] font-semibold bg-amber-500 text-black rounded px-1.5 py-0.5">DEV</span>}</span>
        </div>

        {showOrgs && <OrgsDialog orgs={orgs} onClose={() => setShowOrgs(false)} onChanged={onOrgsChanged} />}

        {/* Org switcher — scopes every tab below to one org. Always shown so orgs can be added. */}
        {(
          <div className="flex gap-1 mt-3 bg-gray-900 rounded-lg p-1">
            <button
              onClick={() => onSwitchOrg('all')}
              className={`flex-1 py-1 rounded-md text-xs font-medium transition-colors truncate ${
                activeOrgId === 'all' ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-gray-300'
              }`}
            >All</button>
            {orgs.map(o => (
              <button
                key={o.id}
                onClick={() => onSwitchOrg(o.id)}
                title={o.name}
                className={`flex-1 py-1 rounded-md text-xs font-medium transition-colors truncate ${
                  activeOrgId === o.id ? 'bg-purple-800/80 text-purple-100' : 'text-gray-500 hover:text-gray-300'
                }`}
              >{o.name}</button>
            ))}
            <button onClick={() => setShowOrgs(true)} title="Add or edit orgs"
              className="px-2 py-1 rounded-md text-xs text-gray-500 hover:text-white hover:bg-gray-800 flex-shrink-0">＋</button>
          </div>
        )}

        <div className="flex gap-2 mt-3">
          <button
            onClick={onNewSession}
            className="flex-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg px-3 py-2 text-sm font-medium transition-colors flex items-center justify-center gap-2"
          >
            <span className="text-base leading-none">+</span> New Session
          </button>
        </div>
      </div>

      {/* Search — shared across live/history/PRs/skills tabs */}
      {tab !== 'notes' && tab !== 'meetings' && tab !== 'usage' && tab !== 'slack' && tab !== 'automations' && tab !== 'skills' && (
        <div className="px-3 py-2 border-b border-gray-800/40">
          <div className="relative">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" />
            </svg>
            <input
              type="text"
              placeholder={tab === 'live' ? 'Search live sessions…' : tab === 'prs' ? 'Search PRs…' : 'Search sessions…'}
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full bg-gray-900 text-white rounded-lg pl-8 pr-3 py-2 text-sm placeholder-gray-600 outline-none border border-gray-800 focus:border-gray-600 transition-colors"
            />
          </div>
        </div>
      )}

      {/* Live tab */}
      {tab === 'live' && (
        <div className="flex-1 overflow-y-auto px-3 py-3">
          {orgLive.length > 0 && (
            <div className="flex items-center justify-end gap-1 mb-2 text-[11px]">
              <button
                onClick={() => moveToFolder(null, '__new')}
                className="mr-auto text-gray-500 hover:text-gray-200"
                title="Make a folder, then drag sessions into it"
              >＋ New folder</button>
              <span className="text-gray-600 mr-0.5">Sort:</span>
              <button
                onClick={() => setLiveSort('custom')}
                className={liveSort === 'custom' ? 'text-blue-400 font-medium' : 'text-gray-500 hover:text-gray-300'}
                title="Your manual drag order"
              >Custom</button>
              <span className="text-gray-700">·</span>
              <button
                onClick={() => setLiveSort('recent')}
                className={liveSort === 'recent' ? 'text-blue-400 font-medium' : 'text-gray-500 hover:text-gray-300'}
                title="Most recently opened first"
              >Last used</button>
              <span className="text-gray-700">·</span>
              <button
                onClick={() => setLiveSort('name')}
                className={liveSort === 'name' ? 'text-blue-400 font-medium' : 'text-gray-500 hover:text-gray-300'}
                title="Alphabetical by name"
              >Name</button>
            </div>
          )}
          {orgLive.filter(s => s.status === 'idle' && s.claudeSessionId).length > 1 && (
            <button
              onClick={onResumeAll}
              className="w-full mb-2 bg-gray-800 hover:bg-gray-700 text-blue-400 rounded-lg px-3 py-1.5 text-xs font-medium"
            >⟳ Resume all ({orgLive.filter(s => s.status === 'idle' && s.claudeSessionId).length} idle)</button>
          )}
          {orderedLive.length === 0 && orgFolders.length === 0
            ? <p className="text-xs text-gray-600 text-center mt-8">No active sessions</p>
            : <div className="flex flex-col gap-0.5">
                {orgFolders.map(f => {
                  const items = orderedLive.filter(s => folderOf(s.id) === f.id)
                  if (search && !items.length) return null
                  const open = !f.collapsed || !!search
                  const waiting = items.filter(s => s.status === 'waiting').length
                  return (
                    <div key={f.id}>
                      <div
                        onClick={() => updateFolder(f.id, { collapsed: !f.collapsed })}
                        onDragOver={e => { e.preventDefault(); setDragOverGroup(f.id) }}
                        onDragLeave={() => setDragOverGroup(prev => (prev === f.id ? null : prev))}
                        onDrop={e => {
                          e.preventDefault()
                          setDragOverGroup(null)
                          const id = e.dataTransfer.getData('text/live-session-id')
                          if (id) moveToFolder(id, f.id)
                        }}
                        title="Click to open or close. Double-click the name to rename. Drag sessions here."
                        className={`group/folder flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer text-gray-400 hover:bg-gray-800/60 transition-colors ${dragOverGroup === f.id ? 'ring-2 ring-blue-600 bg-blue-950/30' : ''}`}
                      >
                        <span className={`text-[9px] text-gray-600 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
                        <FolderIcon open={open} />
                        <InlineEdit
                          value={f.name}
                          onSave={name => updateFolder(f.id, { name })}
                          forceEdit={newFolderId === f.id}
                          onEditDone={() => setNewFolderId(null)}
                          className="text-xs font-semibold flex-1 truncate"
                        />
                        {waiting > 0 && <span className="text-[10px] text-amber-400" title={`${waiting} waiting for you`}>● {waiting}</span>}
                        <span className="text-[11px] text-gray-600">{items.length}</span>
                        <button
                          onClick={e => { e.stopPropagation(); pendingFolder.current = { id: f.id, at: Date.now() }; onNewSession() }}
                          className="opacity-0 group-hover/folder:opacity-100 text-gray-500 hover:text-blue-400 text-sm leading-none"
                          title="New session in this folder"
                        >＋</button>
                        <button
                          onClick={e => { e.stopPropagation(); deleteFolder(f.id) }}
                          className="opacity-0 group-hover/folder:opacity-100 text-gray-600 hover:text-red-400 text-xs"
                          title="Delete this folder. Its sessions go back to the main list; nothing is stopped."
                        >✕</button>
                      </div>
                      {open && (
                        <div className="flex flex-col gap-0.5 mt-0.5 ml-2 pl-1.5 border-l border-gray-800">
                          {items.length ? items.map(renderLive) : <p className="text-[11px] text-gray-600 px-1 py-1">Drag sessions here, right-click a session → Move to folder, or ＋ to start one here.</p>}
                        </div>
                      )}
                    </div>
                  )
                })}
                {orgFolders.length > 0 && orderedLive.some(s => !folderOf(s.id)) && (
                  <div
                    onDragOver={e => { e.preventDefault(); setDragOverGroup('') }}
                    onDragLeave={() => setDragOverGroup(null)}
                    onDrop={e => { e.preventDefault(); setDragOverGroup(null); const id = e.dataTransfer.getData('text/live-session-id'); if (id) moveToFolder(id, null) }}
                    className={`mt-1 px-2 py-1 text-[11px] uppercase tracking-wide text-gray-600 rounded ${dragOverGroup === '' ? 'ring-2 ring-blue-600' : ''}`}
                  >Not in a folder</div>
                )}
                {orderedLive.filter(s => !folderOf(s.id)).map(renderLive)}
              </div>
          }
          {onRestoreArchived && onForgetArchived && archivedSessions.some(a => inOrg(a.orgId)) && (
            <ArchivedSection items={orgArchived} open={archivedOpen} onToggle={() => setArchivedOpen(!archivedOpen)} searching={!!search}
              sessionNames={sessionNames} historySessions={historySessions} onRestore={onRestoreArchived} onForget={onForgetArchived} />
          )}
        </div>
      )}

      {/* History tab */}
      {tab === 'history' && (
        <>
          <div className="overflow-y-auto flex-1 px-2 pb-4">
        {historyLoading && <p className="p-4 text-gray-600 text-xs">Loading…</p>}
        {groups.map(projectSessions => {
          const key = projectSessions[0].gitRoot ?? projectSessions[0].cwd ?? projectSessions[0].projectEncoded
          const rawLabel = projectSessions[0].gitRoot ?? projectSessions[0].cwd ?? projectSessions[0].projectPath
          const groupLabel = groupNames[key] ?? rawLabel.split('/').at(-1) ?? rawLabel
          const isCollapsed = collapsed[key]
          const isDragOver = dragOverGroup === key

          return (
            <div key={key} className="mt-3">
              {/* Group header */}
              <div
                className={`flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer group transition-colors ${
                  isDragOver ? 'bg-blue-900/30 border border-dashed border-blue-600' : 'hover:bg-gray-800/50'
                }`}
                onClick={() => toggleGroup(key)}
                onDragOver={e => { e.preventDefault(); setDragOverGroup(key) }}
                onDragLeave={() => setDragOverGroup(null)}
                onDrop={e => {
                  e.preventDefault()
                  setDragOverGroup(null)
                  const sessionId = e.dataTransfer.getData('text/session-id')
                  if (sessionId) setSessionGroupOverrides({ ...sessionGroupOverrides, [sessionId]: key })
                }}
              >
                <span className="text-gray-500 group-hover:text-gray-400 transition-colors">
                  <FolderIcon open={!isCollapsed} />
                </span>
                <InlineEdit
                  value={groupLabel}
                  onSave={name => renameGroup(key, name)}
                  className="text-xs font-semibold text-gray-400 group-hover:text-gray-300 flex-1 truncate transition-colors"
                />
                <span className="text-xs text-gray-700 bg-gray-800 rounded-full px-1.5 py-0.5 font-medium ml-auto flex-shrink-0">
                  {projectSessions.length}
                </span>
              </div>

              {/* Session rows */}
              {!isCollapsed && (
                <div className="ml-3 mt-0.5 border-l border-gray-800/60 pl-2">
                  {projectSessions.map(s => {
                    const name = sessionNames[s.sessionId] ?? s.title ?? s.firstUserMessage ?? 'Empty session'
                    const isActive = selectedHistoryId === s.sessionId
                    const isEditing = editingSessionId === s.sessionId

                    return (
                      <div
                        key={s.sessionId}
                        draggable
                        onDragStart={e => {
                          e.dataTransfer.setData('text/session-id', s.sessionId)
                          e.dataTransfer.effectAllowed = 'move'
                        }}
                        className={`group/session flex items-stretch rounded-md transition-colors cursor-grab active:cursor-grabbing ${
                          isActive ? 'bg-gray-800 border-l-2 border-l-blue-500 -ml-px' : 'hover:bg-gray-800/50'
                        }`}
                      >
                        <button
                          onClick={() => onSelectHistory(s.sessionId, s.cwd, s.orgId)}
                          className="flex-1 text-left px-2 py-2 min-w-0"
                        >
                          <div className="flex items-center gap-1 min-w-0">
                            <InlineEdit
                              value={name}
                              onSave={n => renameSession(s.sessionId, n)}
                              forceEdit={isEditing}
                              onEditDone={() => setEditingSessionId(null)}
                              className="text-xs text-gray-300 flex-1 truncate leading-relaxed"
                            />
                            {!isEditing && (
                              <button
                                onClick={e => { e.stopPropagation(); setEditingSessionId(s.sessionId) }}
                                className="opacity-0 group-hover/session:opacity-100 text-gray-600 hover:text-gray-300 text-xs flex-shrink-0"
                                title="Rename"
                              >✎</button>
                            )}
                          </div>
                          <p className="text-xs text-gray-600 mt-0.5">
                            {s.messageCount} msgs · {s.lastTimestamp ? new Date(s.lastTimestamp).toLocaleDateString() : '—'}
                            {(usage?.sessions[s.sessionId]?.costUSD ?? 0) > 0 && (
                              <span className="text-emerald-700"> · {fmtCost(usage!.sessions[s.sessionId].costUSD)}</span>
                            )}
                          </p>
                        </button>
                        <button
                          onClick={e => {
                            e.stopPropagation()
                            if (window.confirm(`Delete "${name}"? It moves to a trash folder (not permanently gone), but disappears from here.`)) {
                              onDeleteSession(s.sessionId)
                            }
                          }}
                          className="opacity-0 group-hover/session:opacity-100 px-2 text-gray-600 hover:text-red-400 transition-all flex-shrink-0 text-sm"
                          title="Delete session"
                        >×</button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
        </>
      )}

      {/* PRs tab — GitHub workload inbox */}
      {tab === 'prs' && (
        <>
          <div className="px-3 py-2 border-b border-gray-800/40 flex items-center justify-between gap-2">
            <span className="text-xs text-gray-600">
              {inbox ? `${nonDismissedPrCount} open · updated ${formatRelativeDate(inbox.fetchedAt)}` : 'Loading your GitHub PRs…'}
            </span>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                onClick={onOpenPrDashboard}
                className="bg-gray-800 hover:bg-gray-700 text-gray-200 rounded px-2.5 py-1 text-xs font-medium"
                title="Open PR dashboard"
              >📊 Stats</button>
              <button
                onClick={onRefreshInbox}
                disabled={inboxRefreshing}
                className="bg-gray-800 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-200 rounded px-2.5 py-1 text-xs font-medium flex items-center gap-1.5"
              >
                {inboxRefreshing && <span className="inline-block w-3 h-3 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />}
                {inboxRefreshing ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </div>
          {inbox?.error && (
            <div className="px-3 py-1.5 border-b border-yellow-800/40 bg-yellow-900/20 text-yellow-500 text-xs">{inbox.error}</div>
          )}
          {dismissedPrCount > 0 && (
            <div className="px-3 py-1.5 border-b border-gray-800/40">
              <button
                onClick={() => setShowDismissedPrs(v => !v)}
                className="text-xs text-gray-600 hover:text-gray-400"
              >{showDismissedPrs ? `Hide dismissed (${dismissedPrCount})` : `Show ${dismissedPrCount} dismissed`}</button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto px-3 py-3">
            {inboxLoading && !inbox
              ? <p className="text-xs text-gray-600 text-center mt-8">Loading…</p>
              : <div className="flex flex-col gap-4">
                  {inboxSections.map(section => {
                    const isMerged = section.key === 'mergedRecent'
                    const collapsed = isMerged && mergedCollapsed
                    return (
                      <div key={section.key}>
                        <button
                          onClick={isMerged ? () => setMergedCollapsed(v => !v) : undefined}
                          className={`w-full flex items-center gap-2 mb-1.5 ${isMerged ? 'cursor-pointer' : 'cursor-default'}`}
                        >
                          <span className={`text-xs font-semibold uppercase tracking-wide ${section.accent}`}>{section.title}</span>
                          <span className="text-xs text-gray-700 bg-gray-800 rounded-full px-1.5 py-0.5 font-medium">{section.items.length}</span>
                          {isMerged && <span className="text-xs text-gray-600 ml-auto">{collapsed ? '▸' : '▾'}</span>}
                        </button>
                        {!collapsed && (
                          section.items.length === 0
                            ? <p className="text-xs text-gray-700 pl-1">Nothing here 🎉</p>
                            : <div className="flex flex-col gap-1.5">
                                {section.items.map(pr => (
                                  <InboxPrCard
                                    key={pr.url}
                                    pr={pr}
                                    isDismissed={!!dismissedPrs[pr.url]}
                                    onToggleDismiss={toggleDismissPr}
                                    onAttachLive={onAttachLive}
                                    onSelectHistory={onSelectHistory}
                                  />
                                ))}
                              </div>
                        )}
                      </div>
                    )
                  })}
                  {fromSessions.length > 0 && (
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">From sessions</span>
                        <span className="text-xs text-gray-700 bg-gray-800 rounded-full px-1.5 py-0.5 font-medium">{fromSessions.length}</span>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {fromSessions.map(e => (
                          <PrSessionCard
                            key={e.prUrl + (e.liveId ?? e.sessionId ?? '')}
                            entry={e}
                            title={getPrSessionTitle(e, sessionNames, historySessions)}
                            isPinned={!!pinnedPrs[e.prUrl]}
                            isDismissed={!!dismissedPrs[e.prUrl]}
                            onTogglePin={togglePinPr}
                            onToggleDismiss={toggleDismissPr}
                            onRename={renamePrEntry}
                            onAttachLive={onAttachLive}
                            onSelectHistory={onSelectHistory}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
            }
          </div>
        </>
      )}

      {/* Usage tab — per-org token/cost standing */}
      {tab === 'usage' && (
        <div className="flex-1 overflow-y-auto px-3 py-3">
          {!usage
            ? <p className="text-xs text-gray-600 text-center mt-8">Scanning transcripts…</p>
            : <div className="flex flex-col gap-3">
                {orgs.filter(o => activeOrgId === 'all' || o.id === activeOrgId).map(org => {
                  const u: OrgUsage | undefined = usage.orgs[org.id]
                  if (!u) return (
                    <div key={org.id} className="rounded-lg bg-gray-900 px-3 py-2.5">
                      <p className="text-sm text-gray-100 font-medium">{org.name}</p>
                      <p className="text-xs text-gray-600 mt-1">No usage recorded</p>
                    </div>
                  )
                  return (
                    <div key={org.id} className="rounded-lg bg-gray-900 px-3 py-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-sm text-gray-100 font-medium">{org.name}</span>
                        <span className="text-xs text-gray-500">{u.sessions} sessions</span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 mb-2">
                        {([['5h', u.last5h], ['24h', u.last24h], ['7d', u.last7d]] as const).map(([label, w]) => (
                          <div key={label} className="rounded bg-gray-800/60 px-2 py-1.5 text-center">
                            <p className="text-[10px] text-gray-500 uppercase">{label}</p>
                            <p className="text-sm text-white font-semibold">{fmtCost(w.costUSD)}</p>
                            <p className="text-[10px] text-gray-600">{fmtTokens(w.outputTokens)} out</p>
                          </div>
                        ))}
                      </div>
                      <div className="flex items-center justify-between text-xs text-gray-500">
                        <span>All-time value: <span className="text-gray-300 font-medium">{fmtCost(u.totalCostUSD)}</span></span>
                        <span>{fmtTokens(u.totalTokens.input + u.totalTokens.output)} in+out · {fmtTokens(u.totalTokens.cacheRead)} cached</span>
                      </div>
                    </div>
                  )
                })}
                <p className="text-[10px] text-gray-700 leading-relaxed px-1">
                  Costs are estimated API-equivalent value computed from transcripts (you pay via subscription).
                  The 5h and 7d windows mirror your plan&apos;s rate-limit windows — for official remaining quota run
                  <code className="text-gray-500"> /usage</code> inside any Claude session.
                </p>
              </div>
          }
        </div>
      )}

    </aside>
      {/* Reminder banner: outside the aside so it shows when the list is hidden */}
      {dueNote && (
        <div className="fixed bottom-4 left-4 z-50 w-80 rounded-lg border border-amber-700/60 bg-gray-900 shadow-xl p-3">
          <p className="text-[11px] uppercase tracking-wide text-amber-400 mb-1">⏰ Reminder</p>
          <p className="text-sm text-gray-100 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">{dueNote.text}</p>
          <div className="flex items-center justify-end gap-3 mt-2 text-xs">
            <button
              onClick={() => { setReminder(dueNote.id, toLocalInput(Date.now() + 10 * 60_000)); setDueNote(null) }}
              className="text-gray-400 hover:text-white"
            >Snooze 10m</button>
            <button onClick={() => setDueNote(null)} className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium">Dismiss</button>
          </div>
        </div>
      )}
    </div>
  )
}
