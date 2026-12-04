import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'ping-'))
process.env.POLYERGON_DATA_DIR = dir
import { installId, pingAllowed } from '../installPing'
import { updateSettings } from '../settingsStore'

describe('installPing', () => {
  test('install ID is random hex and stable', () => {
    const f = join(dir, 'id')
    const a = installId(f)
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(installId(f)).toBe(a)
    expect(readFileSync(f, 'utf-8')).toBe(a)
  })
  test('never pings from a git checkout or with DO_NOT_TRACK', () => {
    expect(pingAllowed({}, 'source')).toBe(false)
    expect(pingAllowed({ DO_NOT_TRACK: '1' }, 'installer')).toBe(false)
    expect(pingAllowed({ POLYERGON_NO_USAGE: '1' }, 'npx')).toBe(false)
  })
  test('on by default, off when the setting is off', () => {
    expect(pingAllowed({}, 'installer')).toBe(true)
    updateSettings({ usage: { share: false } })
    expect(pingAllowed({}, 'installer')).toBe(false)
  })
})
