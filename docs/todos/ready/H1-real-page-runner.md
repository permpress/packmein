# H1: Score real pages live, three captures each

> **Decided 2026-12-06 (D84).** The owner chose 'Match robots on `packmein` (Recommended)': the runner matches robots groups on `packmein`, the route's token, and sends no `packmein-harness` token and no caller suffix. The identity and robots steps below say so; the note that follows is the earlier state.

> **Note, 2026-12-05 (D83).** The owner chose 'Keep `packmein/<version>` (Recommended)' for the route's user-agent token, so the route sends `packmein/<version>` with no caller-set suffix. Open question 7 is answered for the route. The `packmein-harness` token that this todo describes for the live browser and for robots matching is not covered by D83: the route cannot carry it, so the runner must either match robots on `packmein` for the route's loads or the owner must allow a caller-set suffix. This is not decided here.

> **On hold.** This todo cannot start until the Chrome and command line step has delivered a route that captures a real page and the egress tests of plan section 5.6. The todos are written (plan section 9.4): [C11b](C11b-cli-binary-and-output.md) delivers the `packmein` command that this runner starts, and [C8c](C8c-egress-tests.md) delivers the egress tests, which must pass before the route's own Chrome reaches the public internet from CI. Both are in `Depends on` below. This banner stays until both are in `done/`, and it overrides `Depends on` until then (see the [todos README](../README.md)).

| Field | Value |
|---|---|
| ID | `H1` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6, 7.2, 7.3, 8 and 9.2 |
| Depends on | B7, C11b, C8c |
| ADRs | [0002](../../decisions/0002-mit-clean-implementation.md), [0003](../../decisions/0003-read-copyleft-source-for-ideas.md) (ADR, architecture decision record; accepted, its safeguards still proposed) |
| Branch | `test/h1-real-page-runner` |
| PR title | `test(harness): score real pages live, three captures each` |
| Size | L (about 600 changed lines with tests, the page list excluded; see the risks) |
| PR | — |

> **Decided 2026-12-05 (D35, D47, D48, D51):** the owner chose design P for a Chrome that packmein starts, refused the metadata addresses whatever the option, and set the route's port policy to Chrome's own list. The owner then answered 'Yes, same rule everywhere' (D51): this todo's own proxy for the live reference browser also uses Chrome's restricted-port list and has no allow-list of ours.
>
> **C8a result (2026-12-05), accepted by the owner (D35):** the live reference browser's proxy shape is confirmed by the [C8a result](../../research/capture-engine/egress-policy.md): Chrome sends every destination as a name, a single lookup with connect-to-the-checked-address was not rebound in the spike's stub setup, and the block list must judge mapped, NAT64 and 6to4 forms. The research did not test the port allow-list or real public pages. Import the address table from C8b once it exists.

## Goal

Add a runner to `packages/harness` that loads at least 100 public pages live and captures each three times with a capture route. It scores every saved file against its live page with the measures of [B5c](../done/B5c-text-scores.md) to [B7](../done/B7-state-and-cost-measures.md), and writes only addresses and scores. It is the "Real pages" column of plan section 7.2.

## Context

- [Plan](../../plans/packmein-v1.md) section 7.3: "Until legal advice exists, real-page runs load public pages live, keep only addresses and scores, and use openly licensed pages for anything stored. At least 100 pages, each captured three times. SingleFile runs only as a separate program for comparison." Decision D7 defers the legal questions.
- Plan section 7.2: the real-page thresholds, "Capture succeeds within 60 s: at least 99%", and, in section 8, "60% of real pages pass" as part of the Chrome step's gate.
- Plan section 5.6, "Conduct": no paywall bypass, CAPTCHA solving or crawler impersonation; automated capture honours robots rules and identifies itself.
- `packages/harness/src/thresholds.ts`: the `REAL_PAGE_*` thresholds and `pixelVerdict`, which already holds the "needs human review" band.
- `packages/harness/src/compare.ts`, `cost.ts`, `open-live.ts`, `open-offline.ts`, `sinkhole.ts` and `chrome.ts`: the measures, the live reading and the isolated browser. The browser reaches only a sinkhole today.
- The Chrome and command line step supplies the route (plan section 9.4: C11b is the command, C8c the egress tests). Plan section 5.5 gives its command line and exit codes: 0 complete, 2 partial, 1 failed, 64 wrong usage.

