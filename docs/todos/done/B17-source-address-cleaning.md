# B17: Remove credentials and token parameters from recorded and retained addresses

> **Decided 2026-12-05 (D56, D57, D64).** D56: the owner chose 'B17 for addresses, B15a for the rest (Recommended)', so this todo takes resolved-link credentials (the user and password that `href` resolution brings in from a base URL), token parameters, and the frame URL. D57: the owner chose 'Leave them out (Recommended)', so `code`, `key` and `state` stay off the list, and a caller may add names with an option (see below). D64: the owner chose 'Accept both (Recommended)', so `address-cleaned` is a new informational loss.

> **Decided 2026-12-06 (D114).** The owner chose 'Leave it to B17 (Recommended)': [C3](../done/C3-cdp-navigate-and-wait.md)'s `navigate` returns `finalUrl` as Chrome reports it, and this todo cleans it where the report is built.

| Field | Value |
|---|---|
| ID | `B17` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4, 5.6 and 9.2 (row 11 onward); decision D27 |
| Depends on | B9c |
| ADRs | None |
| Branch | `feat/b17-source-address-cleaning` |
| PR title | `feat(core): remove credentials and token parameters from recorded and retained addresses` |
| Size | M planned (about 200 lines of source, 350 of tests); expect L |
| PR | — |

## Goal

Meet the one 5.6 rule that no todo owns: "credentials and known token parameters are removed from the recorded source address and retained links". After this todo one cleaning function handles the report's `url`, `finalUrl` and each resource `url`, and every `href` the serializer keeps on `a` and `area`. The report says that something was cleaned and never repeats the value.

## Context

- Plan section 5.6, "Addresses". Section 5.4: `Report.url`, `finalUrl` and `resources[].url`.
- [B9a](../done/B9a-serializer-documents.md): `isKeptLinkAddress` keeps fragments and `http`, `https`, `mailto`, `tel` links; `linkAddress` rewrites fragments inside frames. [B9c](../done/B9c-spooling-packer.md): `PackOptions.url` goes into the report unchanged. The file itself records no source address today.
- [B10](B10-page-walker-and-bundle.md): the walker resolves `href` on `a` and `area` through the saved getter, so records hold absolute addresses that can carry credentials and tokens.
- A frame record's `url` and each resource request are needed unclean by the host to fetch; only what reaches the report or the file is cleaned.
- D27: a loss that follows policy is informational.

## Scope

**In scope:** `cleanAddress` in core; its use in `serialize.ts` (links, and every address a frame record puts in the file) and `pack.ts` (report); the parameter list and the caller's option for more names (D57); the credentials that `href` resolution brings in; a loss code for a cleaned address (D64); planted tokens in the harness.

**Out of scope:** tracking parameters such as `utm_*` (not secrets, not in the plan); secrets in page text; removing links; fragments that are plain ids; the host's own copy of the source address, which it needs to fetch.

## Target files

| File | Change |
|---|---|
| `packages/core/src/address.ts` | (new) `cleanAddress(address): { address: string; removed: string[] } \| undefined`; `undefined` for text that is not an address |
| `packages/core/src/rules.ts` | `TOKEN_PARAMETERS`, the list |
| `packages/core/src/serialize.ts` | clean each kept `href` (including a link resolved against a base that carries a user and password) and each frame `url` that reaches the file; count the removals |
| `packages/core/src/options.ts`, `pack.ts` | (D57) `PackOptions.tokenParameters?: readonly string[]`, extra names to remove, compared like the built-in list; routes pass it through later. The name is ours; adding it to plan 5.3 and 5.5 is for the todo that adds the route option |
| `packages/core/src/pack.ts`, `report.ts`, `losses.ts` | clean `url`, `finalUrl` and each resource `url` in the report; add `'address-cleaned'` to `LOSS_CODES`, classified `false` |
| `packages/core/test/address.test.ts` | (new) |
| `packages/harness/test/hostile-cases.ts`, `hostile-run.ts` | planted credentials and tokens in links and report fields, expected absent from the file and the report |
| `docs/agents/layout.md`, `packages/core/README.md` | document |

## What it does (the list is approved, D57)

