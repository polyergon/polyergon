import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'slack-cache-'))
process.env.POLYERGON_DATA_DIR = dir
const runClaude = jest.fn()
jest.mock('../meetingAssistant', () => ({ runClaude: (...a: unknown[]) => runClaude(...a) }))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { listSlackChannels } = require('../slackBridge')

test('a day-old channel list comes back at once and refreshes in the background', async () => {
  const old = { channels: [{ id: 'C1', name: 'old' }], fetchedAt: Date.now() - 3 * 24 * 3600_000 }
  writeFileSync(join(dir, 'slack-channels.json'), JSON.stringify(old))
  let finish!: (v: { result: string }) => void
  runClaude.mockReturnValue(new Promise(r => { finish = r }))

  expect(await listSlackChannels()).toEqual(old) // no wait on Slack
  await listSlackChannels() // a second open doesn't start a second fetch
  expect(runClaude).toHaveBeenCalledTimes(1)

  finish({ result: '[{"id":"C2","name":"new"}]' })
  await new Promise(r => setTimeout(r, 0))
  expect((await listSlackChannels()).channels).toEqual([{ id: 'C2', name: 'new' }])
})