## Scope

**In scope:** the page list and its rules; a live reader for real pages; a filtering proxy for the live browser; robots and rate limits. Also a runner that captures through a command line route; scores, verdicts, noise and gates; the result file; an optional SingleFile comparison; a guide.

**Out of scope:** the capture route itself (the Chrome and command line step); scheduled runs ([H2](H2-scheduled-real-page-runs.md)); comparing one run with an earlier one, which H2 reports; storing any copy of a real page; legal advice (D7).

## Decisions this todo writes down

All of these are proposals, to be confirmed in review. The owner's open questions are in the last section.

### The page list is a file of addresses that people review

- **Where:** `packages/harness/real-pages/pages.json`, committed. It holds addresses and labels, never page content, so it is not a stored copy.
- **Entry:** `{ "address": "https://…", "category": "docs", "licence": "CC-BY-SA-4.0" }`. `licence` is the licence that the page itself states, or `"none stated"`. Nothing else is stored.
- **Size:** at least 120 entries, so that 100 remain after pages that block, disallow or fail to load. A run with fewer than 100 judged pages is marked incomplete.
- **Choice:** by hand, in a pull request, one reason per entry. Categories: documentation, encyclopedia, blog and article, news front page, shop listing, single-page app, media-heavy, forms, frames and embeds, shadow-tree components, heavy web fonts. No search-engine scraping.
- **Limits per entry:** public without login, no paywall, no personal profile pages, no CAPTCHA or bot wall, an address that stays stable, and no more than two entries for one host.
- **Openly licensed:** only an entry with an open licence may ever be stored as a fixture. Storing one needs its own todo and the owner's yes. H1 stores none.
- **Removal:** a site owner's request, or a person's decision after a summary lists the page as blocked, removes the entry in the next pull request.
- **Frozen evidence:** a gate result names the `listSha256` of the list it ran on, and `listDirty` says whether the list differed from the committed one. A result counts as evidence for a step's gate only if the list was merged before the run and `listDirty` is false.

### The runner calls the route as a command line program

The route is a script path plus an argument list, in which `{url}` and `{out}` are replaced inside each argument, such as `bin/packmein.js {url} -o {out} --report {out}.json --timeout 50s --viewport 800x600`. The runner starts it as `node` or `bun` (`--runtime`) with `shell: false`, so an address cannot inject a command. It reads the file and the optional report, and judges what came back. The runner then knows no package name, and the command line runs under both runtimes, as plan section 8 asks. The scoring always runs on Node.

The route gets an allowed environment only: `PATH`, `HOME` and `TMPDIR` set to a new folder made for that capture, and `LANG` (maintainability guideline, "Never run third-party code with your credentials"). Its standard output and error are discarded, never printed in CI. The viewport is the one the reference uses (800 by 600, one constant shared with `watchPage`), so a responsive page is compared at one layout.

### Every measure reads from one load of the live page

For each of the three rounds the runner loads the live page once, reads text, resources, boxes, pixels and state from that one `PageReport`, then runs the route, then scores. Reading each measure with its own `readLive*` function would load the page five times and compare different moments. B7's functions each call `openLivePage`; this todo exports their pure parts (for example `boxesOf` in `boxes.ts`) and reads the report once. The guards in the wrappers stay: a reference with no box, or a screenshot of one colour, is `no-reference`, never a reference that every capture passes. The saved file is opened twice per capture: once by `checkOffline` for the safety rows, and once to read every other offline measure from one report.

### Each capture gets a verdict from the existing thresholds

