# B9f: Run seeded random trees through serializer, packer and verifier

| Field | Value |
|---|---|
| ID | `B9f` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.7 and 9.2 (row 9) |
| Depends on | B9e |
| ADRs | [0005](../../decisions/0005-verify-saved-files-in-a-browser.md) |
| Branch | `test/b9f-hostile-generated-trees` |
| PR title | `test(harness): run seeded random trees through the packer and a browser verifier` |
| Size | M (planned 250 to 350 lines) |
| PR | see the pull request |

## Goal

Show, over many generated trees, what E2 showed for 10,000: nothing released is active, and what the verifier rejects is written nowhere.

## Context

- [E2 result](../../research/capture-engine/hostile-round-trip.md), "Generated trees found no active content": seeds 1 to 10,000, even seeds with a mild vocabulary and odd seeds with a chaotic one. The `DOMParser` verifier gave the same verdict as a file load on all of them and released 7,884 of 10,000. The first version of the serializer, on seeds 1 to 2,000, ran no code but made 3 requests.
- The spike's generator is `spikes/hostile-round-trip/src/fuzz.js` on branch `spike/e2-hostile-round-trip` (commit `e3bd190`). It built trees in an inert document; this todo builds records instead.
- [B9e](../done/B9e-hostile-cases.md): the builder, the pipeline and the referee.

## Scope

**In scope:** a seeded generator of record streams; a run over a default number of seeds; a way to run 10,000; the comparison of verdict and file load on a sample.

**Out of scope:** generated stylesheets (E2's 4,000 random sheets; they come with the CSS rewriting), random markup strings (the `parse5` comparison is not needed: no `parse5` verifier exists), real pages.

## Target files

| File | Change |
|---|---|
| `packages/harness/test/hostile-generate.ts` | (new) `generateItems(seed: number): CaptureItem[]`, a small seeded PRNG (mulberry32), the two vocabularies |
| `packages/harness/test/hostile-fuzz.test.ts` | (new) |
| `docs/agents/commands.md` | the `HOSTILE_SEEDS` variable |

## How it works

- `generateItems(seed)`: an even seed uses a mild vocabulary (ordinary HTML elements and attributes, short text), an odd seed a chaotic one (every element and attribute name E2 lists as dangerous, `select`, `template`, nested `iframe` frames, entity-looking text, `</tag>` text, odd Unicode). At most 60 elements per tree and 3 frames. The same seed always gives the same stream.
- The run takes seeds `1..N`, with `N = Number(process.env.HOSTILE_SEEDS ?? 300)`. For each: `pack` with the Chrome verifier of B9e; the verdict is released or rejected.
- For every seed, the invariants, checked on the parsed tree that the verifier read (not on the byte string, where escaped text may contain `<script` or ` onclick=`): no `script` or `style` element, no attribute starting `on`, no `href` outside the allowed schemes; and nothing is written to the sink on a rejection.
- For the first 10 released seeds of each parity and for every released seed that contains a frame or a shadow root, up to 40 files in all, the bytes are opened with `checkOffline` and must return `[]`. This keeps the run within a few minutes; `HOSTILE_LOADS` raises the number.
- E2's "released, but the file load differs" comparison is not repeated here: the verifier's tree is already the file's parse, and `checkOffline` covers behaviour. State that in the Implementation Record.
- Two counters printed at the end: released and rejected. E2's released ratio (about 79%) is an informational comparison, not an assertion; the new serializer drops more, so it will differ.

## Steps

- [x] Write the PRNG and the generator; test that two calls with one seed are equal and that seeds 1 and 2 differ.
- [x] Write the run and invariants.
- [x] Time 300 seeds on a laptop and set the defaults so the file adds at most three minutes to `make test`.
- [x] Run 10,000 seeds once by hand (`HOSTILE_SEEDS=10000`) and put the counts, the Chrome version and the time in the Implementation Record.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Seed 1 run twice | Same bytes or the same rejection |
| A generated tree with an `iframe` at depth 3 | Released; nested trees match |
| A generated tree with nesting HTML cannot express | Rejected, nothing written (until B9g; then trees outside its three classes, and any it cannot settle) |
| A tree whose strings contain the token prefix | Prefix changes; released |
| `HOSTILE_SEEDS=0` | Test fails with a message (no silent pass) |
| Any seed whose released file makes a request or runs code | The test fails, printing the seed so it can be replayed |

## Acceptance criteria

300 seeds pass in Chrome with the file-load sample clean; the 10,000-seed run done once by hand has zero safety violations or the failing seeds are in the Implementation Record and fixed.

## Tests

This todo is tests; at least the five cases above plus the seed run itself.

## Verification

```sh
HOSTILE_SEEDS=300 node --test packages/harness/test/hostile-fuzz.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md`, and the plan's section 9.2.

## Risks and open questions

- **Random tests cannot prove absence.** E2 says so; so does this todo. The number of seeds is a cost choice, not a proof.
- **Time.** E2's full run took about 24 minutes with several tests per seed. The defaults here are a proposal to calibrate.
- **Generated frames and shadow roots** exercise `serializeFrame` more than the hand cases do, and may expose serializer bugs. A bug found here is fixed in a separate change with its own test.
- **Generated nesting is repaired for three classes later (D21).** The line "A generated tree with nesting HTML cannot express: Rejected" holds until [B9g](../done/B9g-nesting-repair.md) lands. Then trees whose only defects are in the three accepted classes settle and are `released` with a loss, and every other tree stays `rejected`. B9g changes the expectation in its own pull request if this todo is done by then; if B9g lands first, write the post-B9g expectation from the start. E9's generator settled all 1,159 defective trees, but used the drop fallback on four in five; B9g has no drop fallback, so expect many generated trees to be refused (see the [E9 results](../../research/capture-engine/nesting-repair.md)).

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-05)

