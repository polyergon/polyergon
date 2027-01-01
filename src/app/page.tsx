'use client'
import { withOrg } from '@/lib/activeOrg'
import { useState, useEffect, useRef, useCallback } from 'react'
import dynamic from 'next/dynamic'
import { Sidebar, listVisible, findHistory, type SidebarTab } from './components/Sidebar'

// xterm.js uses `window`/`self` — must not run on the server
const Terminal = dynamic(() => import('./components/Terminal').then(m => ({ default: m.Terminal })), { ssr: false })
import { NewSessionDialog } from './components/NewSessionDialog'
import { RecordMeetingDialog } from './components/RecordMeetingDialog'
import { MeetingView } from './components/MeetingView'
import { MeetingsLibrary } from './components/MeetingsLibrary'
import { SkillsPage } from './components/SkillsPage'
import { NotesPage } from './components/NotesPage'
import { CommandPalette, type PaletteItem } from './components/CommandPalette'
import { SlackInbox } from './components/SlackInbox'
import { AutomationsPage } from './components/AutomationsPage'
import { HomePage } from './components/HomePage'
import { WatcherDialog } from './components/WatcherDialog'
import { SettingsPage, type SettingsGuard } from './components/SettingsPage'
import '@/hooks/useInstallPrompt' // start listening for Chrome's install offer at load
import { PipelinePage } from './components/PipelinePage'
import { DiffPage } from './components/DiffPage'
import { TaskBoard } from './components/TaskBoard'
import { FactoryPage } from './components/FactoryPage'
import { AgentsView } from './components/AgentsView'
import { useSlackWatchers } from '@/hooks/useSlackWatchers'
import type { SlackWatcher } from '@/lib/slackWatchers'
import { setActiveOrg } from '@/lib/activeOrg'
import { CONNECT_SLACK_EVENT, CLAUDE_LOGIN_EVENT } from './components/SlackProblemBanner'
import type { SlackMention } from '@/lib/slackBridge'
import { useNotes } from '@/hooks/useNotes'
import { usePipelines } from '@/hooks/usePipelines'
import { PrDashboard } from './components/PrDashboard'
import { UsageDashboard } from './components/UsageDashboard'
import { useSessions } from '@/hooks/useSessions'
import { useSessionNames } from '@/hooks/useSessionNames'
import { useDesktopNotifications } from '@/hooks/useDesktopNotifications'
import { useTerminal } from '@/hooks/useTerminal'
import { HistoryPanel } from './components/HistoryPanel'
import { usePrSessions } from '@/hooks/usePrSessions'
import { usePrInbox } from '@/hooks/usePrInbox'
import { useOrgs } from '@/hooks/useOrgs'
import { useMeetings } from '@/hooks/useMeetings'
import { useUsage } from '@/hooks/useUsage'
import { useLimits } from '@/hooks/useLimits'

const MIN_SIDEBAR = 160
const MAX_SIDEBAR = 600
const DEFAULT_SIDEBAR = 288 // w-72

type View = { mode: 'empty' } | { mode: 'live' } | { mode: 'meeting'; meetingId: string } | { mode: 'prdash' } | { mode: 'usagedash' } | { mode: 'meetinglib' } | { mode: 'skills'; name: string | null } | { mode: 'notes'; id: string | null } | { mode: 'slack' } | { mode: 'automations' } | { mode: 'settings' } | { mode: 'pipeline'; liveId: string } | { mode: 'diff'; liveId: string } | { mode: 'board' } | { mode: 'agents' } | { mode: 'factory' }

