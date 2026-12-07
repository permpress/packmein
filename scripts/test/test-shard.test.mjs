import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  filesOfShard,
  listTestFiles,
  SLOW_TESTS,
  STATIC_TESTS,
  shardProblems,
  splitIntoShards,
  TEST_GLOB,
} from '../test-shard.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../test-shard.mjs', import.meta.url))

function makefileShardCount() {
  const makefile = readFileSync(new URL('../../Makefile', import.meta.url), 'utf8')
  return Number(makefile.match(/^NODE_SHARDS := (\d+)$/m)[1])
}

const [staticFile] = STATIC_TESTS
const slowFiles = [...SLOW_TESTS.keys()]
const [slowFile] = slowFiles
const ordinaryFiles = Array.from({ length: 12 }, (_, index) => `packages/p/test/f${index}.test.ts`)
const everyFile = [staticFile, ...slowFiles, ...ordinaryFiles]
const shardedFiles = everyFile.filter((file) => file !== staticFile)

test('the shards together hold every test file once, apart from the static tests', () => {
  for (const count of [1, 2, 3, 5]) {
    const placed = splitIntoShards(shardedFiles, count).flat()
    assert.deepEqual(placed.sort(), [...shardedFiles].sort())
  }
})

test('no file is in two shards', () => {
  const placed = splitIntoShards(shardedFiles, 3).flat()
  assert.equal(new Set(placed).size, placed.length)
})

test('the same files give the same shards on every run, in any input order', () => {
  const first = splitIntoShards(shardedFiles, 3)
  assert.deepEqual(splitIntoShards(shardedFiles, 3), first)
  assert.deepEqual(splitIntoShards([...shardedFiles].reverse(), 3), first)
})

test('a shard with no file is an error, never an empty list', () => {
  assert.throws(
    () => filesOfShard(['packages/p/test/a.test.ts'], 2, 3),
    /shard 2 of 3 has no test file/,
  )
})

test('a shard number or count that is not a whole number in range is an error', () => {
  const files = ['packages/p/test/a.test.ts']
  assert.throws(() => filesOfShard(files, 0, 3), /shard number/)
  assert.throws(() => filesOfShard(files, 4, 3), /shard number/)
  assert.throws(() => filesOfShard(files, Number.NaN, 3), /shard number/)
  assert.throws(() => filesOfShard(files, 1, 0), /shard count/)
  assert.throws(() => filesOfShard(files, 1, Number.NaN), /shard count/)
})

test('the check reports an empty shard', () => {
  const problems = shardProblems(everyFile.slice(0, 3), 3)
  assert.ok(
    problems.some((problem) => problem.includes('is empty')),
    problems.join('\n'),
  )
})

test('the check rejects a shard count that is not a number', () => {
  assert.throws(() => shardProblems(everyFile, Number.NaN), /shard count/)
})

test('the check reports a slow or static file that no longer exists', () => {
  const problems = shardProblems(ordinaryFiles, 3)
  assert.ok(problems.some((problem) => problem.includes(staticFile)))
  assert.ok(problems.some((problem) => problem.includes(slowFile)))
})

test('a new test file lands in exactly one shard with no edit', () => {
  const withNew = [...shardedFiles, 'packages/p/test/brand-new.test.ts']
  const holders = splitIntoShards(withNew, 3).filter((files) =>
    files.includes('packages/p/test/brand-new.test.ts'),
  )
  assert.equal(holders.length, 1)
  assert.deepEqual(shardProblems([...everyFile, 'packages/p/test/brand-new.test.ts'], 3), [])
})

test('this repository: the three slowest files are in three different shards', () => {
  const slowest = [...SLOW_TESTS]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([file]) => file)
  const shards = splitIntoShards(listTestFiles(root), 3)
  const holders = slowest.map((file) => shards.findIndex((files) => files.includes(file)))
  assert.equal(new Set(holders).size, 3, slowest.join(', '))
})

test("this repository: the check passes for the Makefile's NODE_SHARDS", () => {
  assert.deepEqual(shardProblems(listTestFiles(root), makefileShardCount()), [])
})

test('the Makefile shard count equals the shard list of the node job in ci.yml', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const [, list] = workflow.match(/^\s+shard: \[([\d, ]+)\]/m)
  const numbers = list.split(',').map(Number)
  assert.deepEqual(
    numbers,
    Array.from({ length: makefileShardCount() }, (_, index) => index + 1),
  )
})

test('the script prints one shard and exits 1 for an impossible one', () => {
  const printed = execFileSync('node', [SCRIPT, '1/3'], { cwd: root, encoding: 'utf8' })
  assert.match(printed, /^packages\/.+\.test\.ts$/m)
  const failed = spawnSync('node', [SCRIPT, '9999/9999'], { cwd: root, encoding: 'utf8' })
  assert.equal(failed.status, 1)
  assert.equal(failed.stdout, '')
  const noArgument = spawnSync('node', [SCRIPT], { cwd: root, encoding: 'utf8' })
  assert.equal(noArgument.status, 1)
})

test("the Makefile uses the script's glob and static list", () => {
  const makefile = readFileSync(new URL('../../Makefile', import.meta.url), 'utf8')
  assert.ok(makefile.includes(`node --test "${TEST_GLOB}"`), 'make test uses another glob')
  assert.ok(makefile.includes('node scripts/test-shard.mjs --static'), 'make test-static')
})

test('--static prints the static tests', () => {
  const printed = execFileSync('node', [SCRIPT, '--static'], { cwd: root, encoding: 'utf8' })
  assert.deepEqual(printed.trim().split('\n'), STATIC_TESTS)
})

test('a shard argument that is not <number>/<count> fails', () => {
  for (const argument of ['1/3/5', '1', 'a/3', '']) {
    const run = spawnSync('node', [SCRIPT, argument], { cwd: root, encoding: 'utf8' })
    assert.equal(run.status, 1, argument)
    assert.equal(run.stdout, '', argument)
  }
})
