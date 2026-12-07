import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The shell script of the gate job's verdict step.
function gateScript() {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  // The step is the last in the file.
  const [, script] = workflow.match(/- id: verdict\n[\s\S]*?run: \|\n([\s\S]*)$/)
  return script
}

// Runs the gate with the results of the jobs it needs, as the workflow's env lines join them.
function gatePasses({ codeChanged, alwaysRun = 'success success success', codeJobs }) {
  const result = spawnSync('bash', ['-eo', 'pipefail', '-c', gateScript()], {
    env: {
      ...process.env,
      CODE_CHANGED: codeChanged,
      ALWAYS_RUN: alwaysRun,
      CODE_JOBS: codeJobs,
    },
    encoding: 'utf8',
  })
  return result.status === 0
}

test('a pull request with code changes passes when every job succeeded', () => {
  assert.ok(gatePasses({ codeChanged: 'true', codeJobs: 'success success success' }))
})

test('a docs-only pull request passes when the code jobs were skipped', () => {
  assert.ok(gatePasses({ codeChanged: 'false', codeJobs: 'skipped skipped skipped' }))
})

test('a failed or cancelled code job fails the gate, whichever job it is', () => {
  for (const bad of ['failure', 'cancelled']) {
    for (const position of [0, 1, 2]) {
      const codeJobs = ['success', 'success', 'success'].with(position, bad).join(' ')
      assert.equal(gatePasses({ codeChanged: 'true', codeJobs }), false, codeJobs)
    }
  }
})

test('a skipped code job fails the gate when the change touched code', () => {
  assert.equal(gatePasses({ codeChanged: 'true', codeJobs: 'success skipped success' }), false)
  assert.equal(gatePasses({ codeChanged: 'true', codeJobs: 'skipped skipped skipped' }), false)
})

test('a code job that ran on a docs-only change is not expected, and fails the gate', () => {
  assert.equal(gatePasses({ codeChanged: 'false', codeJobs: 'success skipped skipped' }), false)
})

test('a failed, cancelled or skipped docs, actions-lock or changes job fails the gate', () => {
  for (const bad of ['failure', 'cancelled', 'skipped']) {
    for (const position of [0, 1, 2]) {
      const alwaysRun = ['success', 'success', 'success'].with(position, bad).join(' ')
      assert.equal(
        gatePasses({ codeChanged: 'true', alwaysRun, codeJobs: 'success success success' }),
        false,
        alwaysRun,
      )
    }
  }
})

test('a failed change classifier fails the gate even with no code output', () => {
  assert.equal(
    gatePasses({
      codeChanged: '',
      alwaysRun: 'failure success success',
      codeJobs: 'skipped skipped skipped',
    }),
    false,
  )
})

test('the workflow gate needs every job it should', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const [, jobs] = workflow.match(/needs: \[(changes, docs, actions-lock[^\]]*)\]/)
  const gated = jobs.split(', ').sort()
  const jobsSection = workflow.slice(workflow.indexOf('\njobs:\n'))
  const defined = [...jobsSection.matchAll(/^ {2}([a-z-]+):$/gm)]
    .map((match) => match[1])
    .filter((name) => name !== 'gate')
    .sort()
  assert.deepEqual(gated, defined)
})
