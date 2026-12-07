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

// Seconds of each file that took 30 or more alone on a CI runner (ubuntu-24.04, 2026-12-07; R3's
// Implementation Record has the run). They place the slow files first, so that no shard collects
// several of them while another has few. Other files count as DEFAULT_SECONDS. A stale entry makes
// --check fail, but a wrong number only unbalances the shards.
export const SLOW_TESTS = new Map([
  ['packages/harness/test/boxes.test.ts', 167],
  ['packages/harness/test/deletions.test.ts', 164],
  ['packages/harness/test/hostile-topics-1.test.ts', 150],
  ['packages/harness/test/hostile-topics-2.test.ts', 150],
  ['packages/harness/test/hostile-topics-3.test.ts', 150],
  ['packages/harness/test/cdp-capture-text.test.ts', 134],
  ['packages/harness/test/hostile-fuzz.test.ts', 122],
  ['packages/harness/test/open-live.test.ts', 120],
  ['packages/harness/test/snapshot-shadow.test.ts', 116],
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
  ['packages/harness/test/cdp-navigate.test.ts', 38],
  ['packages/harness/test/repair-browser.test.ts', 35],
  ['packages/harness/test/cdp-bytes.test.ts', 30],
])
// The mean of the other 71 files in the measurement: 306 seconds for 71 files.
const DEFAULT_SECONDS = 4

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

const shardedFiles = (root) => listTestFiles(root).filter((file) => !STATIC_TESTS.includes(file))

function requireShardCount(shardCount) {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(`the shard count must be a whole number of at least 1, got ${shardCount}`)
  }
}

// The files of shard `number` (counting from 1) of `shardCount`. Throws for an empty shard.
export function filesOfShard(files, number, shardCount) {
  requireShardCount(shardCount)
  if (!Number.isInteger(number) || number < 1 || number > shardCount) {
    throw new Error(
      `the shard number must be a whole number from 1 to ${shardCount}, got ${number}`,
    )
  }
  const shardFiles = splitIntoShards(files, shardCount)[number - 1]
  if (shardFiles.length === 0) {
    throw new Error(`shard ${number} of ${shardCount} has no test file: use fewer shards`)
  }
  return shardFiles
}

// What is wrong with splitting `allFiles` into `shardCount` shards, as a list of messages.
export function shardProblems(allFiles, shardCount) {
  requireShardCount(shardCount)
  const problems = []
  const files = allFiles.filter((file) => !STATIC_TESTS.includes(file))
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
  for (const file of placed) {
    if (!files.includes(file)) problems.push(`${file} is in a shard but is not a test file`)
  }
  return problems
}

function main(args) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  if (args[0] === '--check') {
    const problems = shardProblems(listTestFiles(root), Number(args[1]))
    for (const problem of problems) console.error(`test-shard: ${problem}`)
    if (problems.length > 0) process.exit(1)
    console.log(`test-shard: ${shardedFiles(root).length} files in ${args[1]} shards`)
    return
  }
  if (args[0] === '--static') {
    console.log(STATIC_TESTS.join('\n'))
    return
  }
  const [, number, shardCount] = (args[0] ?? '').match(/^(\d+)\/(\d+)$/) ?? []
  if (number === undefined)
    throw new Error(`expected <number>/<count>, --static or --check <count>`)
  console.log(filesOfShard(shardedFiles(root), Number(number), Number(shardCount)).join('\n'))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`test-shard: ${error.message}`)
    process.exit(1)
  }
}
