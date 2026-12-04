import { DATA_DIR } from './dataDir'
import { writeFileSync, readFileSync, mkdirSync } from 'fs'
import { join } from 'path'

// App-wide user settings, persisted server-side so every hostname/browser
// agrees. Read from disk on every call: the custom server (ts-node) and Next's
// API routes load separate module copies, so an in-memory cache would go stale.

export interface Settings {
  autoCompact: { enabled: boolean; windowTokens: number }
  notifications: { enabled: boolean }
  // Off by default: agents ask before running commands or editing files.
  sessions: { skipPermissions: boolean }
  // Keep the Mac from idle-sleeping so sessions/automations keep running (screen may still lock)
  power: { keepAwake: boolean }
  // Opt-in "Get updates" email signup: asked once on first launch
  updates: { asked: boolean; email?: string }
  // Anonymous daily check-in (random install ID, version, OS). On unless turned off.
  usage: { share: boolean }
}

// Claude Code's CLAUDE_CODE_AUTO_COMPACT_WINDOW accepts 100k–1M.
export const AUTO_COMPACT_MIN = 100_000
export const AUTO_COMPACT_MAX = 1_000_000
export const DEFAULT_SETTINGS: Settings = { autoCompact: { enabled: true, windowTokens: 300_000 }, notifications: { enabled: true }, sessions: { skipPermissions: false }, power: { keepAwake: false }, updates: { asked: false }, usage: { share: true } }

const FILE = join(DATA_DIR, 'settings.json')

const updatesOf = (u?: Partial<Settings['updates']>): Settings['updates'] =>
  typeof u?.email === 'string' && u.email ? { asked: u.asked === true, email: u.email.slice(0, 254) } : { asked: u?.asked === true }

const clamp = (n: number) => Math.min(AUTO_COMPACT_MAX, Math.max(AUTO_COMPACT_MIN, Math.round(n)))

export function getSettings(file = FILE): Settings {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<Settings>
    const ac = { ...DEFAULT_SETTINGS.autoCompact, ...raw.autoCompact }
    const nt = { ...DEFAULT_SETTINGS.notifications, ...raw.notifications }
    return {
      autoCompact: { enabled: !!ac.enabled, windowTokens: clamp(Number(ac.windowTokens) || DEFAULT_SETTINGS.autoCompact.windowTokens) },
      notifications: { enabled: !!nt.enabled },
      sessions: { skipPermissions: raw.sessions?.skipPermissions === true },
      power: { keepAwake: raw.power?.keepAwake === true },
      updates: updatesOf(raw.updates),
      usage: { share: raw.usage?.share !== false },
    }
  } catch {
    return structuredClone(DEFAULT_SETTINGS)
  }
}

export function updateSettings(patch: Partial<Settings>, file = FILE): Settings {
  const cur = getSettings(file)
  const next: Settings = {
    autoCompact: { ...cur.autoCompact, ...patch.autoCompact },
    notifications: { enabled: !!{ ...cur.notifications, ...patch.notifications }.enabled },
    sessions: { skipPermissions: ({ ...cur.sessions, ...patch.sessions }).skipPermissions === true },
    power: { keepAwake: ({ ...cur.power, ...patch.power }).keepAwake === true },
    updates: updatesOf({ ...cur.updates, ...patch.updates }),
    usage: { share: ({ ...cur.usage, ...patch.usage }).share !== false },
  }
  next.autoCompact.windowTokens = clamp(Number(next.autoCompact.windowTokens) || cur.autoCompact.windowTokens)
  next.autoCompact.enabled = !!next.autoCompact.enabled
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(next, null, 2))
  return next
}

// Env for a Claude spawn. Disabled → nothing set, the CLI keeps its own default.
export function autoCompactEnv(): Record<string, string> {
  const { autoCompact } = getSettings()
  return autoCompact.enabled ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompact.windowTokens) } : {}
}
