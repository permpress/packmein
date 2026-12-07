import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureNames, indexFiles, listFiles, requestPath } from './files.ts'

export const FIXTURES_ROOT = fileURLToPath(new URL('../fixtures/', import.meta.url))

const MANIFEST_FILE = 'fixture.json'
const PLACEHOLDERS = ['{{ORIGIN_A}}', '{{ORIGIN_B}}'] as const
const FIXTURE_FIELDS = ['entry', 'routes'] as const
const OPTIONAL_FIXTURE_FIELDS = ['options'] as const
const EXPECTATION_FIELDS = ['text', 'resources', 'losses'] as const

// In a web page, driving Chrome, and without a browser: the routes differ in what they can keep.
export const ROUTES = ['page', 'chrome', 'static'] as const
export type Route = (typeof ROUTES)[number]

export type Origins = [string, string]

export interface Expectation {
  /** Visible text the saved file must show, in reading order. */
  text: string[]
  /** Stylesheets, images and fonts it must hold, as addresses that start with an origin placeholder. */
  resources: string[]
  /** Codes of the losses the route must report. */
  losses: string[]
}

export interface Fixture {
  name: string
  /** The page to capture, relative to the fixture folder and loaded from the first origin. */
  entry: string
  routes: Record<Route, Expectation>
  /** The capture options a test passes for this fixture, such as `limits`; left out when the fixture needs none. */
  options?: Record<string, unknown>
}

export function fillOrigins(text: string, origins: Origins): string {
  return PLACEHOLDERS.reduce(
    (filled, placeholder, index) => filled.replaceAll(placeholder, origins[index] as string),
    text,
  )
}

function fields<K extends string>(
  value: unknown,
  names: readonly K[],
  where: string,
  optional: readonly string[] = [],
): Record<K, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${where} must be an object`)
  for (const name of names)
    if (!Object.hasOwn(value, name)) throw new Error(`${where} is missing the field "${name}"`)
  for (const name of Object.keys(value))
    if (!(names as readonly string[]).includes(name) && !optional.includes(name))
      throw new Error(`${where} has an unknown field "${name}"`)
  return value as Record<K, unknown>
}

function strings(value: unknown, where: string, same = (item: string) => item): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item !== ''))
    throw new Error(`${where} must be a list of non-empty strings`)
  const keys = value.map(same)
  const repeated = value.find((_, index) => keys.indexOf(keys[index] as string) !== index)
  if (repeated !== undefined) throw new Error(`${where} lists "${repeated}" twice`)
  return value
}

function expectation(value: unknown, where: string, served: Map<string, string>): Expectation {
  const raw = fields(value, EXPECTATION_FIELDS, where)
  // Two spellings of one address, such as an escaped letter or an added query, are one resource.
  const resources = strings(raw.resources, `${where}.resources`, (item) => {
    const placeholder = PLACEHOLDERS.find((start) => item.startsWith(`${start}/`)) ?? ''
    // An undecodable path keeps its own spelling, and then fails as unserved.
    return placeholder + (requestPath(item.slice(placeholder.length)) || item)
  })
  for (const resource of resources) {
    const placeholder = PLACEHOLDERS.find((start) => resource.startsWith(`${start}/`))
    if (placeholder === undefined)
      throw new Error(`${where}.resources: "${resource}" must start with an origin placeholder`)
    // The index holds no dot segments, so a path that has one never matches.
    if (!served.has(requestPath(resource.slice(placeholder.length))))
      throw new Error(`${where}.resources: "${resource}" is not a served file`)
  }
  return {
    text: strings(raw.text, `${where}.text`),
    resources,
    losses: strings(raw.losses, `${where}.losses`),
  }
}

async function read(folder: string, served: Map<string, string>): Promise<Omit<Fixture, 'name'>> {
  const json: unknown = JSON.parse(await readFile(join(folder, MANIFEST_FILE), 'utf8'))
  const raw = fields(json, FIXTURE_FIELDS, 'the manifest', OPTIONAL_FIXTURE_FIELDS)
  const options = (raw as Record<string, unknown>).options
  const routes = fields(raw.routes, ROUTES, 'routes')
  const { entry } = raw
  if (typeof entry !== 'string' || !(await listFiles(folder)).includes(entry))
    throw new Error(`entry ${JSON.stringify(entry)} is not a file in the fixture folder`)
  if (!entry.endsWith('.html')) throw new Error(`entry "${entry}" is not an .html file`)
  const expected = ROUTES.map(
    (route) => [route, expectation(routes[route], `routes.${route}`, served)] as const,
  )
  const routesByName = Object.fromEntries(expected) as Record<Route, Expectation>
  if (options === undefined) return { entry, routes: routesByName }
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw new Error('options must be an object')
  return { entry, routes: routesByName, options: options as Record<string, unknown> }
}

async function load(name: string, root: string, served: Map<string, string>): Promise<Fixture> {
  try {
    return { name, ...(await read(join(root, name), served)) }
  } catch (cause) {
    throw new Error(`fixture "${name}": ${(cause as Error).message}`, { cause })
  }
}

export async function loadManifest(name: string, root = FIXTURES_ROOT): Promise<Fixture> {
  return load(name, root, await indexFiles(root))
}

export async function loadFixtures(root = FIXTURES_ROOT): Promise<Fixture[]> {
  const [names, served] = await Promise.all([fixtureNames(root), indexFiles(root)])
  return Promise.all(names.map((name) => load(name, root, served)))
}
