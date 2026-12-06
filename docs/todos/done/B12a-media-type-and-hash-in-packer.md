# B12a: Let the packer find each resource's type and hash from its bytes

> **Decided 2026-12-05 (D60).** The owner chose 'Yes, the packer owns both (Recommended)': the packer, not the route, owns `sha256` and the media type. The note on B8's open question now has its answer.

| Field | Value |
|---|---|
| ID | `B12a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.4, 5.7 and 9.2 (row 11 onward, resources) |
| Depends on | B9c |
| ADRs | None |
| Branch | `feat/b12a-media-type-and-hash` |
| PR title | `feat(core): the packer sniffs each resource's type and hashes its bytes` |
| Size | M planned (about 250 lines of source, 350 of tests); expect L |
| PR | [#78](https://github.com/permpress/packmein/pull/78) |

## Goal

Stop trusting a route for two facts about a resource. The packer reads the type from the first bytes it spools (images, media and fonts; B12e uses the media types) and computes `bytes` and `sha256` while it spools, so every route reports the same values. This closes two owner questions left open in [B8](../done/B8-record-and-report-types.md): where `sha256` comes from, and which side names the media type.

## Context

- [B9c](../done/B9c-spooling-packer.md): `bytes`, `sha256` and `via` come from the resource header only; the serializer takes the allowed types from `RESOURCE_SLOTS` and reads `mediaType` from the record.
- [E8](../../research/capture-engine/skeleton-verification.md): a `video/webm` label was accepted on a poster; SVG and HTML bytes under image types were inert, but media decoders were not fuzzed. A header such as `application/octet-stream` is common for fonts and images, so refusing by header would drop real content.
- Report type `ReportResource` (`bytes`, `sha256`, `via`): what an app uses to store a resource once (plan section 1).
- Harness `resources.ts` finds a resource by the SHA-256 of its bytes, so the report and the measure then agree.
- `packages/core/src/stream.ts` reads chunks into the spool; `pack.ts` builds `ReportResource`.

## Scope

**In scope:** an incremental SHA-256 and a signature sniffer for PNG, JPEG, GIF, WebP, AVIF, the media types (MP4, Ogg, WAV, WebM, MP3) and the font types (WOFF2, WOFF, TTF, OTF) in core; `stream.ts` computes both while it reads; the report and the serializer take the sniffed type; what happens when the header disagrees.

**Out of scope:** the `fonts` option ([B12d](B12d-fonts.md)); fetching ([B12b](B12b-page-fetch-and-images.md)); SVG (no signature is added; SVG stays refused, see [B18](B18-svg-and-mathml.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/sha256.ts` | (new) `createSha256()` with `update` and `digestHex`; no Node or DOM import |
| `packages/core/src/sniff.ts` | (new) `sniffMediaType(head: Uint8Array): string \| undefined` |
| `packages/core/src/stream.ts`, `pack.ts` | hash and size per resource while reading; set the type in the lookup the serializer reads; fill `bytes` and `sha256` in the report |
| `packages/core/src/index.ts` | export `sniffMediaType` and `createSha256` only if a test or another package reads them; otherwise keep them internal (knip) |
| `packages/core/test/sha256.test.ts`, `sniff.test.ts`, `pack-resources.test.ts` | (new, extended) |
| `packages/harness/test/pack-resources.test.ts` | (new) the lying-header PNG, hash equal to `readSavedResources` |
| `docs/agents/layout.md` | name the two modules |

## Rules (proposals)

- The sniffer reads at most 16 bytes. `png` (89 50 4E 47 0D 0A 1A 0A), `jpeg` (FF D8 FF), `gif` (`GIF87a` or `GIF89a`), `webp` (`RIFF....WEBP`) and `avif` (`....ftypavif` or `avis`); media: `mp4` (`....ftyp`), `ogg` (`OggS`), `wav` (`RIFF....WAVE`), `webm` (`1A 45 DF A3`) and `mp3` (`ID3` or an MPEG frame sync); fonts: `woff2` (`wOF2`), `woff` (`wOFF`), `ttf` (`00 01 00 00` or `true`), `otf` (`OTTO`). Types are `font/woff2`, `font/woff`, `font/ttf` and `font/otf`. Anything else is `undefined`.
- The packer ignores `ResourceRecord.mediaType` for the decision and uses the sniffed type. A header that names another family is not an error; the loss detail on a refusal names the sniffed type, or `unknown`.
- A `bytes` or `sha256` in the header that differs from the computed value is handled as B9c handles a differing `bytes` (`stream.ts` marks the resource `failed`, reported `resource-unreadable`); a differing `sha256` is new and gets the same treatment. The report holds the computed values. B9c's tests for header values change to match.
- Hashing is incremental, so a 25 MiB resource is never joined in memory. The implementation is written from the FIPS 180-4 text, tested against known vectors and `node:crypto` in the tests only.

## Steps

- [x] Write `sha256.ts` and its vector tests (empty, `abc`, the million-`a` vector, chunk splits at 1, 63, 64 and 65 bytes).
- [x] Write `sniff.ts` and the signature table with a test per row.
- [x] Change `stream.ts` and `pack.ts`; keep the spool order and the abort rules.
- [x] Update the tests that label bytes by header: `packages/core/test/pack-helpers.ts` labels `sampleBytes` (not PNG) as `image/png`, and `packages/harness/test/hostile-cases-resources.ts` uses every playable type. Give them real signatures or expect `media-type-refused`, and update the tests of header `bytes` and `sha256`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| PNG bytes labelled `application/octet-stream` | Embedded on `img src`; type `image/png` |
| PNG bytes labelled `video/webm` on `video poster` | Accepted as `image/png` (the bytes decide); no label can open another slot |
| SVG or HTML bytes labelled `image/png` | `media-type-refused`, detail `unknown` |
| A resource of 0 bytes | `media-type-refused`; report `bytes: 0` |
| Header `sha256` or `bytes` that differs from the bytes | Resource `failed`; `resource-unreadable` (B9c's rule) |
| A WOFF2 file labelled `application/octet-stream` | Type `font/woff2` |
| One chunk split at every offset of a 64-byte block | Same digest |
| 200 MiB in 800 chunks | Digest equal to an independent one; time recorded in the PR |
| First chunk shorter than the signature | Joined with the next chunk for the sniff, or `unknown` if the resource ends |

## Acceptance criteria

A resource's report entry holds `bytes` and `sha256` computed by the packer, equal to those the harness's `resources` measure finds. A wrong label opens no slot. Existing B9c tests pass with their fixes noted.

## Tests

Core unit tests (at least 25 cases), including the vectors. Harness: one case that packs the `image` fixture's PNG with a lying header and shows the saved file's resource hash equals `readSavedResources`' hash. Planted fault: sniff `RIFF` alone as WebP and show a WAV file taken as an image.

## Verification

```sh
node --test packages/core/test/sha256.test.ts packages/core/test/sniff.test.ts packages/core/test/pack-resources.test.ts
make ci
```

## Docs to update

Plan sections 5.4 and 9.2; B8's open question on `sha256` (note the answer in this todo's record); `docs/agents/layout.md`.

## Risks and open questions

- **Decided (D60):** the packer owns `sha256` and the type, as the plan says: "one packer rewrites, sanitizes, serializes and verifies". The alternative, to keep header values and verify them, is not taken.
- **Speed of a pure SHA-256** on Workers and in a page. Measure on 25 MiB; if it is too slow, use `crypto.subtle.digest` where it exists (not on insecure pages).
- **Signatures are not validation.** A file that starts like a PNG can still be hostile to a decoder; E8 did not fuzz decoders.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### What was built

- `packages/core/src/sha256.ts`: an incremental SHA-256 written from FIPS 180-4, with no Node or DOM import. Its constants were computed from the square and cube roots of the primes, and the tests check them against the standard vectors and `node:crypto`.
- `packages/core/src/sniff.ts`: `sniffMediaType` reads at most 16 bytes and knows the signatures in the todo. `fingerprint.ts` (new, not in the todo) keeps the hash, the count and the first 16 bytes while the chunks arrive, so a signature split across chunks is joined.
- `stream.ts` hashes and counts each kept chunk and, when the stream ends, gives every loaded record the sniffed type, the computed `bytes` and the computed `sha256`. A header `bytes` or `sha256` that differs fails the resource (`resource-unreadable`) and discards its spool. A header hash in upper case counts as equal.
- The report and the serializer read the record, so a wrong label opens no slot. `media-type-refused` now names `unknown` when no signature matched. `core` exports nothing new.
- Tests: 54 new core cases across `sha256`, `sniff` and `pack-resources`, plus one for a chunk that tries to keep its buffer. The 200 MiB check of 800 chunks matches `node:crypto`. One harness case packs the `image` fixture's PNG with a lying label and no hash and shows the report's hash equals the one `readSavedResources` finds. The planted fault (`RIFF` alone as WebP) fails five tests.
- Size: about 290 lines of source and 630 of tests, against 250 and 350 planned.

### Answer to B8's open question

[B8](B8-record-and-report-types.md) asked where `sha256` comes from. The packer computes it (D60), so core carries its own SHA-256, and a route's value is only checked.

### Deviations and additions

- **Header values for resources that were not loaded.** A `blocked`, `failed` or `oversized` header's `bytes` and `sha256` are dropped, because the packer never saw bytes to check them against. An oversized resource that sent chunks reports the bytes counted and no hash. The todo is silent here.
- **A loaded resource refused for its type is not listed in the report**, as in B9c, so the edge row "0 bytes: report `bytes: 0`" holds for the record, which the test reads, and not for `Report.resources`.
- **MPEG frames:** the sync check also needs a valid version, a layer of II or III and a valid bitrate and sample-rate index. Layer I and AAC in ADTS are not taken for audio, and UTF-16 text with a byte order mark is not either (review finding).
- **A chunk is copied without asking its own `constructor`** (`items.ts`). `slice` honoured `Symbol.species`, which let a producer keep the buffer and change it after the hash (review finding, pre-existing code).
- **Harness cases:** the hostile cases that put markup under an image or playable label now expect `media-type-refused`. New cases put markup behind a real signature in every slot, so Chrome still judges it. `sampleBytes` in the core tests starts with a PNG signature.

### Open

- An AVIF file with `mif1` as its major brand, and a HEIC file, are read as `video/mp4`, as the todo's `....ftyp` rule says. They are refused on `img`. A compatible-brand scan needs more than 16 bytes. [B12g](B12g-avif-and-heic-brand-sniffing.md) added it.
- Hashing is pure JavaScript at about 80 to 150 MB/s on a laptop (200 MiB took 1.3 to 3.2 s unloaded). Every loaded resource is hashed, used or not. On Workers it is unmeasured; `crypto.subtle` is the fallback the todo names.
- Fonts have a type but no slot yet; B12d and B11b add the slots.

### Checks

- `pnpm run check-code` passes locally. Core tests: 662 pass. `hostile.test.ts` (all topics), `hostile-fuzz.test.ts` (300 seeds) and the new harness case pass on Node with Chrome 158, run one file at a time.
- `make ci` ran on GitHub's `code` job (Node and Bun); see the PR. The shared local queue was not used.
- Prose was drafted with the `writing` skill and reviewed by the author only (a self-review).

### Later decisions (2026-12-06)

- D106: the owner chose 'Yes, list them (Recommended)'. [B12f](../ready/B12f-list-refused-and-empty-resources.md) lists a refused resource and a resource of 0 bytes in `Report.resources`.
- D107: 'Drop them (Recommended)'. The header values of a blocked, failed or oversized resource stay dropped, as built.
- D108: 'Yes, small follow-up todo (Recommended)'. [B12g](B12g-avif-and-heic-brand-sniffing.md) scans compatible brands with a longer head.
- D109: 'Yes, loud INVALID_INPUT (Recommended)'. B12f refuses a header `sha256` that is not 64 lowercase hexadecimal characters.
- D110: 'Later, with the Workers step (Recommended)'. The speed of `crypto.subtle` against the pure SHA-256 is measured with the Workers step (plan section 8), and no todo is written now.
