# @packmein/core

`@packmein/core` holds the types, error codes and first engine steps that packmein builds on: capture records, options, the report, hooks, size limits, a serializer for one frame and a packer. Installing it will not let you save a web page, and no other packmein package can do that yet.

[packmein](https://github.com/permpress/packmein) is meant to save a web page, as rendered, into a single HTML file you can read offline. As of December 2026, its engine is at an early start, and anything here may change.

## The package exports types, limits and an error class

The types describe the records a capture route emits (nodes, styles, element state, frames and resources, with bytes only in chunks), the `CaptureOptions` a caller passes, the `Report` a capture returns and the hooks a host supplies. `RECORD_LIMITS` holds the size limits, `boundsViolation(item)` says why an item breaks them, `OPTION_DEFAULTS` holds the option defaults that the plan states, and `LOSS_CODES` lists the loss codes in use, and `GETTERS_SOURCES` and `REPORT_FLAGS` name the values of the report's optional `getters` and `flags` fields, which a route that reads a live page sets (`early`, `isolated`, `late-unflagged` or `late-flagged`, and `frame-unavailable`). A walk that read closed shadow roots reports `shadowRoots: 'tracked'`, which means that the lookup was there, not that it found every closed root: it misses roots that the HTML parser makes from `<template shadowrootmode="closed">`, roots made by `setHTMLUnsafe`, roots made by cloning a host with a clonable root, roots made through an `iframe`'s realm and roots made before a late injection. Suspect getters make it `open-only`. A late capture carries the informational loss `getters-unverified` and is `complete` unless a getter is flagged with `getters-replaced`. A route that stopped waiting for a page adds the loss `wait-timed-out`, which drops content, so the file is `partial`. A route that runs with cookies off adds the informational loss `storage-disabled`, because page storage, the Cache API and service workers are unavailable. The file stays `complete`. A route that runs with `allowPrivateNetwork` adds the informational loss `private-network-allowed`, so that a saved file's report shows that the network policy was off. The file stays `complete`. The limits are provisional. `AbortSignalLike` stands in for `AbortSignal`, which core's compiler settings do not declare, so core imports no browser or Node interface.

A `captureFrame` hook receives a frozen `FrameRequest` with the frame's `frame` id, `url` and `firstFreeFrame`. Two fields give its identity: `parent`, the frame that holds the `iframe`, and `index`, its place among that frame's `iframe` elements in walk order, from 0. The walker counts both, so neither comes from the page or from a hook's records.

```ts
import { boundsViolation, RECORD_LIMITS } from '@packmein/core'

const chunk = {
  kind: 'chunk',
  handle: 'r1',
  index: 0,
  data: new Uint8Array(RECORD_LIMITS.chunkBytes + 1),
  last: true,
} as const
console.log(boundsViolation(chunk)) // 'chunk 0 of resource "r1" holds 262145 bytes, over 262144'
```

The error class and its codes:

```ts
import { ERROR_CODES, type ErrorCode, PackmeinError } from '@packmein/core'

const error = new PackmeinError('ABORTED', 'the capture was cancelled')
const code: ErrorCode = error.code // 'ABORTED'
console.log(ERROR_CODES.includes(code)) // true
```

## The serializer turns one frame of records into a document skeleton

`serializeFrame(frame, ops, context)` writes the HTML of one frame and the tree a correct parser must read from it. It drops scripts, event handlers, remote addresses and form state, and reports each loss. It writes each stylesheet record as a `style` element (see the next section). A drop that policy requires (a script, an event handler, `link`, `base`, a refresh `meta`, `ping`, a page's own `srcdoc`, a presentation attribute such as `fill` or `filter` whose value holds `url(` or other CSS that the offline scan reads, or a resource handle, on an HTML element) reports `element-dropped-by-policy` or `attribute-dropped-by-policy`. A drop of page content reports `element-dropped`, `attribute-dropped`, `reference-dropped` or another content code, and `pack` then marks the report `partial`. A kept attribute value or text node with a control character (NUL, form feed and the like, but not tab, line feed or carriage return) gets U+FFFD in its place and a `control-character-replaced` loss. A report with only policy, style, repair, `address-cleaned` or `control-character-replaced` losses stays `complete`. Until the serializer writes element state, `state-dropped` counts as content. A page with one removed secret or typed value is therefore `partial`. A resource it keeps becomes a `data:` address that holds a random token, which a later step replaces with the resource's base64. A host with a shadow root gets an open declarative `template`, even when the page's root was closed. An `iframe` whose child frame is in `context.frames` becomes a sandboxed `srcdoc` frame that holds the child's own document, down to `context.frameDepth` levels. The `src` of such a captured frame is no loss: the document in `srcdoc` replaces that one address. Any other `iframe` gets an empty document and a `frame-unreadable` loss, and `reference-dropped` for its `src`. The page walker, not the serializer, adds `frame-over-limit` for a same-origin frame that broke a record limit, and the serializer then adds `frame-unreadable`. A fragment link inside a frame becomes `about:srcdoc#id`. The serializer writes nesting that HTML cannot express as recorded, and `pack` repairs three classes of it (see the packer below); a verifier rejects the rest. `chooseTokenPrefix` draws the random prefix of the tokens, and `createTokenCounter` numbers them.

The serializer removes secrets from markup for every capture route (plan 5.6) and notes each removal as `state-dropped`, named by element or attribute and never by value.

- An `input` of type `hidden`, and a `meta` named `csrf-token`, `csrf-param` or `_csrf`, are removed whole.
- An `input` loses its `value` when its type is `password` or `file`, when its `autocomplete` holds `one-time-code` or a token starting `cc-`, or when its name is a framework's forgery field: `authenticity_token`, `csrfmiddlewaretoken`, `_token`, `__RequestVerificationToken`, `_csrf`, `csrf_token` or `_xsrf`.
- A `textarea` with one of those signals loses its text, and a `select` with one loses `selected` on its options.
- A `data-*` attribute is removed when a hyphen-separated word of its name is `token`, `csrf`, `xsrf`, `secret`, `password`, `passwd`, `auth`, `apikey`, `credential` or `session`. The two words `api` and `key` together also match.

Typed text is kept only when `SerializeContext.formText` is `true`; `pack` passes `options.formText === true`. Three things count as typed text: the `value` of an `input` of any type but `checkbox`, `radio`, `button`, `submit`, `reset` and `image`; the text of a `textarea`; and the text of an element whose `contenteditable` is empty, `true` or `plaintext-only`. A descendant with `contenteditable="false"` ends the last. `isSecretField` and `isTypedText` are exported for the walker.

## The CSS rewriter turns the references of a sheet into handles

`rewriteCss(css, { baseUrl, handleFor })` reads one sheet with the `css-tree` tokenizer and returns `segments`: text, and `{ resource, context }` where `handleFor` gave a handle for a `url()` (`context` is `font` inside an `@font-face` `src` and `image` elsewhere). Every other address that could load is replaced by `url("data:image/png;base64,iVBORw0KGgo=")`, which loads nothing and keeps the declaration valid: a `url()` with no handle, an escaped `u\72l(`, a bad url, `image-set()`, `cross-fade()` and `src()`. `@import`, `@namespace`, `@charset` and legacy loaders (`expression()`, `behavior`, `-moz-binding`) are removed, every `<` outside a comment becomes the escape `\3c ` (followed by an empty comment when it stands alone, so that nothing joins it), a `<!--` between rules and a comment that holds a `<` become an empty comment, a removed stray `expression()` leaves an empty group, and a string, comment or group that the text leaves open is closed. `handleFor` may return `'omit'` for one entry of a font `src` list. `neutralized` lists what was replaced or removed. A sheet over `RECORD_LIMITS.textLength` before or after the rewrite is refused with `INVALID_INPUT`; the neutral address is longer than a short `url()`, so a sheet of some 300 KB that is dense with unresolved references grows past the limit when rewritten and is refused, and rewriting the output again changes nothing. `rewriteSegments(segments)` does the same for a sheet that already holds handles, and counts each as one valid `url()`. The serializer calls `rewriteSegments` for each stylesheet record.

`matchTrees` accepts a `style` element or attribute only when `cssViolation(text)` (internal, in `src/css-check.ts`) finds nothing wrong. Otherwise it reports a `violation` whose detail starts with `css-violation`. The check reads the text by token on its own reader and decodes escapes first. It refuses `<`, NUL, `@import`, `@namespace`, `@charset`, `image-set()`, `src()`, `cross-fade()`, `image()`, `expression()`, a `behavior` or `-moz-binding` property, text it cannot read to the end, and text over `RECORD_LIMITS.textLength`. A `url()` passes only as a fragment (`url(#id)` in any spelling, but not inside `@font-face`) or as `url("data:<allowed type>;base64,<payload>")` in double quotes.

## The serializer writes each stylesheet record as a `style` element

A record whose `owner` is a `style` element is written where that element stands, with the record's text in place of the page's own. A record whose owner is a `link` is written where the dropped `link` stood, and the `link` keeps its policy loss. A record with no owner (an adopted sheet) is the last child of `body`, or of the shadow root's `template` when its `scope` names one. Records of one owner or scope keep their stream order, which is the cascade order. A `style` element with no record is dropped with `style-dropped`. So is a record that no written element or scope takes: one in a foreign namespace, on a host that cannot hold a shadow root, or under a parent that a parser or the verifier would not keep it in.

The text goes through `rewriteSegments`. These rules then apply.

- **Handles.** Each handle becomes `url("data:<type>;base64,<token>")` when the resource is loaded and its type fits the handle's context (`CSS_RESOURCE_SLOTS`). A resource that fails or does not fit becomes the neutral value, with the `resource-unreadable` or `media-type-refused` loss. A handle that stands where its context does not fit, such as a font in a `background`, is neutralized by the rewriter and reported as `style-dropped`.
- **Dropped constructs.** An `@import`, `@namespace`, `@charset` or legacy loader is `style-dropped`. A `url()` that the rewriter cannot supply is `reference-dropped`, which makes the file `partial`.
- **Fonts.** The `fonts` option (`'embed'` by default, read by `pack`) decides what happens to the `@font-face` rules. `embed` keeps them. `local` removes each font handle and its `format()` from a `src`, and a rule left with no source, and notes `font-omitted`. `omit` removes every `@font-face` rule, wherever it stands, and notes `font-omitted`. The code is informational, so the file stays `complete`. In every mode, a rule from a sheet of a shadow root is moved to the document, because no engine uses a font that only a shadow root declares (E1). `splitFontFaces` (`src/font-faces.ts`) finds the rules on the tokens, so a comment or a string that spells `@font-face` is left alone, and it takes the `@media`, `@supports` and `@container` rules around a font rule along with it (an `@layer` block stays where it is, because moving it would change the order of the layers). The moved rules go into one `style` of their own that is written before the first document sheet of the frame, or after the head scaffold when there is none. In CSS Fonts the later of two rules with one family and descriptors wins, and the live page applied no shadow rule, so a document rule must come later and win. No sheet is appended to, so a sheet that ends inside a rule prelude is left as it was copied and the moved rules cannot become its block. A rule that a document sheet with no `media` already holds word for word is not moved. A rule from a sheet with a `media` condition is moved inside the same `@media`. The loss `font-timeline-untrusted` is informational, like `font-omitted`: the browser package notes it when every font was fetched because the page's timeline could not be trusted.
- **Media.** A `media` condition that holds anything but letters, digits, spaces and `,():./-` drops its whole record with `style-dropped`, so a sheet is never written without its condition.
- **Text.** Before the rewriter reads the text, each control character becomes a space, so that it cannot join the name after it, and the packer records `control-character-replaced`. Line breaks (CR, CRLF and form feed) are written as newlines. An empty sheet is written as nothing.
- **Size.** A sheet that would pass `RECORD_LIMITS.textLength` once its handles are written is dropped with `style-dropped`, before any handle takes a token. One that the rewriter grows past the limit with escapes is refused with `INVALID_INPUT`.
- **Placement.** A sheet is not written under `colgroup`, `select`, `optgroup`, `option` or `html`, where a parser would move it.
- **Escaping.** The text of a `style` element is written without HTML escapes, because a parser reads it as it stands. The rewriter writes every `<` as a CSS escape, and the serializer refuses any `<` that remains.

When `pack` repairs the nesting of a frame that holds a `style` element, the `nesting-repaired` detail ends with "style rules may no longer match".

## The serializer writes `style` attributes through the same rewriter

A `style` attribute value is a string or `{ css: CssSegment[] }`, text and handles as in a stylesheet record. No other attribute takes the `{ css }` form: a record that gives it to another name is refused with `INVALID_INPUT`. The text goes through `rewriteSegments` as a list of declarations. A legacy loader that starts the text or follows a `;` is removed, as it is inside a rule, and so is an `@import`. A relative or remote `url()` becomes the neutral value with `reference-dropped`. A handle becomes `url("data:<type>;base64,<token>")`, which the attribute writer escapes as `url(&quot;...&quot;)`; the packer's anchor accepts that ending. An empty value is left out with no loss. A lone `{ resource }` value is dropped with `style-dropped`. Text is also dropped with `style-dropped` when it grows past `RECORD_LIMITS.textLength` once rewritten or once its handles are written. The same applies when the CSS check refuses it after the rewrite: the rewriter does not remove a loader that follows a `}`, but the check refuses it. A repair that would split an element whose `style` holds a token is refused: both halves would carry the token, and a token may stand once.

## The packer writes output only after a verifier has approved its skeleton

`pack(items, setup)` takes a stream of capture items and writes a file to `setup.sink`. It sends the bytes of each resource to a spool (`memorySpool()` unless `setup.spool` says otherwise) and keeps only counts. It then serializes the top frame as a skeleton in which each resource is a random token inside a `data:` address. The packer checks that every token appears once, directly after `data:<media type>;base64,` and before a double quote or `&`, and that the token prefix appears nowhere else. Your `setup.verify` function judges the skeleton, and a refusal, an error or a malformed answer rejects the call with `UNSAFE_OUTPUT` before the sink gets a byte. If the verifier reads a difference that falls in one of three classes, the packer repairs the intended tree one node at a time, writes it again and asks the verifier again. The classes are a `p` that a block closes (the `p` is split), a table part outside its parent (a `tr` in a `table` gets a `tbody`, a `td` or `th` outside a `tr` gets a `tr`), and an element inside its own kind (`a`, `form`, `button`, headings, `li`, `dd`, `dt`, `option`, `rt`: the parent is split around it, or the node becomes a `span`, which drops its `href`). Each repaired frame adds one `nesting-repaired` loss. A call makes at most 60 repairs. The packer refuses every other difference, and every page whose repairs never reach an exact match, with the verifier's own reason and path. Only then does the packer write the skeleton to the sink in pieces of at most 350 KB, with each token replaced by the base64 of its resource.

```ts
import { memorySpool, pack } from '@packmein/core'

const report = await pack(items, {
  verify,
  sink,
  route: 'page',
  version: '0.1.0',
  spool: memorySpool(),
})
console.log(report.status, report.resources.length)
```

A call rejects with `INVALID_INPUT` for a stream that breaks the order, a limit or a record shape, and with `ABORTED` once `options.signal` has aborted. The `spool` always gets its `release()`. If the sink fails or the call aborts after writing began, the sink holds an incomplete file, and the caller discards it. A resource over `options.limits.resourceBytes` (25 MiB unless you set it) is left out as `oversized`. `options.limits.totalBytes` (200 MiB unless you set it) bounds the raw bytes that the file embeds, a resource used twice counted twice; a file that would embed more rejects the call with `INVALID_INPUT`. A loaded resource that nothing uses is discarded and does not count. Nothing bounds the spool but `resourceBytes` and a ceiling of 100,000 frames, resources and chunks (about 24 GiB), so a host that spools in memory must bound it itself: the core has no `limits.spoolBytes`, and `totalBytes` does not cap the spool. Both defaults are provisional until real pages are measured, and setting one limit leaves the other at its default. The report is `partial` when a resource is not embedded or a loss drops content, and `complete` when every loss is one that `LOSS_DROPS_CONTENT` marks as dropping no content: `style-dropped`, `element-dropped-by-policy`, `attribute-dropped-by-policy`, `control-character-replaced`, `getters-unverified`, `quirks-mode-changed` and `nesting-repaired`. `state-dropped` counts as content until state is written (D33). The table classifies every loss code, and a code outside it counts as dropping content. The packer takes no verifier of its own: a browser verifier comes in a later package, and a spool on disk or in object storage is the host's to write.

## Addresses lose credentials and token parameters before they are kept

`cleanAddress` (internal, in `src/address.ts`) takes the user and password out of an `http`, `https`, `ws`, `wss` or `ftp` address. It also removes each query or path parameter (`;jsessionid=...`) whose name is on the token list. A fragment that holds a listed name goes whole, whether it is a parameter list (`#access_token=...`) or a route (`#/callback?access_token=...`). Names are compared in lower case after percent-decoding, and the spellings that PHP and Rails fold onto them match too (`access.token`, `access+token`, `token[]`). It returns the new address and the names it removed, never their values. A resource address or a bare fragment link may have no scheme. It is cleaned the same way. The built-in list has 27 names (`TOKEN_PARAMETERS` in `src/rules.ts`) and leaves out `code`, `key` and `state`, which are too common. The serializer cleans each kept `a` and `area` link. `pack` cleans `PackOptions.url`, `finalUrl`, each resource address in the report, and the handle that a `resource-unreadable` loss repeats. A `url` or `finalUrl` that is not a string is `INVALID_INPUT`. A string that does not parse as an address is left out of the report. `PackOptions.tokenParameters` adds names (at most 100, each 1 to 40 characters); anything else is `INVALID_INPUT`. Every removal adds to one informational loss, `address-cleaned`, with a detail such as `access_token (2), userinfo (1)`, and the file stays `complete`. A cleaned link may stop working, for example a signed download. Known gaps: a token inside a nested address in a query value (`?next=/cb?access_token=x`) stays, and so does the password of an address that does not parse (`https://user:p#w@host/`).

## Only Node and Bun have been tested

The package requires Node 24 or later. Its source is tested on Node and Bun, and the built package is import-checked on Node. Web pages and Cloudflare Workers are untested.

## License

MIT. The package includes the license text.