- **Credentials.** The `user:password@` part of an `http` or `https` address is removed.
- **Resolved links (D56).** The walker records `href` resolved against the document's base, so a base URL such as `https://user:pw@host/` puts that user and password on every relative link. The serializer cleans each kept `href` after resolution, so the credentials never reach the file. The same function cleans the frame record's `url` wherever the file or the report would hold it; the host keeps its own copy to fetch.
- **Parameters.** A query parameter is removed when its name, compared case-insensitively after percent-decoding, is in `TOKEN_PARAMETERS`: `access_token`, `id_token`, `refresh_token`, `token`, `auth`, `authorization`, `api_key`, `apikey`, `password`, `passwd`, `secret`, `client_secret`, `signature`, `sig`, `x-amz-signature`, `x-amz-credential`, `x-amz-security-token`, `x-goog-signature`, `sessionid`, `session_id`, `sid`, `jsessionid`, `otp`, `reset_token`, `csrf_token`, `xsrf_token`, `_token`. The `code`, `key` and `state` names are too common to remove and stay off the list (D57). A caller who needs them removed adds names with `PackOptions.tokenParameters`; the extra names are matched like the built-in ones, case-insensitively after percent-decoding, and appear in the loss detail by name only.
- **Fragment.** A fragment that reads as a parameter list holding a listed name (an OAuth implicit-flow reply, `#access_token=...`) is removed whole.
- **Path parameters.** `;jsessionid=...` in a path segment is removed.
- **Report.** The loss `address-cleaned` names parameter names and counts, never values: `access_token (2), userinfo (1)`.
- **Failure.** Text that is not an address is left to the existing rules for links and omitted from the report field.
- **Implementation.** String-level: `tsconfig.base.json` sets `lib` to `es2024` only, so core has no `URL`. The parser splits at the first `#`, then the first `?`; the authority runs from `//` to the next `/`, `?` or `#`; userinfo is everything before the last `@` in it. Brackets of an IPv6 host are not validated. A string with no `scheme:` is not an address, and `cleanAddress` returns `undefined`.

## Steps

- [x] Research the list: RFC 6749 and 6750 names, AWS Signature Version 4 query names, Google Cloud signed URLs, Azure shared access signatures, Rails, Django, ASP.NET. Record sources in the PR, and drop names with no source. Read lists from copyleft projects for ideas only (ADR 0003), and write our own.
- [x] Write `cleanAddress` and the list as data; test each member and the near misses.
- [x] Apply it in the serializer and the packer. `finalUrl` from C3's `navigate` reaches the report uncleaned (D114), so clean it where the report takes it.
- [x] Add planted tokens to the harness; show them absent from files and reports.
- [x] Update docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `https://user:pw@example.com/a` | `https://example.com/a` |
| A page whose base is `https://user:pw@host/` with `<a href="x">` (D56) | The kept link is `https://host/x` |
| `...?code=1&state=2&key=3` with no extra names (D57) | Unchanged |
| The same with `tokenParameters: ['code', 'KEY']` | `code` and `key` removed, `state` kept; the loss names `code (1), key (1)` |
| `tokenParameters` holding a non-string, an empty string or 1,000 names | `INVALID_INPUT` naming the option |
| A frame record whose `url` has a token | The file and the report hold the cleaned address; the host's own copy is not touched |
| `https://example.com/?a=1&access_token=x&b=2` | `https://example.com/?a=1&b=2` |
| `...?ACCESS_TOKEN=x` and `...?%61ccess_token=x` | Both removed |
| `...?token=a&token=b` | Both removed |
| `...?only_token=1` or `...?tokens=1` | Kept (not an exact name) |
| `https://example.com/#access_token=x&state=y` | `https://example.com/` |
| `https://example.com/#section-2` | Unchanged |
| `https://example.com/a;jsessionid=ABC?x=1` | `https://example.com/a?x=1` |
| `mailto:a@example.com?subject=Hi` | Unchanged |
| `not an address` | `undefined`; the serializer's existing rules decide (relative links are already dropped) |
| A link whose only query is a token | `https://example.com/a`, no trailing `?` |
| A `Report.url` with credentials | Cleaned; `address-cleaned` in `losses`; status stays `complete` |
| A cleaned address whose value would appear in the loss detail | Never; names only |

## Acceptance criteria

No planted credential or token string appears in any file or report of the new tests. The loss lists names and counts only. `make ci` passes.

## Tests

Core cases for each list member, each shape of fragment and each row above (at least 45). Harness: planted tokens in link `href`s, in `PackOptions.url` and in resource urls, with the static scan and a check on the report text. The harness measures do not move: no text, resource, box, pixel or state score depends on a link's query, and the todo says so. Planted fault: remove `x-amz-signature` from the list and show its case fail.

## Verification

```sh
node --test packages/core/test/address.test.ts
make ci
```

## Docs to update

Plan sections 5.4 and 5.6 (name the list), `docs/agents/layout.md`, `packages/core/README.md`.

## Risks and open questions

