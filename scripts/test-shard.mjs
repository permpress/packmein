#!/usr/bin/env node
// Splits the Node package tests into shards, so that CI runs each shard on its own machine.
//   node scripts/test-shard.mjs 2/3        prints the test files of shard 2 of 3, one per line
//   node scripts/test-shard.mjs --check 3  fails unless 3 shards plus the static tests cover
//                                          every test file exactly once and none is empty
//   node scripts/test-shard.mjs --static   prints the files that `make test-static` runs itself
// The Makefile passes the printed list to `node --test`. That command with no file runs every
// test, so a shard with no file must fail here, never print nothing.
import { globSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The same pattern as `make test`.
export const TEST_GLOB = 'packages/*/test/**/*.test.ts'

// Run by `make test-static` in the static job, after the build, so shards must not run them too.
export const STATIC_TESTS = ['packages/browser/test/bundle.test.ts']

// Seconds of each file that took 30 or more, one after another on a CI runner (ubuntu-24.04, measured on
// 2026-12-07; see the Implementation Record of docs/todos/done/R3-shard-the-code-job.md). 30 is
// the cutoff for an entry. They place the slow files first, so that no shard collects
// several of them while another has few. Other files count as DEFAULT_SECONDS. The hostile files are estimates after the split. A stale entry makes
// --check fail, but a wrong number only unbalances the shards.
export const SLOW_TESTS = new Map([
  ['packages/harness/test/boxes.test.ts', 167],
  ['packages/harness/test/deletions.test.ts', 164],
  ['packages/harness/test/hostile-topics-1.test.ts', 150],
  ['packages/harness/test/hostile-topics-2.test.ts', 150],
  ['packages/harness/test/hostile-topics-3.test.ts', 150],
  ['packages/harness/test/cdp-capture-text.test.ts', 134],
  ['packages/harness/test/hostile-fuzz.test.ts', 122],
  ['packages/harness/test/style-browser.test.ts', 60], // an estimate: 88 s locally with nine tests
  ['packages/harness/test/open-live.test.ts', 120],
  ['packages/harness/test/snapshot-shadow.test.ts', 116],
  ['packages/harness/test/snapshot-style.test.ts', 100], // 34 tests, about 100 s locally under load
  ['packages/harness/test/resources.test.ts', 105],
  ['packages/harness/test/reference.test.ts', 100],
  ['packages/harness/test/pixels.test.ts', 99],
  ['packages/harness/test/offline-content.test.ts', 87],
  ['packages/harness/test/offline-engines.test.ts', 85],
  ['packages/harness/test/snapshot-hostile.test.ts', 79],
  ['packages/harness/test/compare.test.ts', 76],
  ['packages/harness/test/offline.test.ts', 72],
  ['packages/harness/test/state.test.ts', 68],
  ['packages/harness/test/offline-planted.test.ts', 66],
  ['packages/harness/test/offline-lifecycle.test.ts', 62],
  ['packages/harness/test/hostile.test.ts', 45],
  ['packages/harness/test/snapshot-font.test.ts', 45], // an estimate: 35 s locally for three modes, plus the font-shadow file in three engines
  ['packages/harness/test/cdp-navigate.test.ts', 38],
  ['packages/harness/test/repair-browser.test.ts', 35],
  ['packages/harness/test/cdp-bytes.test.ts', 30],
  ['packages/harness/test/cdp-scroll.test.ts', 31],
  ['packages/harness/test/cdp-capture-shadow.test.ts', 9],
])
// The mean of the 68 files below the cutoff: 203 seconds in all, about 3 each.
const DEFAULT_SECONDS = 3

export function listTestFiles(root) {
  return globSync(TEST_GLOB, { cwd: root }).sort()
}

const secondsOf = (file) => SLOW_TESTS.get(file) ?? DEFAULT_SECONDS

// Puts each file, slowest first, into the shard with the least time so far. Equal times go to the
// lowest shard number, so the same file list always gives the same shards.
export function splitIntoShards(files, shardCount) {
  const shards = Array.from({ length: shardCount }, () => ({ files: [], seconds: 0 }))
  const slowestFirst = [...files].sort((a, b) => secondsOf(b) - secondsOf(a) || a.localeCompare(b))
  for (const file of slowestFirst) {
    const lightest = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    lightest.files.push(file)
    lightest.seconds += secondsOf(file)
  }
  return shards.map((shard) => shard.files.sort())
}

const withoutStaticTests = (files) => files.filter((file) => !STATIC_TESTS.includes(file))

function requireShardCount(shardCount) {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(`the shard count must be a whole number of at least 1, got ${shardCount}`)
  }
}

function requireShardNumber(shardNumber, shardCount) {
  if (!Number.isInteger(shardNumber) || shardNumber < 1 || shardNumber > shardCount) {
    throw new Error(
      `the shard number must be a whole number from 1 to ${shardCount}, got ${shardNumber}`,
    )
  }
}

// The files of shard `shardNumber` (counting from 1) of `shardCount`. Throws for an empty shard.
export function filesOfShard(files, shardNumber, shardCount) {
  requireShardCount(shardCount)
  requireShardNumber(shardNumber, shardCount)
  const shardFiles = splitIntoShards(files, shardCount)[shardNumber - 1]
  if (shardFiles.length === 0) {
    throw new Error(`shard ${shardNumber} of ${shardCount} has no test file: use fewer shards`)
  }
  return shardFiles
}

// What is wrong with splitting `allFiles` into `shardCount` shards, as a list of messages.
export function shardProblems(allFiles, shardCount) {
  requireShardCount(shardCount)
  const problems = []
  const files = withoutStaticTests(allFiles)
  for (const file of [...STATIC_TESTS, ...SLOW_TESTS.keys()]) {
    if (!allFiles.includes(file))
      problems.push(`${file} is named in test-shard.mjs but does not exist`)
  }
  const shards = splitIntoShards(files, shardCount)
  shards.forEach((shardFiles, index) => {
    if (shardFiles.length === 0) problems.push(`shard ${index + 1} of ${shardCount} is empty`)
  })
  const placed = shards.flat()
  for (const file of files) {
    const count = placed.filter((placedFile) => placedFile === file).length
    if (count !== 1) problems.push(`${file} is in ${count} shards, not 1`)
  }
  return problems
}

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const USAGE = '<number>/<count>, --static or --check <count>'

function main(args) {
  const [command] = args
  if (command === '--check') return checkCommand(Number(args[1]))
  if (command === '--static') return console.log(STATIC_TESTS.join('\n'))
  const [, shardNumber, shardCount] = (command ?? '').match(/^(\d+)\/(\d+)$/) ?? []
  if (shardNumber === undefined) throw new Error(`unknown argument "${command}": expected ${USAGE}`)
  const files = withoutStaticTests(listTestFiles(ROOT))
  console.log(filesOfShard(files, Number(shardNumber), Number(shardCount)).join('\n'))
}

function checkCommand(shardCount) {
  const allFiles = listTestFiles(ROOT)
  const problems = shardProblems(allFiles, shardCount)
  for (const problem of problems) console.error(`test-shard: ${problem}`)
  if (problems.length > 0) process.exit(1)
  console.log(`test-shard: ${withoutStaticTests(allFiles).length} files in ${shardCount} shards`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`test-shard: ${error.message}`)
    process.exit(1)
  }
}
