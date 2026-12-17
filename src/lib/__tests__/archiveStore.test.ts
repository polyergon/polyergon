import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ArchiveStore } from '../archiveStore'
import type { LiveSession } from '../liveSessionStore'

const file = () => join(mkdtempSync(join(tmpdir(), 'archive-')), 'archived-sessions.json')
const session = (id: string, claudeSessionId: string | null = `c-${id}`): LiveSession => ({
  id, cwd: '/repo', gitRoot: '/repo', claudeSessionId, status: 'waiting', createdAt: 1, prUrl: null, orgId: 'default', model: 'opus',
})

describe('ArchiveStore', () => {
  it('keeps archived sessions newest first and persists them', () => {
    const f = file()
    const store = new ArchiveStore(f)
    store.add(session('a'), 10)
    store.add(session('b'), 20)
    expect(store.list().map(s => s.id)).toEqual(['b', 'a'])
    expect(new ArchiveStore(f).list()).toEqual(store.list())
    expect(JSON.parse(readFileSync(f, 'utf-8'))[0]).toMatchObject({ id: 'b', claudeSessionId: 'c-b', archivedAt: 20, model: 'opus' })
  })

  it('skips a session with nothing to resume', () => {
    const store = new ArchiveStore(file())
    expect(store.add(session('a', null))).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('archiving the same session again moves it to the top instead of duplicating it', () => {
    const store = new ArchiveStore(file())
    store.add(session('a'), 10)
    store.add(session('b'), 20)
    store.add(session('a'), 30)
    expect(store.list().map(s => [s.id, s.archivedAt])).toEqual([['a', 30], ['b', 20]])
  })

  it('take() returns the entry and removes it', () => {
    const store = new ArchiveStore(file())
    store.add(session('a'))
    expect(store.take('a')).toMatchObject({ id: 'a', cwd: '/repo' })
    expect(store.take('a')).toBeUndefined()
    expect(store.list()).toEqual([])
  })

  it('forgets by id or by Claude session id', () => {
    const store = new ArchiveStore(file())
    store.add(session('a'))
    store.add(session('b'))
    expect(store.forget('a')).toBe(true)
    expect(store.forgetClaudeSession('c-b')).toBe(true)
    expect(store.forget('nope')).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('starts empty when the file is missing or broken', () => {
    expect(new ArchiveStore(join(tmpdir(), 'does-not-exist', 'x.json')).list()).toEqual([])
  })
})