### What was built

- Test code and docs only, in `packages/harness/test/`; no core or browser code changed, and no changeset (D23). `hostile-generate.ts` holds the seeded PRNG (mulberry32), the two vocabularies and `generatePage(seed)`, which returns a `Piece` tree; `itemsOf` turns it into records and `generateItems(seed)` is the two together. `hostile-oracle.ts` judges the tree that Chrome reads from a released file. `hostile-shrink.ts` shrinks a failing page. `hostile-fuzz-run.ts` runs one page. `hostile-referee.ts` is the three offline openings that `hostile.test.ts` used to hold, moved out so both files share them (own commit). `hostile-fuzz.test.ts` has the tests.
- The todo gave the page the oracle's tree as "the parsed tree that the verifier read". The oracle is written apart from the packer's scan: it faults any foreign element, `script`, `style`, `object`, `embed`, `base`, `link`, `noscript`, any `on*` attribute, any `style`, `action`, `srcset` and similar attribute, an address that is not a fragment or `http`, `https`, `mailto` or `tel`, `src` that is not a binary `data:` image, audio, video or font, a frame without an empty `sandbox` or with a `src`, a `srcdoc` that `parseTree` did not read, a `meta http-equiv` other than the two the packer writes with their exact content, and a document without the exact policy.
- A seed gives the same records, and `nonceSource(seed)` gives the token nonce, so the same seed gives the same bytes or the same refusal. The generator writes the first nonce into some texts, so the packer draws again. A seed that splits the nonce around a dropped element is refused by the token check, and nothing is written.
- Per seed the run checks: a refused page is `UNSAFE_OUTPUT`, the verifier did not throw and the sink got no byte; a released file has an approving last verdict and the oracle finds nothing in it. A sample of released files (the first 4 of each parity, then any with a frame or shadow root, 16 in all) is opened offline with its policy, without it, and without it and the frame sandboxes.
- A failure prints its seed at once (`FAILED seed N ... replay: HOSTILE_ONLY=N`) and again at the end, with a shrunk page (JSON) for the first three. An exception in a seed is a failure with its seed. `HOSTILE_SEEDS`, `HOSTILE_LOADS` and `HOSTILE_ONLY` are documented in `docs/agents/commands.md`; a value that is not a whole number, `HOSTILE_SEEDS=0` included, fails the file at start.
- Calibration, so that the run can fail: (a) 28 trees that are bad on purpose, one per oracle rule, each must be found, and a clean tree must not be; (b) 7 plants (a script, an image handler, a request, a refresh, a javascript link, a style attribute and the five E8 poisoned fragments) are put at seeded places in released files; the verifier must refuse each, the oracle must find each, and for the first four Chrome must show it when the policy is removed and `assertInert` must fail; (c) a whole seeded run over a tampered pipeline (an `img onerror` added to each released file) must report every released seed, with its replay line and a shrunk page; (d) the judge is fed leaking, wrongly refused and active outcomes; (e) the shrinker keeps what makes a page fail.
- Generator checks: the same seed gives equal records, seeds 1 and 2 differ, at most 60 drawn elements and 3 frames over 2,000 seeds, and the first 300 seeds reach 16 dangerous element names, nested frames, shadow roots and the token prefix.

### Results

- Default run (`make test`), 300 seeds: released 222 (even seeds 133 of 150, odd 89 of 150), refused 78; 42 released files with a frame, 12 with a shadow root; 16 files opened offline; no failure. The file takes about 2 minutes on a machine at load average 25 (82 s for the seeds and loads, the calibration the rest). Most of that is browser starts for the file loads and the plants; the 300 seeds themselves take about a second.
- By hand, `HOSTILE_SEEDS=10000 HOSTILE_LOADS=100`, Chrome 158 (the build of B9e, user agent `HeadlessChrome/158.0.0.0`): released 6,337 of 10,000 (even 3,427 of 5,000, odd 2,910 of 5,000), refused 3,663; 1,011 released files with a frame, 251 with a shadow root, 93 with an image; 100 files opened offline; zero failures; 805 s on a loaded machine. E2 released 79% with a serializer that dropped less; this one released 63%, which is not an assertion here.
- The 10,000-seed run found one oracle error before it came clean. (1) The oracle faulted `href="about:srcdoc#frag"` in a frame (3 of 10,000 seeds): the serializer writes a fragment link in a frame against the frame's own address, which is inert, and the oracle now accepts it. The 300-seed run had already found the mismatch of the offline scan, below (seed 11).

