# B12g: Tell AVIF and HEIC from MP4 by the compatible brands of an `ftyp` box

> **Decided 2026-12-06 (D108).** The owner chose 'Yes, small follow-up todo (Recommended)', so the sniffer reads compatible brands with a head longer than 16 bytes.

| Field | Value |
|---|---|
| ID | `B12g` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (row 11 onward, resources); decision D108 |
| Depends on | B12a |
| ADRs | None |
| Branch | `feat/b12g-ftyp-compatible-brands` |
| PR title | `feat(core): tell AVIF and HEIC from MP4 by the compatible brands` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Read an AVIF file whose major brand is `mif1`, and a HEIC file, as what they are. B12a reads any `....ftyp` box that is not `avif` or `avis` as `video/mp4`, so such a file is refused on `img`. After this todo the sniffer looks at the compatible brands in the box and names the image type.

## Context

- [B12a](../done/B12a-media-type-and-hash-in-packer.md), Implementation Record, Open: "An AVIF file with `mif1` as its major brand, and a HEIC file, are read as `video/mp4` ... A compatible-brand scan needs more than 16 bytes."
- `packages/core/src/sniff.ts` reads at most 16 bytes; `packages/core/src/fingerprint.ts` keeps the first 16 bytes while the chunks arrive.
- An `ftyp` box holds a size (4 bytes), `ftyp`, a major brand (4), a minor version (4) and a list of compatible brands (4 each), up to the box size.

## Scope

**In scope:** a longer head in the fingerprint (proposal: 64 bytes, and at most the box size); the brand scan for `avif`, `avis`, `mif1`, `heic`, `heix`, `hevc` and `msf1`; the type each maps to; tests.

**Out of scope:** decoding or validating any image; HEIC support as an embedded type if the plan's list of image types does not include it (decide below); the report listing of refused resources ([B12f](B12f-list-refused-and-empty-resources.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/sniff.ts` | read the compatible brands of an `ftyp` box |
| `packages/core/src/fingerprint.ts` | keep the longer head |
| `packages/core/test/sniff.test.ts`, `pack-resources.test.ts` | cases below |

## Steps

- [ ] Change the head length in `fingerprint.ts` and its tests; a stream shorter than the head still sniffs on what it has.
- [ ] In `sniff.ts`, for an `ftyp` box: if the major brand is `avif` or `avis`, `image/avif`; otherwise if the major brand is `mif1` or `msf1` and a compatible brand is `avif` or `avis`, `image/avif`; if a brand names HEIC, the HEIC type; otherwise `video/mp4`.
- [ ] Decide what HEIC is: browsers other than Safari do not decode it. Proposal: name it `image/heic` and leave it refused on `img` with a detail that names the type, so the report says why. The owner may prefer not to name it.
- [ ] Tests on Node and Bun.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added