| Row | Source | Verdict rule |
|---|---|---|
| Capture within 60 s | runner's clock around the route | counted for the 99% gate; not a verdict |
| Complete capture | exit code 0 and report `status` `complete` (both) | anything else fails |
| Text | `compare`, `REAL_PAGE_THRESHOLDS` | any score below fails |
| Resources, style | `compareResources`, `REAL_PAGE_RESOURCE_THRESHOLDS` | below fails |
| Boxes | `compareBoxes` at `REAL_PAGE_BOX_LIMIT_PX`, `REAL_PAGE_BOX_THRESHOLDS` | below fails |
| Pixels | `comparePixels` at `REAL_PAGE_PIXEL_TOLERANCE`, then `pixelVerdict` | `fail` fails; `review` makes the capture `review` |
| Requests when opened, scripts, closed shadow roots, unreadable files | `checkOffline` behind the sinkhole: findings of kind `load` count as requests, `script` as scripts; `markup`, `closed-root` and `unreadable` also count as unsafe | any one fails the page, whatever the other captures did |
| Secrets | none are planted; the runner passes the values of password fields, and of hidden fields that are at least 16 characters long, from the reference as `secrets` to `checkOffline` (proposal; shorter values such as `1` or `en` match innocent text) | a finding of kind `secret` is unsafe |
| State | `compareState` | recorded, not gated (the plan sets nothing) |
| Size, time, peak memory | `compareSize`, `measured` | recorded, not gated; run-to-run limits are H2's report |

A capture is `pass` when no row fails and the pixel verdict is `pass`, `review` when only the pixel verdict is `review`, and `fail` otherwise. A page takes the worst verdict of its three captures, ordered `fail`, `review`, `pass` (proposal: plan section 7.2 passes a page when its capture is complete and meets every row). A page with any unsafe capture is `fail`.

### The two gates have exact meanings

- **Capture succeeds within 60 s, at least 99%.** (Attempts on a page that later proves `no-reference` are dropped from the count.) The share of attempts, three per page, where the route exited 0 with a `complete` report and a saved file within 60 s. A `partial` result is not a success; its share is reported on its own. The runner's clock decides, browser start included (as of December 2026, a first start of Chrome has taken 17 s). The route is asked for `--timeout 50s` so that it can still write. Counted over every page whose reference loaded and whose robots rules allow it, noisy pages included.
- **60% of real pages pass.** The number of `pass` pages over the pages with a verdict: `pass`, `review` and `fail`. A `review` page is not a pass. Pages removed by robots rules, blocking or a failed reference, pages not run, and noisy pages (below) are left out and listed.
- **Limits on the exclusions.** A page with a verdict is called judged below. The gate is not met when fewer than 100 pages have a verdict, or when noisy pages are more than 20% of the pages that were not removed for other reasons. The summary also gives the pass share over all listed pages, so that exclusions cannot hide a low score.
- **Which share.** The Chrome step's gate is 0.6. The reader app step's 0.9 (section 8) is left out: where that step's plan lives is open (D14). The share is a constant in `thresholds.ts`, and `--gate` names the one in force.

### Noise is measured twice

- **Live against live.** The three reference loads of a page are scored against each other, with the same measures and tolerances. A page is `noisy` when any pair fails a real-page threshold or `pixelVerdict` is not `pass`. A noisy page cannot be judged fairly (carousels, ads, clocks).
- **Spread of the captures.** For each score, the largest minus the smallest value over the three captures. Reported only.

Both are recorded (`liveNoise`, `spread`). If one round's reference fails to load, the page is `no-reference`. Noise from live against live is an overestimate: the gap between two reference loads is longer than the gap between a reference and its capture. As of this draft nobody has measured either; the first runs calibrate the thresholds, as plan section 7.2 says.

### The result file has a fixed shape and no room for page content

`--out run.json` writes one JSON file. A parser that rejects unknown fields reads it back (`parseRunResult`).

