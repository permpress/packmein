import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const script = join(import.meta.dirname, '..', 'install-browsers.sh')
// The script needs GNU timeout, which CI's Linux runners have and macOS lacks.
const hasTimeout = spawnSync('timeout', ['--version']).status === 0
const options = { skip: !hasTimeout && 'GNU timeout is not installed' }

function runScript(command, extraEnv = {}) {
  return spawnSync(script, command, {
    encoding: 'utf8',
    timeout: 60_000,
    // GITHUB_ACTIONS stays out of the environment on purpose: the script would run sudo.
    env: { PATH: process.env.PATH, INSTALL_PAUSE_SECONDS: '0', ...extraEnv },
  })
}

function writeExecutable(body) {
  const dir = mkdtempSync(join(tmpdir(), 'install-browsers-'))
  const file = join(dir, 'command.sh')
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
  return { dir, file }
}

// Runs a command that fails until it has been called `failures + 1` times.
function runFailingFirst(failures) {
  const { dir, file } = writeExecutable(
    `n=$(( $(cat "$1") + 1 )); echo $n > "$1"; [ "$n" -gt ${failures} ]`,
  )
  const counter = join(dir, 'count')
  writeFileSync(counter, '0')
  const result = runScript([file, counter])
  return { status: result.status, calls: Number(readFileSync(counter, 'utf8')) }
}

test('a first try that works runs the installer once', options, () => {
  assert.deepEqual(runFailingFirst(0), { status: 0, calls: 1 })
})

test('two failures and a third try that works pass', options, () => {
  assert.deepEqual(runFailingFirst(2), { status: 0, calls: 3 })
})

test('three failures fail the step after exactly three tries', options, () => {
  assert.deepEqual(runFailingFirst(3), { status: 1, calls: 3 })
})

test('a try that hangs is stopped at its limit and counts as a failure', options, () => {
  const { file } = writeExecutable('sleep 30')
  const started = Date.now()
  const result = runScript([file], { INSTALL_ATTEMPT_SECONDS: '1' })
  assert.equal(result.status, 1)
  assert.ok(Date.now() - started < 20000, 'three 1-second tries should end well before 20 s')
})
