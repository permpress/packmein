import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Behaviour = 'answer' | 'answer-then-crash' | 'exit-at-once' | 'silent'

export interface FakeChromeOptions {
  /** What `--version` prints. */
  versionOutput?: string
  behaviour?: Behaviour
  /** Printed to the error output by `exit-at-once`. */
  errorText?: string
  /** What `Browser.getVersion` reports as the product. */
  product?: string
}

// A browser stand-in written in JavaScript: it reads descriptor 3, answers on descriptor 4, keeps a
// helper process in its group, and writes what it was given to `info.json` in its profile.
function script(
  {
    versionOutput = 'Chromium 158.0.1.2',
    behaviour = 'answer',
    errorText = 'broken',
    product = 'Chrome/158.0.1.2',
  }: FakeChromeOptions,
  startedMarker: string,
  pidFile: string,
  helperPidFile: string,
): string {
  return `#!/usr/bin/env node
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log(${JSON.stringify(versionOutput)})
  process.exit(0)
}
fs.writeFileSync(${JSON.stringify(startedMarker)}, 'started')
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
const behaviour = ${JSON.stringify(behaviour)}
if (behaviour === 'exit-at-once') {
  console.error(${JSON.stringify(errorText)})
  process.exit(3)
}
const helper = spawn('sleep', ['300'], { stdio: 'ignore' })
if (behaviour === 'silent') {
  fs.writeFileSync(${JSON.stringify(helperPidFile)}, String(helper.pid))
  setInterval(() => {}, 1000)
} else {
  const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
  fs.writeFileSync(profile + '/info.json', JSON.stringify({ args, env: process.env, helper: helper.pid }))
  const input = fs.createReadStream(null, { fd: 3 })
  const output = fs.createWriteStream(null, { fd: 4 })
  const reply = (id, result, then) => output.write(JSON.stringify({ id, result }) + '\\0', then)
  let buffered = ''
  input.on('data', (chunk) => {
    const messages = (buffered + chunk).split('\\0')
    buffered = messages.pop()
    for (const text of messages) {
      const { id, method } = JSON.parse(text)
      if (method === 'Browser.getVersion') {
        // Ends itself with SIGKILL: process.exit(0) left this fake alive in tests, cause not found.
        const crash = behaviour === 'answer-then-crash' ? () => process.kill(process.pid, 'SIGKILL') : undefined
        reply(id, { product: ${JSON.stringify(product)} }, crash)
      }
      if (method === 'Browser.close') {
        reply(id, {}, () => process.kill(process.pid, 'SIGKILL'))
      }
    }
  })
  input.on('close', () => process.exit(0))
}
`
}

export interface FakeChrome {
  path: string
  /** Exists once the browser (not just `--version`) has been started. */
  startedMarker: string
  /** Holds the pid of the started browser. */
  pidFile: string
  /** Holds the pid of the helper that a silent browser keeps in its group. */
  helperPidFile: string
}

/** Writes an executable that behaves as `options` say, in a folder of its own. */
export async function fakeChrome(
  folder: string,
  options: FakeChromeOptions = {},
): Promise<FakeChrome> {
  const path = join(folder, 'fake-chrome')
  const startedMarker = join(folder, 'started')
  const pidFile = join(folder, 'pid')
  const helperPidFile = join(folder, 'helper-pid')
  await writeFile(path, script(options, startedMarker, pidFile, helperPidFile))
  await chmod(path, 0o755)
  return { path, startedMarker, pidFile, helperPidFile }
}

export interface Scratch {
  /** A folder for fake executables. */
  scratch: string
  /** `TMPDIR` during the test, so that it holds every profile a launch makes. */
  profileHome: string
}

/** Runs `use` with `TMPDIR` pointing at a new folder. */
export async function withScratch(use: (folders: Scratch) => Promise<void>): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), 'pm-node-'))
  const profileHome = join(scratch, 'tmp')
  await mkdir(profileHome)
  const saved = process.env.TMPDIR
  process.env.TMPDIR = profileHome
  try {
    await use({ scratch, profileHome })
  } finally {
    if (saved === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = saved
    await rm(scratch, { recursive: true, force: true })
  }
}

export interface Info {
  args: string[]
  env: Record<string, string>
  helper: number
}

/** What the fake browser wrote into its profile. */
export async function readInfo(profileHome: string): Promise<Info> {
  const [profile = ''] = await readdir(profileHome)
  return JSON.parse(await readFile(join(profileHome, profile, 'info.json'), 'utf8'))
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
