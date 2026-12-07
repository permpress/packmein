# C3a: Report a scripts-off page that shows an empty shell

> **Decided 2026-12-06 (D111).** The owner chose 'Yes, add a note (Recommended)'. The exact form below is our proposal.

> **Decided 2026-12-07 (D137).** The owner chose 'Approve, counts stay proposals (Recommended)': the informational loss `scripts-off-empty-shell` is approved as proposed. The counts (no body text and 5 or fewer elements) stay proposals, and C13 checks them against real pages.

| Field | Value |
|---|---|
| ID | `C3a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4, 5.5 and 9.4; decisions D27, D32 and D111 |
| Depends on | C3 |
| ADRs | None |
| Branch | `feat/c3a-scripts-off-empty-shell` |
| PR title | `feat(cdp): note a scripts-off page that shows an empty shell` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Tell the caller when `javascript: false` produced a page with nothing to read. A single-page app with scripts off shows an empty shell, and that is the option working. The report says nothing about it today, so a file that holds an empty page looks like a good capture.

## Context

- [C3](../done/C3-cdp-navigate-and-wait.md), risk 5 and the Open list: the report's `losses` do not say that a scripts-off single-page app shows an empty shell.
- D27 and D32: a loss that follows policy is informational and does not make the file `partial`; `LOSS_DROPS_CONTENT` in `packages/core/src/losses.ts` holds the table. The scripts-off choice is the caller's, so the note is informational.
- `navigate` in `packages/cdp/src/navigate.ts` returns `losses` already (`wait-timed-out`); the new note travels the same way.

## Scope

**In scope:** a definition of "empty shell"; a check the Chrome step runs when scripts are off; one informational loss code (proposal: `scripts-off-empty-shell`) listed as not dropping content; tests with a fixture.

**Out of scope:** running scripts to fill the page (the caller turns `javascript` on); judging the quality of a page with scripts on.

## Proposal for the form

- **Detected when:** the option `javascript` is `false`, the document has `script` elements or a `noscript` that asks for scripts, and the `body` has no visible text and at most a few elements (proposal: no text and 5 or fewer elements below the body, counting a single mount node such as `<div id="root">`). The numbers are ours; C13 can measure real pages.
- **Reported as:** one informational loss with the code above and a detail that names the counts, no page text. A report field is the alternative; a loss fits D27 and D32 and needs no new type.
- **Where:** after the capture is read in C5a, because the walker holds the tree. If C5a does not exist yet, the check lives in a small function that takes the walked counts.

## Target files

| File | Change |
|---|---|
| `packages/core/src/losses.ts` | the new code, `LOSS_DROPS_CONTENT` false |
| `packages/cdp/src/` (a new small module or the capture driver of C5a) | the check |
| `packages/harness/fixtures/` | a scripts-off single-page fixture (planted shell) |
| `packages/cdp/test/`, `packages/harness/test/` | cases below |

## Steps

- [ ] Add the code to the loss table as informational and to the plan's list of codes.
- [ ] Write the check as a pure function over counts, with tests.
- [ ] Add the fixture and a Chrome test: scripts off gives the note, scripts on does not.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Scripts off, `<div id="root"></div>` and a script | The note; `status` stays `complete` |
| Scripts off, a static page with text | No note |
| Scripts off, an empty page with no script at all | No note: the page is empty by itself |
| Scripts on, the same shell | No note |
| Scripts off, a `noscript` message that shows text | No note: text is visible |
| Scripts off, a page of images and no text | No note: more than the shell's element count |

## Acceptance criteria

The planted shell gives the informational note and a `complete` file; the control pages give none. No page text appears in the detail.

## Tests

Unit tests of the check, at least 6 cases; one real-Chrome test on the fixture; a planted fault that makes the check always pass.

## Verification

```sh
node --test packages/cdp/test/*.test.ts
make ci
```

## Docs to update

Plan sections 5.4 and 5.5 (the code), `packages/cdp/README.md`, the C3 record's Open list.

## Risks and open questions

- **The counts** are proposals. The owner approved the code and the form (D137); C13 checks the counts.
- **False notes** on a page that is small by design. The note is informational, so the cost is a line in the report.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added
