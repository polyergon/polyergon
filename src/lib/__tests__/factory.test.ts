import { mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { addSource, intake, readFactory, titleOf } from '../factory'
import { listTasks } from '../taskStore'

test('slack requests become queued tasks once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-'))
  const file = join(dir, 'factory.json'), tasks = join(dir, 'tasks.json')
  const src = addSource({ channel: { id: 'C1', name: 'eng' }, cwd: '/r/app', epic: 'Q1', orgId: 'default' }, file)
  const req = { permalink: 'https://x.slack.com/archives/C1/p1', author: 'dana', text: 'Can we add CSV export to reports?\nthanks' }
  expect(intake(src, [req], file, tasks)).toHaveLength(1)
  expect(intake(readFactory(file).sources[0], [req], file, tasks)).toHaveLength(0)
  expect(listTasks(tasks)).toEqual([expect.objectContaining({ title: 'Can we add CSV export to reports?', queued: true, ship: true, worktree: true, epic: 'Q1', source: { kind: 'slack', link: req.permalink, who: 'dana' } })])
})

test('titleOf keeps the first line and Slack link text', () => {
  expect(titleOf('\n<https://a.b|Fix login>  please\nmore')).toBe('Fix login  please')
})