- **Decided (D57):** the list is approved, and `code`, `key` and `state` stay off it. Callers may add names with an option.
- **A cleaned link may stop working**, for example a signed download. The plan accepts it; the report says so by name.
- **Loss code: decided (D64).** D32's `-by-policy` codes cover dropped elements and attributes, not cleaned addresses, so `address-cleaned` is a new informational code (`LOSS_DROPS_CONTENT` lists it as `false`).
- **Not decided:** whether the host's source address in the Chrome step is cleaned before it is stored by an app.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- `packages/core/src/address.ts`: `cleanAddress` for text with a scheme, `cleanReference` for text that may be relative, and `tokenNames` for the caller's extra names. They work on the text, because core has no `URL`. None is exported from the package.
- Credentials: the user and password of an `http`, `https`, `ws`, `wss` or `ftp` address come out. The last `@` of the authority ends the userinfo, and `\` ends the authority like `/`.
- Parameters: `pack` removes a query or path parameter (`;jsessionid=...`) whose name is on `TOKEN_PARAMETERS` in `rules.ts` (the 27 names of D57) or in `PackOptions.tokenParameters`. A fragment is removed whole when it is a parameter list or a route (`#/cb?access_token=x`) that holds a listed name. Names match in lower case, after percent-decoding, `+` decodes to a space, a space or `.` reads as `_`, and a trailing `[...]` is cut, as PHP and Rails read them.
- Serializer: each kept `a` and `area` link is cleaned, and so is a bare fragment link. The handle in a `resource-unreadable` detail is cleaned too. `SerializeContext` takes optional `tokenNames` and `log`, so `pack` and the serializer note removals in one log.
- Packer: `url`, `finalUrl` (D114) and each resource `url` are cleaned in the report. A `url` or `finalUrl` that is not a string, or a bad `tokenParameters`, is `INVALID_INPUT` before any byte is written. A `url` or `finalUrl` that is not an address is left out of the report.
- Loss: `address-cleaned` is in `LOSS_CODES` and `LOSS_DROPS_CONTENT` as `false` (D64). Its detail lists names and counts, never values: `access_token (2), userinfo (1)`.
- Tests: `address.test.ts` (89 cases, two for each listed name), `pack-address.test.ts` (15), and the topic `address secrets` in the hostile cases (4 cases, new `absentFromReport` check on the report's JSON). `pack.test.ts` lists `address-cleaned` as informational.
- Planted fault: with `x-amz-signature` out of the list, 3 tests fail.
- The injected bundle is regenerated in its own commits. No changeset (D23).

### Sources of the list

RFC 6749 and 6750 gave `access_token`, `refresh_token`, `client_secret` and `password`, and OpenID Connect gave `id_token`. Cloud signing gave `x-amz-*` (AWS Signature Version 4), `x-goog-signature` (Google Cloud) and `sig` (Azure). Sessions and forms gave `jsessionid` (Java servlets) and `_token`, `csrf_token`, `xsrf_token` (Laravel). The other names are common generic ones with no single source. Nothing was copied from a copyleft list (ADR 0003). The list comes from memory of these documents; none was fetched again.

### Deviations and additions

- **Schemes.** The todo says `http` or `https`. `ws`, `wss` and `ftp` are cleaned too, because plan 5.6 says credentials are removed from the recorded address without naming a scheme (review finding).
- **Relative text.** The todo says text that is not an address is `undefined`. That holds for `url` and `finalUrl`. The host supplies a resource `url` and a handle, and either may be relative and still hold a token. So both are cleaned as relative references (review finding).
- **Frame `url`.** No record's frame `url` reaches the file or the report today (the serializer writes a frame as `srcdoc`), so nothing needed cleaning there. A test shows only that a link inside a child frame is cleaned.
- **Name length.** A caller's name is at most 40 characters and the list at most 100 names, because the loss list shortens names at 40.
- **Shared log.** `SerializeContext.log` is new. `pack` reads its losses from that log, not from `serialized.losses`.
- **Harness.** The cases use a new `absentFromReport` field. `hostile-run.ts` is unchanged, and the todo's "static scan" is the existing `absent` check on the file's bytes.

### Open

- A token inside a nested address in a query value (`?next=/cb?access_token=x`) stays.
- The password of an address that does not parse (`https://user:p#w@host/`) stays.
- A dot segment with a path parameter (`/a/..;token=x`) loses the parameter and so changes meaning.
- Names such as `authenticity_token`, `csrfmiddlewaretoken` and `PHPSESSID` are not on the list.
- Error messages for stream faults still repeat a raw resource handle.
- No Chrome test uses a real `<base href="https://user:pw@host/">`: the walker resolves `href`, and the cases feed resolved links.
- Undecided: should an app clean the host's source address before storing it?

### Reviews

- Opus, first round, on `address.ts` and its use. Fixed: hash-route fragments, bare fragment links, relative resource addresses and handles, `ws` and `ftp`, early `url` validation, PHP and Rails name spellings, path parameters after a backslash, name length.
- Opus, second round, independent, on the whole diff. Fixed: the public `cleanAddress` took a name set that replaced the built-in list (no longer exported), `+` and bad percent escapes in names, the order of losses, README facts.
- Readability: a fresh Opus reader with the diff and the skill. Fixes are in their own commit.
- Prose: drafted with the writing skill and reviewed by a fresh subagent with `writing-review` (see the pull request).

### Checks

- `pnpm run check-code` passes. Core and browser suites in full on Node (1,066) and Bun. `hostile-topics-3.test.ts` (with the new topic) passed alone on Node with Chrome 158. No other Chrome file was touched. GitHub's checks are the gate.
- Answered 2026-12-07 (D176): [B17a](../ready/B17a-address-cleaning-follow-ups.md) takes the four names, nested addresses, stream-fault handles and the base URL Chrome test.