```ts
interface RunResult {
  schema: 1
  run: { startedAt: string; finishedAt: string; commit: string; chrome: string; routeVersion: string
         runtime: 'node' | 'bun'; node: string; bun?: string; image?: string  // image: $ImageVersion
         route: string; listSha256: string; listDirty: boolean; limit?: number; budgetMs: number
         gate: 'none' | 'chrome-step'
         valid: boolean; complete: boolean; invalidReason?: 'network' | 'no-browser' | 'crash' }
  pages: PageResult[]
  summary: { judged: number; pass: number; review: number; fail: number; noisy: number
             skipped: Record<'robots' | 'blocked' | 'no-reference' | 'not-run', number>
             captureSuccess: number; partialShare: number; passShare: number
             passShareOfListed: number; meetsGate: boolean }
  compare?: PageResult[]               // the SingleFile run, same shape
}
type Measure = 'kept' | 'noExtra' | 'order' | 'resources' | 'styles' | 'boxes' | 'placed' | 'pixels' | 'state' | 'size'
interface PageResult {
  address: string                       // from the list
  outcome: 'judged' | 'noisy' | 'robots' | 'blocked' | 'no-reference' | 'not-run'
  verdict?: 'pass' | 'review' | 'fail'
  liveNoise?: Partial<Record<Measure, number>>   // lowest live-against-live score per measure
  spread?: Partial<Record<Measure, number>>      // largest minus smallest of the three captures
  refusedDestinations?: number          // requests the proxy refused
  captures: { outcome: 'complete' | 'partial' | 'failed' | 'timeout'; code?: string
              milliseconds: number; peakMemoryBytes?: number; outputBytes?: number; finalOrigin?: string
              scores?: Partial<Record<Measure, number>>; verdict: 'pass' | 'review' | 'fail'
              offline?: { requests: number; scripts: number } }[]
}
```

Rules: `code` is a plan 5.4 error name or `EXIT_<n>` and nothing else. No message text, title, hash of content or screenshot is written. `finalOrigin` is the origin alone, because a path can hold a session or a user name (plan 5.6, "Addresses"). Every error becomes a code; no error message is stored or printed in CI, because messages can quote third-party addresses. Saved files and screenshots go to a temporary folder that the runner removes after each page, also on failure.

`real-run` exits 64 for wrong usage, else 1 for an invalid run, else 4 for an incomplete run, else 3 when the gate in force is not met, else 0, in that order. A run with `--limit` is never complete and has no gate result: `complete` is false, `meetsGate` is absent, and it exits 0 when valid. A run is invalid when the browser does not start, the route cannot run, or more than 10% of the listed pages are `no-reference`. Run the command as `node src/real-run-cli.ts` from `packages/harness`, not through `pnpm`, so that the exit code reaches the caller. Its flags are `--live`, `--list`, `--route`, `--runtime`, `--out`, `--gate`, `--limit`, `--budget`, `--pages-at-once` (proposed default 2), and `--compare-route`.

### Politeness is built in, with no switch to turn it off