export default function Home() {
  const { sessions, loading, deleteSession, refresh: refreshSessions } = useSessions()
  const { names: savedNames } = useSessionNames()
  const { permission: notificationPermission, enabled: notificationsOn, requestPermission: requestNotificationPermission, notifyNeedsInput } = useDesktopNotifications()
  const { removeWorktree, sendToLive, ws, liveSessions, activeSessionId, lastCreatedId, sessionError, setSessionError, attachSession, createSession, resumeSession, resumeAllSessions, killLiveSession, compactSession, setRemote } = useTerminal()
  const [reading, setReading] = useState(false)
  // Usage-limit and stall alerts from the server
  useEffect(() => {
    if (!ws) return
    const on = (e: MessageEvent) => {
      try {
        const m = JSON.parse(e.data)
        if (m.type === 'session-alert') notifyNeedsInput(m.title, m.body, () => { attachSession(m.id); setView({ mode: 'live' }) })
      } catch { /* not JSON */ }
    }
    ws.addEventListener('message', on)
    return () => ws.removeEventListener('message', on)
  }, [ws, notifyNeedsInput, attachSession])
  const { watchers, watcherError, watcherCmd } = useSlackWatchers(ws, (title, body) => notifyNeedsInput(`👂 ${title}`, body))
  const [showWatcherDialog, setShowWatcherDialog] = useState(false)
  const [editWatcher, setEditWatcher] = useState<SlackWatcher | null>(null)
  const { found: prsFound, findPrs, markReady, removePipelinePr, setPipelinePostMerge, instructPipeline, removePipeline, setPipelineAuto, pipelines, pipelineError, startPipeline, stopPipeline, addPipelinePr, setPrReview, actPipeline, dismissPipeline } = usePipelines(ws, (title, body) => notifyNeedsInput(`⚡ ${title}`, body))
  // prEntries still feeds the notification-suppression logic; the PRs tab
  // itself now renders the GitHub workload inbox
  const { entries: prEntries } = usePrSessions(ws)
  const { inbox, loading: inboxLoading, refreshing: inboxRefreshing, refresh: refreshInbox } = usePrInbox(ws)
  const { orgs, addOrg, refreshOrgs } = useOrgs()
  const { notes, setNotes } = useNotes()
  const [skillsVersion, setSkillsVersion] = useState(0)
  const { startError: meetingStartError, meetings, live: meetingLive, activeMeeting, startMeeting, resumeMeeting, stopMeeting, askMeeting, addMeetingContext, micTest, refreshMeetings } = useMeetings(ws)
  const { usage } = useUsage()
  const { limits } = useLimits()
  const [view, setViewRaw] = useState<View>({ mode: 'empty' })
  // Leaving Settings with unsaved edits asks first (Save / Discard / Keep editing).
  const settingsGuard = useRef<SettingsGuard | null>(null)
  const [leaveTo, setLeaveTo] = useState<View | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const setView = useCallback((next: View | ((v: View) => View)) => {
    const target = typeof next === 'function' ? next(viewRef.current) : next
    if (viewRef.current.mode === 'settings' && target.mode !== 'settings' && settingsGuard.current?.dirty) { setLeaveTo(target); return }
    setViewRaw(target)
  }, [])
  const [showDialog, setShowDialog] = useState(false)
  const [sideTab, setSideTab] = useState<SidebarTab>('live')
  const listShown = listVisible(sideTab, view.mode)
  // Open-session tabs above the main area (live ids), kept across reloads
  const [openTabs, setOpenTabs] = useState<string[]>([])
  useEffect(() => { try { setOpenTabs(JSON.parse(localStorage.getItem('polyergon-open-tabs') ?? '[]')) } catch {} }, [])
  const saveTabs = (t: string[]) => { setOpenTabs(t); try { localStorage.setItem('polyergon-open-tabs', JSON.stringify(t)) } catch {} }
  const [showRecordDialog, setShowRecordDialog] = useState(false)
  // Set when this tab clicked "Start recording" — switches the view to the
  // meeting once the server confirms it (guards against jumping into meetings
  // started elsewhere / already running on page load)
  const awaitingMeetingStartRef = useRef(false)
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR)
  // Loaded after mount — localStorage in the initializer causes a hydration mismatch
  const [customPaths, setCustomPaths] = useState<string[]>([])
  useEffect(() => {
    try { setCustomPaths(JSON.parse(localStorage.getItem('customPaths') ?? '[]')) } catch {}
  }, [])
  // Active org filter: 'all' or an org id. Scopes the sidebar (live sessions,
  // history, PRs, notes) and pre-selects the org in the New Session dialog.
  // Saved value loads after mount — reading localStorage in the initializer
  // makes the server and client first-render disagree (hydration error).
  const [activeOrgId, setActiveOrgId] = useState<string>('all')
  // Slack/skills calls follow the org switcher (set during render so children's first fetch sees it)
  setActiveOrg(activeOrgId)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('claude-active-org')
      if (saved) setActiveOrgId(saved)
    } catch {}
  }, [])
  function switchOrg(id: string) {
    setActiveOrgId(id)
    try { localStorage.setItem('claude-active-org', id) } catch {}
  }
  const draggingRef = useRef(false)
  const pendingNameRef = useRef<string>('')
  // Only carries names set at creation time this session (via pendingNameRef);
  // the Sidebar loads persisted names from localStorage itself. Do NOT seed
  // this from localStorage — feeding the whole saved map back through here
  // races the Sidebar's own load and clobbers live renames.
  const boardFolders = Array.from(new Set([...sessions.map(s => s.cwd).filter(Boolean) as string[], ...customPaths])).filter(p => !/\/General(\/[^/]+)?$|\/\.(claude-session-manager|polyergon[^/]*)(\/|$)|^\/private\/(tmp|var\/folders)\//.test(p)).sort((a, b) => (a.split('/').at(-1) ?? a).localeCompare(b.split('/').at(-1) ?? b))
  const setAutomateFor = (liveId: string | null) => liveId && setView({ mode: 'pipeline', liveId })
  const [hideNotifyBanner, setHideNotifyBanner] = useState(false)
  const [sessionNameOverrides, setSessionNameOverrides] = useState<Record<string, string>>({})
  // Per-session alert bookkeeping (not just the currently-viewed session) —
  // previous status, when a session was created via this client (so its own
  // startup thinking→waiting dance doesn't alert), and the debounce timer,
  // all keyed by session id.
  const prevStatusesRef = useRef<Record<string, string>>({})
  const recentlyCreatedRef = useRef<Record<string, number>>({})
  const dohTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const wsRef = useRef<WebSocket | null>(null)
  useEffect(() => { wsRef.current = ws }, [ws])

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    draggingRef.current = true
    const startX = e.clientX
    const startWidth = sidebarWidth

    function onMove(ev: MouseEvent) {
      if (!draggingRef.current) return
      const next = Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, startWidth + ev.clientX - startX))
      setSidebarWidth(next)
    }
    function onUp() {
      draggingRef.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [sidebarWidth])

  // lastCreatedId only fires for a genuinely new pty spawn (create / first
  // resume), not plain attach — that's what marks the boot-suppression window.
  useEffect(() => {
    if (!lastCreatedId) return
    recentlyCreatedRef.current[lastCreatedId] = Date.now()
    // Refresh history shortly after, once Claude's transcript file exists,
    // so this new session gets a real name instead of falling back to its
    // (often meaningless) auto-generated folder hash.
    const t = setTimeout(refreshSessions, 4000)
    return () => clearTimeout(t)
  }, [lastCreatedId, refreshSessions])

  // Tracks every live session's status transitions (not just the one
  // currently open), so a background session finishing while you're looking
  // at something else still plays a sound / shows a notification.
  const BOOT_SUPPRESS_MS = 8000
  // Only trust a fetched PR status to suppress a notification if it's recent
  // — there's no background polling loop, so a status from a while ago could
  // be stale (e.g. a reviewer requested changes since). Stale/unknown status
  // always fails open and notifies as usual.
  const PR_STATUS_STALE_MS = 30 * 60 * 1000

  useEffect(() => {
    for (const s of liveSessions) {
      const prev = prevStatusesRef.current[s.id]

      if (prev === 'thinking' && s.status === 'waiting') {
        const createdAt = recentlyCreatedRef.current[s.id]
        const justBooted = createdAt !== undefined && Date.now() - createdAt < BOOT_SUPPRESS_MS

        const prStatus = prEntries.find(e => e.source === 'live' && e.liveId === s.id)?.status
        const prStatusFresh = prStatus && Date.now() - prStatus.fetchedAt < PR_STATUS_STALE_MS
        const prBlockedNotActionable = prStatusFresh
          && prStatus.state === 'OPEN'
          && prStatus.reviewDecision !== 'CHANGES_REQUESTED'
          && prStatus.checks !== 'failing'

        if (!justBooted && !prBlockedNotActionable) {
          // Debounce: only alert if status stays 'waiting' for a few seconds —
          // a multi-step task can briefly dip back to 'waiting' between tool
          // calls, and re-entering 'thinking' below cancels this pending timer
          // so that blip never fires its own notification.
          const existing = dohTimersRef.current[s.id]
          if (existing) clearTimeout(existing)
          const sessionId = s.id
          const historyMatch = s.claudeSessionId ? findHistory(sessions, s.claudeSessionId) : undefined
          const rawName = sessionNameOverrides[sessionId] || historyMatch?.firstUserMessage || s.cwd?.split('/').at(-1) || 'Session'
          const name = rawName.length > 80 ? rawName.slice(0, 80) + '…' : rawName
          const folder = s.cwd?.split('/').at(-1)
          const label = folder && !name.startsWith(folder) ? `${name} (${folder})` : name
          dohTimersRef.current[sessionId] = setTimeout(() => {
            delete dohTimersRef.current[sessionId]
            notifyNeedsInput('Claude needs your input', label, () => handleAttachLive(sessionId))
          }, 4000)
        }
      } else if (prev === 'waiting' && s.status === 'thinking') {
        // Cancel a pending notification from a false 'waiting' blip — Claude
        // is still working, this isn't the real completion.
        const existing = dohTimersRef.current[s.id]
        if (existing) { clearTimeout(existing); delete dohTimersRef.current[s.id] }
      }

      prevStatusesRef.current[s.id] = s.status
    }
  }, [liveSessions, notifyNeedsInput, sessionNameOverrides, prEntries])

  // When live session is created, switch to terminal, save pending name, send pending prompt
  useEffect(() => {
    if (!activeSessionId) return
    setView({ mode: 'live' })

    // Persist the name entered in the dialog
    if (pendingNameRef.current) {
      const name = pendingNameRef.current
      pendingNameRef.current = ''
      try {
        const existing = JSON.parse(localStorage.getItem('claude-session-names') ?? '{}')
        existing[activeSessionId] = name
        localStorage.setItem('claude-session-names', JSON.stringify(existing))
      } catch {}
      setSessionNameOverrides(prev => ({ ...prev, [activeSessionId]: name }))
    }

  }, [activeSessionId])
  useEffect(() => {
    if (activeSessionId && !openTabs.includes(activeSessionId)) saveTabs([...openTabs, activeSessionId])
  }, [activeSessionId]) // eslint-disable-line react-hooks/exhaustive-deps
  const shownTabs = openTabs.filter(id => liveSessions.some(s => s.id === id))
  // ⌥1–9 switches tabs (⌘1–9 belongs to the browser)
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const n = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (!n || !e.altKey || e.metaKey || e.ctrlKey) return
      const id = shownTabs[+n - 1]
      if (id) { e.preventDefault(); handleAttachLive(id) }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }) // eslint-disable-line react-hooks/exhaustive-deps
  const liveName = (id: string) => { const s = liveSessions.find(x => x.id === id); return (s && (savedNames[s.id] || (s.claudeSessionId && savedNames[s.claudeSessionId]) || sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1))) || 'Session' }
  const orgLive = liveSessions.filter(s => activeOrgId === 'all' || (s.orgId ?? 'default') === activeOrgId)
  const fiveHour = Math.max(-1, ...Object.entries(limits?.orgs ?? {}).filter(([id]) => activeOrgId === 'all' || id === activeOrgId).map(([, o]) => o.fiveHour?.percent ?? -1))

  function handleNewSession(cwd: string, name: string, orgId: string, backend: string, model: string, prompt?: string, worktree?: boolean) {
    setShowDialog(false)
    pendingNameRef.current = name
    // Persist custom path so it appears in the dialog next time
    if (cwd !== 'general' && !sessions.some(s => s.cwd === cwd)) {
      const updated = Array.from(new Set([cwd, ...customPaths])).slice(0, 20)
      setCustomPaths(updated)
      try { localStorage.setItem('customPaths', JSON.stringify(updated)) } catch {}
    }
    createSession(cwd, orgId, name, backend, model, prompt, worktree)
  }

  function handleHistoryClick(sessionId: string, cwd: string | null, orgId?: string) {
    if (cwd) {
      resumeSession(cwd, sessionId, orgId)
    } else {
      createSession('')
    }
    // view switches to 'live' when activeSessionId updates via useEffect
  }

  // Slack tab only when Slack is set up for this org
  const [slackOn, setSlackOn] = useState(false)
  useEffect(() => {
    fetch(`/api/slack/configured?org=${encodeURIComponent(activeOrgId)}`).then(r => r.json()).then(d => setSlackOn(!!d.configured)).catch(() => {})
  }, [activeOrgId])

  function handleAttachLive(id: string) {
    attachSession(id)
    setView({ mode: 'live' })
  }

  function handleResumeLive(id: string) {
    const session = liveSessions.find(s => s.id === id)
    if (session?.claudeSessionId) resumeSession(session.cwd, session.claudeSessionId)
  }

  function handleResumeById(sessionId: string, name: string, orgId: string, backend: string, model: string) {
    setShowDialog(false)
    pendingNameRef.current = name
    // Spawn in a fresh General folder (same as clicking "General") so the
    // resumed session opens as its own window instead of squatting in $HOME.
    resumeSession('general', sessionId, orgId, name, backend, model)
  }

  function handleDeleteLive(id: string, claudeSessionId: string | null) {
    killLiveSession(id)
    if (claudeSessionId) deleteSession(claudeSessionId)
  }

  function handleStartMeeting(title: string, orgId: string) {
    awaitingMeetingStartRef.current = true // the dialog closes once the server confirms
    startMeeting(title, orgId)
  }

  // "Review" on a dashboard PR: spawn a fresh session that runs the /cr
  // review skill on the PR (gh works from any cwd, so General is fine)
  // Slack inbox → a new session that works the request and drafts a reply
  function handleSlackAgent(m: SlackMention) {
    const prompt =
      `Someone needs me on Slack. ${m.isDm ? `Direct message from ${m.author}` : `${m.author} in #${m.channel}`}: ${m.permalink} . ` +
      'Read the message and its whole thread with the Slack connector, figure out what they need, and look into it (code, docs, data) as far as you can. ' +
      'Then show me a draft reply. Do not post anything to Slack until I approve it.'
    const name = `Slack: ${m.author}${m.isDm ? '' : ` #${m.channel}`}`.slice(0, 60)
    pendingNameRef.current = name
    createSession('general', activeOrgId === 'all' ? undefined : activeOrgId, name, undefined, undefined, prompt)
  }

  // "Connect Slack" from a Slack error: a NEW session in this org running /mcp (your click)
  useEffect(() => {
    const open = () => {
      pendingNameRef.current = 'Connect Slack'
      createSession('general', activeOrgId === 'all' ? undefined : activeOrgId, 'Connect Slack', undefined, undefined, '/mcp')
    }
    // Not logged in: Claude shows its own sign-in screen at startup. Logged in: /login switches account.
    const login = () => {
      pendingNameRef.current = 'Claude sign-in'
      createSession('general', activeOrgId === 'all' ? undefined : activeOrgId, 'Claude sign-in', undefined, undefined, '/login')
    }
    window.addEventListener(CONNECT_SLACK_EVENT, open)
    window.addEventListener(CLAUDE_LOGIN_EVENT, login)
    return () => { window.removeEventListener(CONNECT_SLACK_EVENT, open); window.removeEventListener(CLAUDE_LOGIN_EVENT, login) }
  }, [activeOrgId, createSession])

  function handleReviewWithClaude(url: string) {
    const crName = `CR ${url.match(/([\w.-]+)\/pull\/(\d+)/)?.[0] ?? ''}`.trim()
    pendingNameRef.current = crName
    createSession('general', activeOrgId === 'all' ? undefined : activeOrgId, crName, undefined, undefined, `cr ${url}`)
  }

  // Jump into the meeting view once the server confirms the start we requested
  useEffect(() => {
    if (awaitingMeetingStartRef.current && activeMeeting) {
      awaitingMeetingStartRef.current = false
      setShowRecordDialog(false)
      setView({ mode: 'meeting', meetingId: activeMeeting.id })
    }
  }, [activeMeeting])

  // ⌘K palette: everything searchable, built when the palette opens
  const paletteSkills = useRef<{ name: string; description: string }[] | null>(null)
  useEffect(() => { fetch(withOrg('/api/skills')).then(r => r.json()).then(d => { paletteSkills.current = d.skills ?? [] }).catch(() => {}) }, [skillsVersion, activeOrgId])
  const paletteItems = useCallback((): PaletteItem[] => {
    const nameOf = (id: string, claudeId: string | null, cwd: string) =>
      sessionNameOverrides[id] || (claudeId && sessionNameOverrides[claudeId]) || findHistory(sessions, claudeId)?.firstUserMessage || cwd.split('/').at(-1) || 'Session'
    const liveIds = new Set(liveSessions.map(s => s.claudeSessionId))
    const day = (t: number | string) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    return [
      { id: 'home', group: 'Actions', label: 'Home', run: () => setView({ mode: 'empty' }) },
      { id: 'new-session', group: 'Actions', label: 'New session', run: () => setShowDialog(true) },
      { id: 'record', group: 'Actions', label: 'Record a meeting', run: () => setShowRecordDialog(true) },
      { id: 'recordings', group: 'Actions', label: 'Open recordings', run: () => setView({ mode: 'meetinglib' }) },
      { id: 'notes', group: 'Actions', label: 'Open notes', run: () => setView({ mode: 'notes', id: null }) },
      { id: 'settings', group: 'Actions', label: 'Open settings', run: () => setView({ mode: 'settings' }) },
      { id: 'factory', group: 'Actions', label: 'Open the Factory', run: () => setView({ mode: 'factory' }) },
      { id: 'board', group: 'Actions', label: 'Open task board', run: () => setView({ mode: 'board' }) },
      { id: 'agents', group: 'Actions', label: 'Open agents and decisions', run: () => setView({ mode: 'agents' }) },
      { id: 'skills', group: 'Actions', label: 'Open skills', run: () => setView({ mode: 'skills', name: null }) },
      { id: 'usage', group: 'Actions', label: 'Open usage', run: () => setView({ mode: 'usagedash' }) },
      { id: 'prs', group: 'Actions', label: 'Open PR dashboard', run: () => setView({ mode: 'prdash' }) },
      { id: 'slack', group: 'Actions', label: 'Open Slack inbox', run: () => setView({ mode: 'slack' }) },
      { id: 'automations', group: 'Actions', label: 'Open automations', run: () => setView({ mode: 'automations' }) },
      ...liveSessions.map(s => ({ id: s.id, group: 'Live sessions', label: nameOf(s.id, s.claudeSessionId, s.cwd).slice(0, 90), hint: s.status, run: () => handleAttachLive(s.id) })),
      ...sessions.filter(h => !h.headless && !liveIds.has(h.sessionId)).map(h => ({
        id: h.sessionId, group: 'History', label: (sessionNameOverrides[h.sessionId] || h.firstUserMessage || h.cwd?.split('/').at(-1) || 'Session').slice(0, 90),
        hint: h.lastTimestamp ? day(h.lastTimestamp) : undefined, run: () => handleHistoryClick(h.sessionId, h.cwd, h.orgId),
      })),
      ...meetings.map(m => ({ id: m.id, group: 'Meetings', label: m.title, hint: day(m.startedAt), run: () => setView({ mode: 'meeting', meetingId: m.id }) })),
      ...notes.map(n => ({ id: n.id, group: 'Notes', label: n.text.split('\n').find(l => l.trim())?.trim().slice(0, 90) || 'Untitled', hint: day(n.createdAt), run: () => setView({ mode: 'notes', id: n.id }) })),
      ...(paletteSkills.current ?? []).map(sk => ({ id: sk.name, group: 'Skills', label: sk.name, hint: sk.description.slice(0, 60), run: () => setView({ mode: 'skills', name: sk.name }) })),
    ]
  }, [liveSessions, sessions, meetings, notes, sessionNameOverrides]) // eslint-disable-line react-hooks/exhaustive-deps

  const viewedMeeting = view.mode === 'meeting' ? meetings.find(m => m.id === view.meetingId) ?? null : null

  return (
    <div className="flex h-screen bg-[#0d1117] text-white overflow-hidden">
      <div style={{ width: (listShown ? sidebarWidth : 0) + 56, flexShrink: 0 }} className="h-screen overflow-hidden">
        <Sidebar
          tab={sideTab}
          onTab={setSideTab}
          viewMode={view.mode}
          liveSessions={liveSessions}
          orgs={orgs}
          activeOrgId={activeOrgId}
          onSwitchOrg={switchOrg}
          historySessions={sessions}
          historyLoading={loading}
          activeSessionId={activeSessionId}
          selectedHistoryId={null}
          sessionNameOverrides={sessionNameOverrides}
          onAttachLive={handleAttachLive}
          onKillLive={killLiveSession}
          onRemoveWorktree={removeWorktree}
          onReview={id => setView({ mode: 'diff', liveId: id })}
          onDeleteLive={handleDeleteLive}
          onResumeLive={handleResumeLive}
          onResumeAll={resumeAllSessions}
          onCompact={compactSession}
          onSetRemote={setRemote}
          onNewSession={() => setShowDialog(true)}
          onSelectHistory={handleHistoryClick}
          onDeleteSession={deleteSession}
          inbox={inbox}
          inboxLoading={inboxLoading}
          inboxRefreshing={inboxRefreshing}
          onRefreshInbox={refreshInbox}
          onOpenPrDashboard={() => setView({ mode: 'prdash' })}
          meetings={meetings}
          selectedMeetingId={view.mode === 'meeting' ? view.meetingId : null}
          onSelectMeeting={(id) => setView({ mode: 'meeting', meetingId: id })}
          onRecordMeeting={() => setShowRecordDialog(true)}
          onOpenMeetingLibrary={() => setView({ mode: 'meetinglib' })}
          pipelines={pipelines}
          onOrgsChanged={refreshOrgs}
          onRenameLive={(id, name) => ws?.send(JSON.stringify({ type: 'rename-live', id, name }))}
          notes={notes}
          setNotes={setNotes}
          onOpenNotes={id => setView({ mode: 'notes', id })}
          onOpenSkills={name => setView({ mode: 'skills', name })}
          onOpenSettings={() => setView({ mode: 'settings' })}
          onOpenBoard={() => setView({ mode: 'board' })}
          onOpenFactory={() => setView({ mode: 'factory' })}
          onOpenAgents={() => setView({ mode: 'agents' })}
          onOpenSlack={slackOn ? () => setView({ mode: 'slack' }) : undefined}
          onOpenAutomations={() => setView({ mode: 'automations' })}
          onHome={() => setView({ mode: 'empty' })}
          selectedNoteId={view.mode === 'notes' ? view.id : null}
          selectedSkill={view.mode === 'skills' ? view.name : null}
          skillsVersion={skillsVersion}
          onAutomate={setAutomateFor}
          usage={usage}
          onOpenUsage={() => setView({ mode: 'usagedash' })}
        />
      </div>

      {/* Drag handle */}
      {listShown && <div
        onMouseDown={onMouseDown}
        className="w-1 flex-shrink-0 bg-gray-800 hover:bg-blue-500 cursor-col-resize transition-colors"
      />}

      <div className="flex-1 min-w-0 flex flex-col">
      {/* Open sessions as tabs */}
      <div className="h-9 flex-shrink-0 flex items-end gap-0.5 pl-2 pr-2 bg-[#090c12] border-b border-gray-800/60">
        <div className="flex-1 min-w-0 flex items-end gap-0.5 overflow-x-auto">
          {shownTabs.map((id, i) => {
            const s = liveSessions.find(x => x.id === id)!
            const on = view.mode === 'live' && id === activeSessionId
            return (
              <div key={id} onClick={() => handleAttachLive(id)} title={`${liveName(id)}${i < 9 ? `  ⌥${i + 1}` : ''}`}
                className={`group h-8 max-w-[220px] flex items-center gap-2 pl-3 pr-1.5 rounded-t-lg text-xs cursor-pointer whitespace-nowrap ${on ? 'bg-[#0d1117] text-white' : 'text-gray-500 hover:text-gray-200 hover:bg-white/5'}`}>
                <span className={`w-2 h-2 flex-shrink-0 rounded-full ${s.status === 'waiting' ? 'bg-green-400' : s.status === 'thinking' ? 'bg-blue-400 animate-pulse' : 'bg-gray-600'}`} />
                <span className="truncate">{liveName(id)}</span>
                <button aria-label="Close tab" onClick={e => { e.stopPropagation(); saveTabs(openTabs.filter(x => x !== id)); if (on) { const next = shownTabs.filter(x => x !== id)[0]; if (next) handleAttachLive(next); else setView({ mode: 'empty' }) } }}
                  className={`w-4 h-4 rounded grid place-items-center text-gray-500 hover:text-white hover:bg-white/10 ${on ? '' : 'opacity-0 group-hover:opacity-100'}`}>×</button>
              </div>
            )
          })}
          <button onClick={() => setShowDialog(true)} title="New session" className="h-8 px-2 text-gray-500 hover:text-white">＋</button>
        </div>
        <button onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))}
          className="mb-1 h-7 w-56 flex-shrink-0 flex items-center gap-2 px-2.5 rounded-md bg-gray-900 border border-gray-800 hover:border-gray-600 text-xs text-gray-500">
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          Jump to anything<kbd className="ml-auto rounded border border-gray-700 px-1 text-[10px] text-gray-400">⌘K</kbd>
        </button>
      </div>
      <div className="flex-1 relative overflow-hidden">
        {/* Recording indicator — visible whenever a meeting records in the background */}
        {activeMeeting && !(view.mode === 'meeting' && view.meetingId === activeMeeting.id) && (
          <button
            onClick={() => setView({ mode: 'meeting', meetingId: activeMeeting.id })}
            className="absolute top-0 left-0 right-0 z-20 bg-red-900/90 hover:bg-red-800 text-red-100 text-xs py-1 flex items-center justify-center gap-2 transition-colors"
          >
            <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
            Recording — {activeMeeting.title}
          </button>
        )}

        <Terminal visible={view.mode === 'live'} ws={ws} />
        {view.mode === 'live' && activeSessionId && (reading
          ? <HistoryPanel sessionId={liveSessions.find(s => s.id === activeSessionId)?.claudeSessionId ?? null}
              status={liveSessions.find(s => s.id === activeSessionId)?.status}
              onSend={text => sendToLive(activeSessionId, text)}
              onFork={at => ws?.send(JSON.stringify({ type: 'fork', liveId: activeSessionId, at }))} onClose={() => setReading(false)} />
          : <button onClick={() => setReading(true)} title="See the conversation as chat messages instead of the terminal. Right-to-left languages display correctly here."
              className="absolute top-2 right-4 z-10 text-xs px-2.5 py-1 rounded border border-gray-700 bg-gray-900/90 text-gray-300 hover:bg-gray-800">Chat view</button>)}

        {view.mode === 'usagedash' && usage && (
          <UsageDashboard
            usage={usage}
            limits={limits}
            orgs={orgs}
            activeOrgId={activeOrgId}
            historySessions={sessions}
            liveSessions={liveSessions}
            onAttachLive={handleAttachLive}
            onSelectHistory={handleHistoryClick}
          />
        )}

        {view.mode === 'prdash' && inbox && (
          <PrDashboard
            inbox={inbox}
            orgs={orgs}
            activeOrgId={activeOrgId}
            refreshing={inboxRefreshing}
            onRefresh={refreshInbox}
            onAttachLive={handleAttachLive}
            onSelectHistory={handleHistoryClick}
            onReviewWithClaude={handleReviewWithClaude}
          />
        )}

        {view.mode === 'slack' && <SlackInbox key={activeOrgId} onSendAgent={handleSlackAgent}
          sessions={liveSessions.filter(s => s.claudeSessionId && (activeOrgId === 'all' || (s.orgId ?? 'default') === activeOrgId)).map(s => ({ id: s.id, resumeId: s.claudeSessionId!, cwd: s.cwd, label: (sessionNameOverrides[s.id] || sessionNameOverrides[s.claudeSessionId!] || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1) || 'Session').slice(0, 70) }))}
          onOpenSession={handleAttachLive}
          onAskSession={(id, m) => sendToLive(id, `${m.isDm ? `${m.author} sent me a Slack DM` : `${m.author} tagged me in Slack #${m.channel}`} about this work: ${m.permalink} . Read the message and its thread with the Slack connector, check it against what we did here, and draft a reply for me. Do not post anything to Slack until I approve it.`)} orgName={activeOrgId === 'all' ? 'Default' : orgs.find(o => o.id === activeOrgId)?.name ?? 'Default'} />}

        {view.mode === 'automations' && (
          <AutomationsPage
            // Per org: a pipeline belongs to its session's org; a watcher to the org it was made in
            pipelines={pipelines.filter(p => activeOrgId === 'all' || (liveSessions.find(s => s.id === p.liveId)?.orgId ?? 'default') === activeOrgId)}
            watchers={watchers.filter(w => activeOrgId === 'all' || (w.orgId ?? 'default') === activeOrgId)}
            showMacLoops={activeOrgId === 'all' || activeOrgId === 'default'}
            watcherCmd={watcherCmd}
            onNewWatcher={() => setShowWatcherDialog(true)}
            onEditWatcher={w => setEditWatcher(w)}
            sessions={liveSessions.filter(s => s.claudeSessionId && (activeOrgId === 'all' || (s.orgId ?? 'default') === activeOrgId)).map(s => ({ id: s.id, label: (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1) || 'Session').slice(0, 70) }))}
            nameOf={id => { const s = liveSessions.find(x => x.id === id); return (s && (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1))) || 'Session' }}
            onOpen={id => setAutomateFor(id)}
            onStop={stopPipeline}
            onRemove={removePipeline}
            onReopenPr={(id, liveId, url) => removePipelinePr(id, liveId, url, true)}
          />
        )}

        {view.mode === 'agents' && (
          <AgentsView ws={ws} nameOf={liveName} ids={orgLive.map(s => s.id)}
            folderOf={id => { const s = liveSessions.find(x => x.id === id); return s?.worktree?.branch ?? s?.cwd.split('/').at(-1) ?? '' }}
            onOpen={id => { handleAttachLive(id) }} onReply={sendToLive} />
        )}

        {view.mode === 'factory' && (
          <FactoryPage
            orgId={activeOrgId}
            folders={boardFolders}
            liveSessions={liveSessions}
            pipelines={pipelines}
            onStart={t => { pendingNameRef.current = t.title.slice(0, 60); createSession(t.cwd, t.orgId, t.title.slice(0, 60), undefined, undefined, t.details ? `${t.title}\n\n${t.details}` : t.title, t.worktree, t.id) }}
            onOpenSession={handleAttachLive}
            onReview={id => setView({ mode: 'diff', liveId: id })}
            onAutomate={id => setView({ mode: 'pipeline', liveId: id })}
            onAct={(pid, lid, prUrl) => actPipeline(pid, lid, prUrl)}
          />
        )}
        {view.mode === 'board' && (
          <TaskBoard
            orgId={activeOrgId}
            folders={boardFolders}
            liveSessions={liveSessions}
            pipelines={pipelines}
            onStart={t => { pendingNameRef.current = t.title.slice(0, 60); createSession(t.cwd, t.orgId, t.title.slice(0, 60), undefined, undefined, t.details ? `${t.title}\n\n${t.details}` : t.title, t.worktree, t.id) }}
            onOpenSession={handleAttachLive}
            onReview={id => setView({ mode: 'diff', liveId: id })}
            onAutomate={id => setView({ mode: 'pipeline', liveId: id })}
            onAct={(pid, lid, prUrl) => actPipeline(pid, lid, prUrl)}
            onDismiss={dismissPipeline}
          />
        )}
        {view.mode === 'diff' && (() => {
          const lid = view.liveId
          const s = liveSessions.find(x => x.id === lid)
          const name = (s && (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1))) || 'Session'
          const prUrls = Array.from(new Set([...(s?.prUrl ? [s.prUrl] : []), ...pipelines.filter(p => p.liveId === lid).flatMap(p => p.prs.map(t => t.url))]))
          return <DiffPage key={lid} liveId={lid} sessionName={name} hasRepo={!!s?.gitRoot} prUrls={prUrls} onSend={text => sendToLive(lid, text)} onOpenSession={() => handleAttachLive(lid)} />
        })()}
        {view.mode === 'pipeline' && (() => {
          const lid = view.liveId
          const s = liveSessions.find(x => x.id === lid)
          const name = (s && (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1))) || 'Session'
          return (
            <PipelinePage
              key={lid}
              sessionName={name}
              pipeline={[...pipelines].reverse().find(p => p.liveId === lid) ?? null}
              error={pipelineError?.liveId === lid ? pipelineError.message : null}
              onOpenSession={() => handleAttachLive(lid)}
              onReview={() => setView({ mode: 'diff', liveId: lid })}
              onStart={config => startPipeline(lid, config)}
              onStop={stopPipeline}
              onAddPr={(id, url, review) => addPipelinePr(id, lid, url, review)}
              onSetPrReview={(id, url, review) => setPrReview(id, lid, url, review)}
              onTell={(id, url, text) => instructPipeline(id, lid, url, text)}
              onSetPostMerge={setPipelinePostMerge}
              onRemovePr={(id, url, reopen) => removePipelinePr(id, lid, url, reopen)}
              onFindPrs={findPrs} found={prsFound}
              onMarkReady={(id, url) => markReady(id, lid, url)}
              sessionBusy={liveSessions.find(s => s.id === lid)?.status === 'thinking'}
              onAct={(id, prUrl) => actPipeline(id, lid, prUrl)}
              onDismiss={dismissPipeline}
              onSetAuto={setPipelineAuto}
            />
          )
        })()}
        {view.mode === 'settings' && <SettingsPage key={activeOrgId} guard={settingsGuard} busy={liveSessions.filter(s => s.status === 'thinking').length} onClose={() => setView({ mode: 'empty' })} />}
        {leaveTo && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setLeaveTo(null)}>
            <div role="dialog" aria-modal className="bg-gray-900 border border-gray-700 rounded-xl p-5 w-[380px] max-w-[92vw] shadow-2xl" onClick={e => e.stopPropagation()}>
              <h2 className="text-white font-semibold">Save your changes?</h2>
              <p className="text-sm text-gray-400 mt-1">You changed settings but didn&apos;t save them.</p>
              <div className="flex justify-end gap-2 mt-5">
                <button onClick={() => setLeaveTo(null)} className="px-3 py-1.5 text-sm text-gray-400 hover:text-white">Keep editing</button>
                <button onClick={() => { const t = leaveTo; setLeaveTo(null); setViewRaw(t) }} className="px-3 py-1.5 text-sm rounded-md border border-gray-700 text-gray-200 hover:bg-gray-800">Discard</button>
                <button autoFocus onClick={async () => { const t = leaveTo; if (await settingsGuard.current?.save()) { setLeaveTo(null); setViewRaw(t) } else setLeaveTo(null) }}
                  className="px-3 py-1.5 text-sm rounded-md bg-blue-600 hover:bg-blue-500 text-white">Save</button>
              </div>
            </div>
          </div>
        )}
        {view.mode === 'skills' && (
          <SkillsPage key={activeOrgId} selected={view.name} onSelect={name => setView({ mode: 'skills', name })} onChanged={() => setSkillsVersion(v => v + 1)} />
        )}

        {view.mode === 'notes' && (
          <NotesPage notes={notes} setNotes={setNotes} orgs={orgs} activeOrgId={activeOrgId} selected={view.id} onSelect={id => setView({ mode: 'notes', id })} />
        )}

        {view.mode === 'meetinglib' && (
          <MeetingsLibrary
            orgs={orgs}
            activeOrgId={activeOrgId}
            refreshKey={meetings.map(m => m.id + m.status).join()}
            onOpen={(id) => setView({ mode: 'meeting', meetingId: id })}
            onDeleted={refreshMeetings}
          />
        )}

        {view.mode === 'meeting' && viewedMeeting && (
          <MeetingView
            meeting={viewedMeeting}
            live={meetingLive[viewedMeeting.id]}
            orgName={viewedMeeting.orgId !== 'default' ? orgs.find(o => o.id === viewedMeeting.orgId)?.name ?? null : null}
            onStop={stopMeeting}
            onResume={resumeMeeting}
            onAsk={askMeeting}
            onAddContext={addMeetingContext}
            onBack={() => setView({ mode: 'meetinglib' })}
            sessionOptions={sessions.filter(h => !h.headless).sort((a, b) => (b.lastTimestamp ?? '').localeCompare(a.lastTimestamp ?? '')).map(h => {
              const live = liveSessions.find(s => s.claudeSessionId === h.sessionId)
              const name = (live && sessionNameOverrides[live.id]) || sessionNameOverrides[h.sessionId] || h.firstUserMessage || h.cwd?.split('/').at(-1) || 'Session'
              const short = name.length > 60 ? name.slice(0, 60) + '…' : name
              const date = h.lastTimestamp ? new Date(h.lastTimestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''
              return { id: h.sessionId, label: short, hint: date }
            })}
            meetingOptions={meetings.filter(m => m.status !== 'recording').map(m => ({ id: m.id, label: m.title, hint: new Date(m.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) }))}
          />
        )}

        {view.mode === 'empty' && (() => {
          const inOrg = (orgId?: string | null) => activeOrgId === 'all' || (orgId ?? 'default') === activeOrgId
          const nameOf = (id: string) => { const s = liveSessions.find(x => x.id === id); return (s && (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1))) || 'Session' }
          const orgUsage = usage ? (activeOrgId === 'all' ? Object.values(usage.orgs) : [usage.orgs[activeOrgId]].filter(Boolean)) : []
          const dayStart = new Date().setHours(0, 0, 0, 0)
          return (
            <HomePage
              orgName={activeOrgId === 'all' ? 'All orgs' : orgs.find(o => o.id === activeOrgId)?.name ?? 'Default'}
              live={liveSessions.filter(s => inOrg(s.orgId))}
              nameOf={nameOf}
              meetings={meetings.filter(m => inOrg(m.orgId))}
              notes={notes.filter(n => inOrg(n.orgId))}
              pipelines={pipelines.filter(p => inOrg(liveSessions.find(s => s.id === p.liveId)?.orgId))}
              watchers={watchers.filter(w => inOrg(w.orgId))}
              inbox={inbox}
              usageOrg={orgUsage.length ? {
                today: orgUsage.reduce((n, o) => n + (o.daily.find(d => d.dayStart === dayStart)?.costUSD ?? 0), 0),
                week: orgUsage.reduce((n, o) => n + o.last7d.costUSD, 0),
              } : null}
              onAttach={handleAttachLive}
              onOpen={v => setView(typeof v === 'object' ? { mode: 'meeting', meetingId: v.meetingId } : v === 'notes' ? { mode: 'notes', id: null } : { mode: v })}
              onNewSession={() => setShowDialog(true)}
              onRecord={() => setShowRecordDialog(true)}
            />
          )
        })()}

        {sessionError && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-red-900/90 border border-red-700 text-red-200 text-sm px-4 py-2 rounded shadow-lg flex items-center gap-3 z-10">
            <span>{sessionError}</span>
            <button onClick={() => setSessionError(null)} className="text-red-400 hover:text-white font-bold">×</button>
          </div>
        )}

        {notificationsOn && notificationPermission === 'default' && !hideNotifyBanner && (
          <div className="absolute bottom-4 right-4 bg-gray-900/95 border border-gray-700 text-sm px-4 py-2 rounded-lg shadow-lg flex items-center gap-3 z-10">
            <span className="text-gray-300">Get notified when a session needs input</span>
            <button
              onClick={requestNotificationPermission}
              className="bg-blue-600 hover:bg-blue-500 text-white rounded px-2 py-1 text-xs font-medium"
            >Enable notifications</button>
            <button onClick={() => setHideNotifyBanner(true)} className="text-gray-500 hover:text-white" aria-label="Dismiss">✕</button>
          </div>
        )}
      </div>
      {/* Status bar */}
      <div className="h-6 flex-shrink-0 flex items-center gap-4 px-3 bg-[#090c12] border-t border-gray-800/60 text-[11px] text-gray-500 tabular-nums">
        <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-blue-400" />{orgLive.filter(s => s.status === 'thinking').length} working</span>
        <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-green-400" />{orgLive.filter(s => s.status === 'waiting').length} waiting for you</span>
        <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-gray-600" />{orgLive.filter(s => s.status === 'idle').length} idle</span>
        {activeMeeting && <button onClick={() => setView({ mode: 'meeting', meetingId: activeMeeting.id })} className="flex items-center gap-1.5 text-red-400 hover:text-red-300"><span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />Recording</button>}
        {fiveHour >= 0 && (
          <button onClick={() => { setSideTab('usage'); setView({ mode: 'usagedash' }) }} title="Claude 5-hour usage limit" className="ml-auto flex items-center gap-2 hover:text-gray-300">
            5-hour limit
            <span className="w-16 h-1.5 rounded bg-white/10 overflow-hidden"><span className={`block h-full ${fiveHour >= 90 ? 'bg-red-500' : fiveHour >= 70 ? 'bg-amber-400' : 'bg-green-500'}`} style={{ width: `${Math.min(100, fiveHour)}%` }} /></span>
            {Math.round(fiveHour)}%
          </button>
        )}
      </div>
      </div>

      <CommandPalette items={paletteItems} />

      {editWatcher && (
        <WatcherDialog
          initial={editWatcher}
          sessions={liveSessions.filter(s => s.claudeSessionId && (s.orgId ?? 'default') === (editWatcher.orgId ?? 'default')).map(s => ({ id: s.id, label: (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1) || 'Session').slice(0, 70) }))}
          error={watcherError}
          onCreate={({ liveId, mode, intervalMin, knowledge, instructions }) => watcherCmd('watcher-update', { id: editWatcher.id, patch: { liveId, mode, intervalMin, knowledge, instructions } })}
          onClose={() => setEditWatcher(null)}
        />
      )}
      {showWatcherDialog && (
        <WatcherDialog
          sessions={liveSessions.filter(s => s.claudeSessionId && (activeOrgId === 'all' || (s.orgId ?? 'default') === activeOrgId)).map(s => ({ id: s.id, label: (sessionNameOverrides[s.id] || (s.claudeSessionId && sessionNameOverrides[s.claudeSessionId]) || findHistory(sessions, s.claudeSessionId)?.firstUserMessage || s.cwd.split('/').at(-1) || 'Session').slice(0, 70) }))}
          error={watcherError}
          onCreate={input => watcherCmd('watcher-create', { ...input, orgId: activeOrgId === 'all' ? 'default' : activeOrgId })}
          onClose={() => setShowWatcherDialog(false)}
        />
      )}


      {showRecordDialog && (
        <RecordMeetingDialog
          orgs={orgs}
          defaultOrgId={activeOrgId === 'all' ? 'default' : activeOrgId}
          onStart={handleStartMeeting}
          onCancel={() => setShowRecordDialog(false)}
          onMicTest={micTest}
          startError={meetingStartError}
          onOpenSettings={() => { setShowRecordDialog(false); setView({ mode: 'settings' }) }}
        />
      )}

      {showDialog && (
        <NewSessionDialog
          knownCwds={Array.from(new Set([
            ...sessions.map(s => s.cwd).filter(Boolean) as string[],
            ...customPaths,
          ]))}
          orgs={orgs}
          defaultOrgId={activeOrgId === 'all' ? 'default' : activeOrgId}
          onAddOrg={addOrg}
          onConfirm={handleNewSession}
          onResumeById={handleResumeById}
          onCancel={() => setShowDialog(false)}
        />
      )}
    </div>
  )
}
