# B12g: Tell AVIF and HEIC from MP4 by the compatible brands of an `ftyp` box

> **Decided 2026-12-06 (D108).** The owner chose 'Yes, small follow-up todo (Recommended)', so the sniffer reads compatible brands with a head longer than 16 bytes.

| Field | Value |
|---|---|
| ID | `B12g` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (row 11 onward, resources); decision D108 |
| Depends on | B12a |
| ADRs | None |
| Branch | `feat/b12g-brand-sniffing` |
| PR title | `feat(core): tell AVIF and HEIC from MP4 by the compatible brands` |
| Size | S (under 200 changed lines) |
| PR | [#89](https://github.com/permpress/packmein/pull/89) |

## Goal

Read an AVIF file whose major brand is `mif1`, and a HEIC file, as what they are. B12a reads any `....ftyp` box that is not `avif` or `avis` as `video/mp4`, so such a file is refused on `img`. After this todo the sniffer looks at the compatible brands in the box and names the image type.

## Context

- [B12a](B12a-media-type-and-hash-in-packer.md), Implementation Record, Open: "An AVIF file with `mif1` as its major brand, and a HEIC file, are read as `video/mp4` ... A compatible-brand scan needs more than 16 bytes."
- `packages/core/src/sniff.ts` reads at most 16 bytes; `packages/core/src/fingerprint.ts` keeps the first 16 bytes while the chunks arrive.
- An `ftyp` box holds a size (4 bytes), `ftyp`, a major brand (4), a minor version (4) and a list of compatible brands (4 each), up to the box size.

## Scope

**In scope:** a longer head in the fingerprint (proposal: 64 bytes, and at most the box size); the brand scan for `avif`, `avis`, `mif1`, `heic`, `heix`, `hevc` and `msf1`; the type each maps to; tests.

**Out of scope:** decoding or validating any image; HEIC support as an embedded type if the plan's list of image types does not include it (decide below); the report listing of refused resources ([B12f](../ready/B12f-list-refused-and-empty-resources.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/sniff.ts` | read the compatible brands of an `ftyp` box |
| `packages/core/src/fingerprint.ts` | keep the longer head |
| `packages/core/test/sniff.test.ts`, `pack-resources.test.ts` | cases below |

## Steps

- [x] Change the head length in `fingerprint.ts` and its tests; a stream shorter than the head still sniffs on what it has.
- [x] In `sniff.ts`, for an `ftyp` box: if the major brand is `avif` or `avis`, `image/avif`; otherwise if the major brand is `mif1` or `msf1` and a compatible brand is `avif` or `avis`, `image/avif`; if a brand names HEIC, the HEIC type; otherwise `video/mp4`.
- [x] Decide what HEIC is: browsers other than Safari do not decode it. Proposal: name it `image/heic` and leave it refused on `img` with a detail that names the type, so the report says why. The owner may prefer not to name it.
- [x] Tests on Node and Bun.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `ftyp` with major brand `avif` | `image/avif`, as before |
| Major brand `mif1`, compatible brands include `avif` | `image/avif` |
| Major brand `mif1`, compatible brands `heic` only | The HEIC type; refused on `img` with that type in the detail |
| Major brand `isom`, compatible brands `isom`, `mp42` | `video/mp4`, as before |
| A box size shorter than 16 or past the head | Read what the head holds; no read past the end; `video/mp4` if no image brand shows |
| The head split across chunks | Same result as one chunk |
| A brand list with a hostile size (0, 1, 4 GiB) | No loop past the head; no throw |

## Acceptance criteria

A `mif1` AVIF embeds on `img`. A HEIC file is named and refused with a clear detail. No MP4 changes type.

## Tests

Core unit tests, at least 8 cases including the table. Planted fault: ignore the compatible brands and show the `mif1` AVIF test fail.

## Verification

```sh
node --test packages/core/test/sniff.test.ts packages/core/test/pack-resources.test.ts
make ci
```

## Docs to update

The B12a record's open note (point to this todo), plan section 5.4 if it lists the types.

## Risks and open questions

- **HEIC.** Whether to name `image/heic` at all, or leave it as MP4.
- **Head length.** 64 bytes is a proposal; a box with many brands may be longer, and the scan stops at the head.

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

- `packages/core/src/iso-brands.ts` (new): `sniffIsoMediaType` reads the brands of an `ftyp` box. A major brand of `avif` or `avis` gives `image/avif`. A major brand of `mif1`, `msf1`, `heic`, `heix` or `hevc` is judged by the brand list: `avif` or `avis` gives `image/avif`, a HEIC brand gives `image/heic`. Any other box is `video/mp4`.
- `sniff.ts`: the head is 64 bytes (`SNIFF_BYTES`). `sniffMediaType` cuts a longer input to the head and checks the `ftyp` box before the other signatures. `fingerprint.ts` needed no change, because it keeps `SNIFF_BYTES` bytes.
- `image/heic` is in no slot, so `img` refuses it and the `media-type-refused` detail names it. Nothing else was added to the allowed types, as the todo proposed.
- Tests: new cases in `sniff.test.ts` (one per brand case, plus the hostile ones) and 6 in `pack-resources.test.ts`. They cover every brand case, every head length, box sizes 0, 1, 2, 15 and 4 GiB, a brand at the end of the head and one past it, chunk sizes 1 to 1000, views and Buffers. Ignoring the compatible brands fails 15 tests.

### Deviations

- A box size is trusted only from 16 up to the head length. Otherwise the head decides, as the todo's table says. A size of 1 (64-bit size) is treated the same way, and its other layout is not read.
- The `ftyp` check now comes before the other signatures. A box whose size bytes spell `OggS` or a font tag stays `video/mp4`. The reverse also holds: a JPEG or WebP that has `ftyp` at bytes 4 to 7 is read as an ISO file, and is then refused.
- A `avif` or `avis` brand in the list of an `isom` file does not change its type: only an image major brand does.
- Branch `feat/b12g-brand-sniffing`, not the name in the header.
- No changeset (D23).

### Open

- A brand after the first 64 bytes is not seen. A box with more than twelve compatible brands may hide an `avif` brand.
- A HEIC file is named but never embedded. Whether `image/heic` should ever be an allowed type is the owner's call.

### Checks

- `pnpm run check-code` passes locally. Core tests: 721 pass on Node. The sniff and pack-resources tests pass on Bun.
- Two reviews by Opus and one readability review ran; their fixes are in separate commits.
- GitHub's `code` job ran `make ci` on the PR.

- **Decided 2026-12-07 (D147):** the owner chose 'No, no, enough (Recommended)'. `image/heic` stays not embeddable, only the major brand counts (an `avif` listed in an `isom` or `mp42` box stays MP4), and a 64-byte head is enough.