- **Identity.** Chrome's own user agent plus the product token `packmein/<version> (+https://github.com/permpress/packmein)`, on the live browser and the route (D83, D84). Robots groups are matched on `packmein`, with no `packmein-harness` token and no caller suffix. `chrome.ts` gains a user agent switch for the live browser; the route sends its own token (C3).
- **Robots.** One `GET /robots.txt` per origin per run, sent with that agent, read per RFC 9309: the group for `packmein`, else `*`, the longest matching rule, `$` and `*`. A 4xx answer means allowed; a 5xx answer or no answer means disallowed. `/robots.txt` itself is always allowed, and its own redirects are followed up to five times. A group named `packmein-harness` does not match. Several groups that match the token are merged; the longest rule wins and `allow` wins a tie; paths are compared after percent-encoding is normalised; at least 500 KiB of the file is read. `Crawl-delay` is honoured; a page whose host asks for more than 60 s is `robots`. `robots.ts` is our own code; no robots package is added.
- **Redirects are checked before they are followed.** Before any browser load, the runner follows the page's redirects itself, one hop at a time, through the same checked connection as the proxy (below), reads no body, and checks robots for the origin of each hop. A disallowed hop makes the page `robots` with no browser load.
- **Rate.** One load at a time per host and at least 10 s between two loads of one host; up to two pages at once across different hosts (`--pages-at-once`, proposed default 2). Each page costs six loads (three references, three captures), plus the route's own subresource loads.
- **No retries.** The three captures are the only attempts. A 401, 403 or 429 on the page's document, or a response that carries a challenge header such as `cf-mitigated: challenge` (status and headers only, no reading of the body), makes the page `blocked` for the run, and the runner does not try again. A `Retry-After` is honoured by skipping.
- **No bypass.** No login, no stored cookies (each browser has a new profile), no clicks on consent or paywall prompts, no proxy rotation, and no user agent other than the one above.
- **Only the page address is checked against robots.** Subresources and frames that the page loads from other hosts follow the page, as in any browser. Whether that is enough is open.

### The live browser needs the public internet, and the offline browser does not

The harness's browser reaches only the sinkhole today (`withIsolatedChrome({ proxyPort })`). Three browsers are involved, and each gets a different policy:

| Browser | Reaches | Policy |
|---|---|---|
| Live reference browser (new) | public internet | Proposed: a SOCKS5 proxy, `public-proxy.ts`, that takes each destination as a name (Chrome sends names, see `sinkhole.ts`) and resolves it itself. It refuses any address that is not public and connects to the address it checked, so a changed answer cannot reach another one |
| Route's own Chrome | public internet | The route's own egress policy, plan 5.6; the runner passes no `--allow-private-network` and cannot weaken it |
| Offline browser for saved files | nothing | The sinkhole with no local origins, unchanged |

