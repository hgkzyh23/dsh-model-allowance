import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodexQuotaError, findCodexBinary, queryCodexRateLimits } from '../lib/codex-quota.js'

const fakeServer = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url))

test('the Codex app-server transport initializes, checks the account, and reads rate limits', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-codex-quota-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const result = await queryCodexRateLimits({
    binary: process.execPath,
    home,
    args: [fakeServer],
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(result.rateLimits.primary.usedPercent, 25)
  assert.equal(result.rateLimits.secondary.windowDurationMins, 10080)
})

test('an explicitly configured Codex path fails clearly when it is unusable', async () => {
  const missing = join(tmpdir(), 'dsh-codex-quota-does-not-exist.exe')
  await assert.rejects(
    findCodexBinary(missing),
    (error) => error instanceof CodexQuotaError && error.code === 'unconfigured',
  )
  await assert.rejects(
    findCodexBinary(tmpdir()),
    (error) => error instanceof CodexQuotaError && error.code === 'unconfigured',
  )
})