### Deviations from the todo

- **File loads.** The todo asks for 10 files per parity and up to 40. The default is 4 per parity and 16 in all (`HOSTILE_LOADS`): 40 files took 7 minutes on a loaded machine, and each opens three Chrome. `HOSTILE_LOADS=100` was used for the big run.
- **Seed 11 shows a mismatch between the serializer and the offline scan.** The serializer keeps `fill="<svg><style>>url(é"` on a `ruby` element; the offline scan reads `fill`, `stroke`, `filter` and similar attributes as CSS on any element and reports `CSS url() that cannot be read`. Chrome does nothing with it. The run excuses static findings at those attributes (`isStyledAttributeOnHtml`); a finding that Chrome itself raised is never excused. The oracle still faults every foreign element, so no SVG element can be there for the attribute to act on. This is owner question 1. I did not change the serializer (core is being changed by another pull request) or the scan (its strictness is the owner's).
- **The planted `object` and `iframe` fragments are not required to run in Chrome** in this file: whether Chrome draws them depends on where the plant lands. B9e's own test shows that they run.
- **More files than planned.** About 1,500 lines of test code (generator 370, oracle 140, shrinker 70, test file 790, the rest small) against the planned 250 to 350. The shrinker, the oracle and the calibration are the todo's "minimized input" and "cannot fail" rules, which the planned size did not count.
- **No `parse5` comparison and no "released but the file load differs" comparison**, as the todo says: the verifier's tree is the parse of the file, and the three openings cover behaviour. Generated stylesheets, random markup strings and `state` and `stylesheet` records are out of scope and not generated.
- **Generated nesting.** Written after B9g: pages with nesting the loop settles are released with `nesting-repaired` (9 of the first 1,000 seeds, before the generator was changed), and the others are refused by the verifier. No test asserts a count of either; the run asserts only that each is released or refused cleanly.
- **What the generator never makes:** comments, quirks-mode frames, attributes on `html`, `head` and `body`, resources that lie about their type except the two hostile ones (`svg` and `html` bytes labelled as such), multi-chunk resources, nesting beyond 6 levels or more than 3 frames. Images survive in about 1 released page in 70.

### Reviews

- **Round one, Opus**, 21 findings, fixed: an iframe passed with any `sandbox` value, an unread `srcdoc` was skipped, the policy check accepted any `meta` with the right word, `attributionsrc`, `imagesrcset` and others were not checked, the excused attribute regex was too wide and too narrow, `encoding` and `shadowrootmode` were not paired with their dangerous values, an exception lost its seed, a timeout lost the seeds found, a shrunk page could drift to another fault, shrinking every failure could cost the whole run, the planted verifier check was vacuous (it was told the clean tree), the plant count could not fail, `assertInert` was never calibrated, nothing showed that the whole run could report a failure, and nothing asserted that frames, shadow roots or images reach the oracle. Left: lying media types and quirks frames in the generator (minor, listed above).
- **Round two, Opus, on the fixed diff**, 12 findings, fixed: the image count matched text that the generators write (it could not fail), the excuse was not guarded against a Chrome finding, the run limit did not grow with `HOSTILE_LOADS`, the seed was printed only after shrinking, a throwing candidate aborted shrinking, no check that any file was sampled. Not changed: a list of oracle rows for every deny-list member, and the faults of two shrink kinds that carry a count.
- **Readability review**, fresh subagent given the diff command and the skill (it read the diff itself): fixed in a separate commit (the `''` sentinel in the oracle, `LoadSample.offer` renamed `claim` with named parities, `nonceSourceOf`, the `ONLY` flag, `survives`, the run-limit constants, a comment naming the record). Not changed: splitting `fuzzSeeds`, a smaller test file, and the E2 and E8 labels.
- **Prose.** This record and the `commands.md` paragraph were drafted with the `writing` skill. The `writing-review` pass is a self-review by the agent that wrote them, not a fresh reader.

### Verification

- `make check-code` (build, typecheck, Biome, knip, jscpd and the package checks) passes. The `make ci` result is in the pull request.
- Chrome only through the harness's sealed, sinkholed session; no network. Firefox and WebKit were not run.

### Still open

- Owner question 1: the offline scan reads `fill` and its kin as CSS on HTML elements, and the serializer keeps them. Drop them in the serializer with a loss, or have the scan skip HTML elements?
  - Answered 2026-12-05 (D45), built in [B9h](B9h-drop-url-presentation-attributes-on-html.md): the serializer drops these attributes with `attribute-dropped-by-policy`, and the fuzz run no longer excuses them.
- Random testing cannot show that no other bypass exists. Seeds and files are a cost choice. The default 300 seeds is cheap (about a second); the file loads are what cost time, so `HOSTILE_LOADS` is the knob.
- The generator has no stylesheets, comments, `state` records or lying media types.
