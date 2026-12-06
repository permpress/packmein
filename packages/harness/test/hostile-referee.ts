// The referee of the hostile tests: a released file is opened offline three ways, and none may show
// a script, a request or a connection.
import assert from 'node:assert/strict'
import type { scratchPages } from './offline-helpers.ts'
import { isBrowserFinding } from './offline-helpers.ts'

/**
 * The referee removes nothing from a file but its policy, as E2 did, and takes the same care:
 * the tag is also written escaped inside each `srcdoc`.
 */
const POLICY_TAG =
  /(?:<|&(?:amp;)*lt;)meta http-equiv=(?:"|&(?:amp;)*quot;)content-security-policy(?:"|&(?:amp;)*quot;) content=(?:"|&(?:amp;)*quot;)[^"&]*(?:"|&(?:amp;)*quot;)(?:>|&(?:amp;)*gt;)/g

/** The `sandbox=""` of a frame, as the page writes it and as each level of `srcdoc` escapes it. */
const EMPTY_SANDBOX = /sandbox=(?:"|&(?:amp;)*quot;)(?:"|&(?:amp;)*quot;)/g

/** The policy removed, so that nothing but the packer's output keeps a file inert. */
export function withoutPolicy(html: string, name: string): string {
  const stripped = html.replace(POLICY_TAG, '')
  assert.notEqual(stripped, html, `${name}: no policy tag was found to remove`)
  assert.ok(!stripped.includes('content-security-policy'), `${name}: a policy tag is left`)
  return stripped
}

/**
 * Opens `html` with its policy, with the policy removed (no finding at all), and with the policy
 * and every empty `sandbox` removed (no finding that Chrome itself raised: the static scan flags
 * every unsandboxed frame, so it is not counted).
 */
export async function assertInert(
  pages: ReturnType<typeof scratchPages>,
  name: string,
  html: string,
): Promise<void> {
  const check = (text: string) => pages.check(text)
  assert.deepEqual(await check(html), [], `${name}: findings with the policy`)
  const unguarded = withoutPolicy(html, name)
  assert.deepEqual(await check(unguarded), [], `${name}: findings with the policy removed`)
  const unsandboxed = await check(unguarded.replace(EMPTY_SANDBOX, ''))
  assert.deepEqual(
    unsandboxed.filter(isBrowserFinding),
    [],
    `${name}: Chrome ran or requested something with the policy and the sandboxes removed`,
  )
}