The proxy builds a `net.BlockList` from the IANA special-purpose registries. It holds at least loopback, `0.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16` (cloud metadata), `100.64/10`, `192.0.0.0/24`, `198.18.0.0/15`, the documentation ranges, `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255`, `168.63.129.16` (the Azure host service that GitHub's runners use), and IPv6 `::`, `::1`, `::/96`, `64:ff9b::/96`, `2001::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8` and addresses mapped from IPv4. It sets no port policy of its own, because Chrome applies its restricted-port list (D51), and it refuses every SOCKS command except CONNECT. It records refused destinations as a count; a real page asking for one is not a failure. The robots check and redirect check use the same function, never Node's `fetch` directly.

`openLivePage` throws for any failed load and any request beyond the local origins, which suits fixtures and not real pages. This todo adds `real-live.ts`, which uses `watchPage` and `withIsolatedChrome` directly and records failed loads instead of throwing. It keeps one rule: the document itself must load, and no other document may replace it.

`make test` and `make ci` never reach the public internet. The runner exits 64 unless `--live` is given. Its tests use the fixture server through a loopback allow list that only the test code can set: no flag and no environment variable reaches it, and a test shows that. The idea is the sinkhole's `localOrigins`.

### SingleFile is a separate program and a second route

`--compare-route` takes a program the person installed themselves, such as SingleFile's command line, in the same form as the route, and writes its scores under `compare` in the result. It is for local runs only: it is never in `package.json`, the lockfile or `make install`, and H2's workflows do not install or run it, because it starts a browser that has no egress policy of ours. Its licence is copyleft (AGPL). Running it as a separate program that nothing links is the plan's rule. Its source is not read for this todo: ADR 0003 allows reading for ideas, but its safeguards are still proposed.

## Target files

| File | Change |
|---|---|
| `packages/harness/real-pages/pages.json` | (new) at least 120 entries |
| `packages/harness/src/real-pages.ts` | (new) `parsePageList`: addresses, categories, licences, per-host limit |
| `packages/harness/src/robots.ts` | (new) `parseRobots`, `isAllowed`, `fetchRobots` |
| `packages/harness/src/politeness.ts` | (new) `USER_AGENT_TOKEN`, `HostSchedule` (spacing, one at a time) |
| `packages/harness/src/public-proxy.ts` | (new) `startPublicProxy`, `isPublicAddress` |
| `packages/harness/src/sinkhole.ts` | move the SOCKS5 parsing it shares into `socks.ts` (new) |
| `packages/harness/src/chrome.ts` | a user agent switch for `launch` |
| `packages/harness/src/real-live.ts` | (new) one live load, all readings, failed loads recorded |
| `packages/harness/src/real-route.ts` | (new) `runRoute`: spawn without a shell, 60 s limit, allowed environment, kill by folder |
| `packages/harness/src/real-score.ts` | (new) per-capture scores and verdict, page verdict, noise |
| `packages/harness/src/real-result.ts` | (new) the types above, `parseRunResult`, gate arithmetic |
| `packages/harness/src/real-run.ts`, `real-run-cli.ts` | (new) orchestration and the `real-run` command |
| `packages/harness/src/boxes.ts`, `state.ts`, `pixels.ts`, `resources.ts`, `reference.ts` | export the pure parts that read a `PageReport` |
| `packages/harness/src/thresholds.ts` | add `CAPTURE_SUCCESS_SHARE` 0.99, `CAPTURE_LIMIT_MS` 60 000, `PASS_SHARES` for the two gates |
| `packages/harness/package.json` | script `"real-run": "node src/real-run-cli.ts"` |
| `packages/harness/test/real-*.test.ts`, `robots.test.ts`, `public-proxy.test.ts` | (new) |
| `packages/harness/test/fake-route.ts` | (new) a route that copies a fixture's saved file, and misbehaves on request |
| `docs/guides/real-page-runs.md` | (new) how to choose pages, run, read a result and review a page |

## Steps

- [ ] Write `parsePageList` and its tests first. Reject userinfo, parameters named `token`, `key`, `session`, `sid`, `auth`, `code`, `password` or `secret`, hosts that are IP addresses or `localhost`, more than two entries for one host, fewer than 120 entries (a `--limit` run skips this one), and duplicates.
- [ ] Move the SOCKS5 parsing from `sinkhole.ts` to `socks.ts`; keep the sinkhole's tests green.
- [ ] Write `isPublicAddress` and `startPublicProxy`; resolve names in the proxy and connect to the checked address.
- [ ] Write `robots.ts` and `politeness.ts`; test with a fake clock.
- [ ] Export the pure parts of each reader. Write `real-live.ts`: one load gives text, resources, boxes, pixels and state.
- [ ] Write `runRoute`: placeholders per argument, allowed environment, and a limit of 60 s. Each capture has its own folder, used as `TMPDIR` and as the marker for `measured`. On a timeout the runner kills every process whose command line holds that folder, since Chrome starts detached and leaves the route's process group. Remove the folder afterwards.
- [ ] Write the scoring, verdicts, noise and gates in `real-score.ts` and `real-result.ts`.
- [ ] Write the runner: per page, check robots, load the reference, capture, score, check the file offline, delete the files; three rounds; a `--budget` after which unstarted pages are `not-run`.
- [ ] Write the list. Check each address by hand once, in a normal browser, for a paywall or login wall. Record the check date in the pull request, not in the file.
- [ ] Ask the owner for a typed yes before the first live run, with the numbers: about 120 pages, six loads each, 720 loads, no cost, third-party sites (`docs/guidelines/stop-and-ask.md`).
- [ ] Write the guide and update the docs below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A list entry with a password in the address, or a `?token=` parameter | The list is rejected, naming the entry |
| Three entries for one host | The list is rejected |
| Fewer than 100 pages have a verdict | `run.complete` is false and the run is reported as incomplete |
| robots.txt disallows the page for `packmein`, allows `*` | Outcome `robots`; no load of the page |
| robots.txt answers 404; answers 500; times out | Allowed; disallowed; disallowed |
| The page redirects to a host that robots rules disallow | Outcome `robots`; at most the origin is stored |
| The page answers 403 or 429 | Outcome `blocked`; no second attempt |
| The page asks for `http://169.254.169.254/` or `localhost` | The proxy refuses it; the count rises; the page is not failed for it |
| A host name that resolves to a private address, or whose answer changes after the check | Refused; the connection goes to the checked address only |
| The live document fails to load, or another document replaces it | Outcome `no-reference`; not counted against the capture |
| The route runs 61 s | Killed with its processes; `timeout`; counts as a failed attempt |
| The route exits 2 with a file | `partial`; counts as a failed attempt for the 99% gate; fails the page's completeness |
| The route exits 1, or exits 0 with no file | `failed` |
| The saved file makes one request or runs one script when opened | The page is `fail` whatever the other captures did |
| Live against live already fails a threshold | Outcome `noisy`; listed; left out of the pass share |
| Pixel score between 0.95 and 0.99 in the worst capture, none lower | Page `review`; not a pass |
| The reference has no box, or its screenshot is one colour | Outcome `no-reference`, not a pass for every capture |
| One of the three reference loads fails | Outcome `no-reference` |
| Noisy pages are over 20% of the pages that were not removed for other reasons, or fewer than 100 pages have a verdict | `meetsGate` is false and says why |
| A redirect on the way to the page leads to a disallowed origin | Outcome `robots`; no browser load |
| A robots file names a `Crawl-delay` of 120 s | Outcome `robots` |
| An address with shell characters in the route's argument | Passed as one argument; nothing runs |
| The fake route starts a detached child, then hangs | Killed after 60 s with the child, found by its folder |
| The page asks for port 22 (restricted in Chrome) | Chrome refuses it with `ERR_UNSAFE_PORT`; the proxy sees no request (D51) |
| A client sends BIND | Refused |
| `fetchRobots` is told of a host that resolves to a private address | Refused, as the proxy would |
| An environment variable or flag tries to add a loopback port | No effect |
| A fixture whose text holds a unique canary string, and a fake route that prints it | The canary is nowhere in the result file, the error codes or the runner's output; the runner starts the route with `stdio: 'ignore'` and never reads it |
| A hidden field holds `1`, and the correct saved file contains the digit | Not a finding |
| `--live` is missing | Exit 64; no browser starts |
| The time budget ends mid-run | Unstarted pages are `not-run`; the file is still written |
| The route's folder is left behind after a crash | The runner removes its temporary folder on exit, and on the next start |

## Acceptance criteria

- The runner, run with `--live` on the fixture server through the test allow list and a fake route, writes a result that `parseRunResult` accepts, and `make ci` makes no request outside loopback.
- A fake route that copies a correct saved file gives `pass` pages; one that drops text, resources, boxes or pixels gives `fail` for the matching row; one that adds a script or a request gives an unsafe `fail`.
- The result file holds no field outside the schema, and the canary never appears.
- The proxy refuses every range listed above and passes a public address (tested with a resolver that is replaced in the test).
- `docs/guides/real-page-runs.md` says how to run one page locally, how to read a `review` page without storing it, and how to remove a page from the list.
- Not claimed here: any real-page result. That waits for the route and the owner's yes.

## Tests

`node:test`, offline, against `startFixtureServer` and `fake-route.ts`. At least one case for each row of the edge cases table. The robots parser runs the examples of RFC 9309. The proxy's range table has one case per range, each in both IPv4 and IPv6 forms where one exists. The verdict table has one case per row of the verdict rules. The Chrome tests take the `BROWSER_TEST` options from `offline-helpers.ts` and run on Node, as `docs/agents/commands.md` says.

## Verification

```sh
make check
pnpm --filter @packmein/harness exec node --test test/real-pages.test.ts test/robots.test.ts test/public-proxy.test.ts test/real-score.test.ts test/real-run.test.ts
(cd packages/harness && node src/real-run-cli.ts --list real-pages/pages.json; test $? -eq 64)   # no --live: refuses
make ci
```

## Docs to update

`docs/agents/commands.md` (the `real-run` command, its flags and exit codes), `docs/agents/layout.md` (the `real-pages/` folder), `docs/guides/README.md` (the new guide), `docs/todos/ready/README.md`, plan section 9.2, and the plan's section 7.3 with the decisions above once they are confirmed. `AGENTS.md` where its description of the harness changes.

## Risks and open questions

**Risks**

- **Metadata ranges.** C8e widens the metadata refusal to whole ranges (D178), so H1 must not keep its own address table. Import `isPublicAddress` from `@packmein/node` and the real-page runner refuses the same addresses.
- **Size.** The todo is larger than one reviewable pull request (the template says to split size L). Our suggestion, once the Chrome step has todos: split into H1a (list, robots, politeness, public proxy) and H1b (live reader, route, scoring, runner, result). H2 would then depend on H1b.
- **Real pages may not fall quiet.** `watchPage` waits for the page to fall quiet and throws when a frame attaches late; ad-heavy pages may never settle. `real-live.ts` must use a capped quiet rule (a snapshot at load plus a few seconds, 60 s at most) and tolerate late frames, else many pages become `no-reference` for reasons that are not the network.
- **Real pages are not stable.** Scores will move between runs for reasons that are not packmein's. The noise measures show how much, and the thresholds are still proposals.
- **Third-party traffic.** Each run sends about 720 page loads and their subresources from one address to sites that did not ask for them. The user agent and rate limits are the mitigation. D7 defers the legal questions; this is not legal advice.
- **Every run fires ad and analytics requests** at third-party sites, which count as impressions. Prefer pages without ads where the category allows it.
- **The proxy is new network code.** A mistake in `isPublicAddress` would let a page reach a private address from a CI runner. Review it as security code and list its limits in the guide.

**Open questions for the owner**

1. May the runner load real third-party pages from CI at all, given D7? Our reading: yes for the list in this todo, with the conduct rules above.
2. Is a hand-chosen list of 120 pages right, or should half come from a public ranking? Which licences count as "open" for a stored copy?
3. Does a `review` page count as a pass, a fail, or neither in the 60% share? Proposed: it is in the denominator and not a pass, and it is listed.
4. May a `noisy` page leave the 60% share? Proposed: yes, listed, with a limit of 20% of the pages that were not removed for other reasons.
5. Is a page's verdict the middle of three captures, or must all three pass?
6. Is checking robots for the page address enough, or must subresources be checked?
7. Is it right to add a product token to Chrome's user agent? It identifies us, and some sites then serve a different page. Decided 2026-12-05 (D83) for the route: yes, `packmein/<version>`. D84 (2026-12-06): robots are matched on `packmein` and H1 adds no token of its own.
8. Should SingleFile ever run in CI as a separate program, given its AGPL licence? This todo keeps it local.
9. Which time budget and page concurrency are right for CI (proposed: a budget set from the first measured run, two pages at once)?

10. May a reviewer keep a local copy of one page for review? Plan section 7.3 says only addresses and scores are kept, so no flag for it is built until the owner says yes.
11. Should H1 be split before it starts, as the template asks (our suggestion above)?

**Not decided by this todo, and not decidable yet**

- The route's command line, its report path and its egress policy: the Chrome step's todos set them. The adapter above assumes plan section 5.5. Killing by folder also needs the route's Chrome profile to sit under `TMPDIR`, which fails with `--endpoint` or `--profile`; the route must satisfy this, and a test must show it.
- Whether the harness can run its scoring under Bun. `docs/agents/commands.md` says Bun skips the tests that start Chrome. This todo runs the scoring on Node and only the route under Bun.
- A test that proves the live browser resolves no name itself. `chrome.ts` already turns off QUIC and maps every name to nothing, so only the proxy resolves.
- How to read `review` pages without a stored screenshot. Open question 10 is this.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added
