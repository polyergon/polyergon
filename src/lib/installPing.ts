import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { execFile } from 'child_process'
import { DATA_DIR } from './dataDir'
import { getSettings } from './settingsStore'
import { currentVersion, installMethod } from './updater'

const ID_FILE = join(DATA_DIR, 'install-id')

// Random, not derived from anything on the machine; delete the file to get a new one.
export function installId(file = ID_FILE): string {
  try { const id = readFileSync(file, 'utf-8').trim(); if (/^[0-9a-f]{32}$/.test(id)) return id } catch { /* first run */ }
  const id = randomBytes(16).toString('hex')
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(file, id) } catch { /* read-only: new id each run */ }
  return id
}

export function pingAllowed(env: Record<string, string | undefined> = process.env, method = installMethod()): boolean {
  if (env.DO_NOT_TRACK === '1' || env.POLYERGON_NO_USAGE === '1') return false
  if (method === 'source') return false // git checkouts: contributors and our own dev/prod copies
  return getSettings().usage.share
}

// Anonymous daily check-in: counts active installs. Fire and forget.
export function pingUsage() {
  if (!pingAllowed()) return
  execFile('sw_vers', ['-productVersion'], (_e, out) => {
    const body = { id: installId(), version: currentVersion(), os: out?.trim() ? `macOS ${out.trim()}` : process.platform, method: installMethod() }
    fetch('https://polyergon.ai/api/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }).catch(() => {})
  })
}

export function startUsagePing() {
  setTimeout(pingUsage, 60_000)
  setInterval(pingUsage, 24 * 60 * 60_000).unref()
}
