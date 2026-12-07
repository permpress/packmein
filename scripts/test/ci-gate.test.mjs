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

const CODE_JOBS = ['static', 'node', 'bun']
const JOBS = ['changes', 'docs', 'actions-lock', ...CODE_JOBS]
const SKIPPED = Object.fromEntries(CODE_JOBS.map((job) => [job, 'skipped']))

// Runs the gate with the results of the jobs it needs, as `toJSON(needs)` gives them. A job
// named in `results` replaces the one in the all-success default; `null` leaves it out.
function gatePasses({ codeChanged, results, extraJobs = {} }) {
  const needs = {}
  for (const [job, result] of Object.entries(extraJobs)) needs[job] = { result }
  for (const job of JOBS) {
    const result = job in results ? results[job] : 'success'
    if (result !== null) needs[job] = { result, outputs: {} }
  }
  const run = spawnSync('bash', ['-eo', 'pipefail', '-c', gateScript()], {
    env: { ...process.env, CODE_CHANGED: codeChanged, NEEDS: JSON.stringify(needs) },
    encoding: 'utf8',
  })
  return run.status === 0
}

test('a pull request with code changes passes when every job succeeded', () => {
  assert.ok(gatePasses({ codeChanged: 'true', results: {} }))
})

test('a docs-only pull request passes when the code jobs were skipped', () => {
  assert.ok(gatePasses({ codeChanged: 'false', results: SKIPPED }))
})

test('a failed or cancelled job fails the gate, whichever job it is', () => {
  for (const job of JOBS) {
    for (const bad of ['failure', 'cancelled']) {
      assert.equal(gatePasses({ codeChanged: 'true', results: { [job]: bad } }), false, job)
    }
  }
})

test('a skipped code job fails the gate when the change touched code', () => {
  for (const job of CODE_JOBS) {
    assert.equal(gatePasses({ codeChanged: 'true', results: { [job]: 'skipped' } }), false, job)
  }
})

test('a code job that ran on a docs-only change is not expected, and fails the gate', () => {
  assert.equal(
    gatePasses({ codeChanged: 'false', results: { ...SKIPPED, node: 'success' } }),
    false,
  )
})

test('a skipped changes, docs or actions-lock job fails the gate', () => {
  for (const job of ['changes', 'docs', 'actions-lock']) {
    assert.equal(gatePasses({ codeChanged: 'true', results: { [job]: 'skipped' } }), false, job)
  }
})

test('a changes output that is neither true nor false fails the gate', () => {
  assert.equal(gatePasses({ codeChanged: '', results: SKIPPED }), false)
  assert.equal(gatePasses({ codeChanged: 'maybe', results: SKIPPED }), false)
})

test('a failed change classifier fails the gate even with no code output', () => {
  assert.equal(gatePasses({ codeChanged: '', results: { ...SKIPPED, changes: 'failure' } }), false)
})

test('a needed job with no result, or an empty one, fails the gate', () => {
  for (const job of JOBS) {
    assert.equal(gatePasses({ codeChanged: 'true', results: { [job]: null } }), false, job)
    assert.equal(gatePasses({ codeChanged: 'true', results: { [job]: '' } }), false, job)
  }
})

test('the gate checks a job that is added to needs and not to its own list', () => {
  assert.equal(
    gatePasses({ codeChanged: 'true', results: {}, extraJobs: { extra: 'failure' } }),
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
  assert.deepEqual(gated, [...JOBS].sort())
})
