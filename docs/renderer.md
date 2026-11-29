# Card renderer

Boggled uses [MTG Crucible](https://github.com/domainellipticlanguage/mtg-crucible) on Windows, macOS, and Linux. Install Node.js and run `npm ci` in `web/` to install the pinned release, its native canvas dependency, and its local frame assets and fonts. Rendering uses local files and works offline after installation. The install applies a pinned Crucible patch to draw explicit bold and italics. Crucible also italicizes parenthetical rules text automatically.

Axum starts one Node worker at server startup. The worker handles editor previews and CLI renders, and retains Crucible's asset caches and eight recent card renders. Requests travel over the worker's standard input and output. If the worker disconnects, the next request that needs it starts a new one. The worker stops with the server. `BOGGLED_RENDER_WORKER` can point to a deployed `render-worker.mjs` with `text-format.mjs` and its dependencies installed alongside it. `BOGGLED_NODE` can select the Node executable.

## Card layouts

| Group | Layouts |
| --- | --- |
| Single face | Standard, planeswalker with up to three abilities, planeswalker with four abilities, Saga, Class, Battle, Case, Mutate, Prototype, and Leveler |
| Linked faces | Adventure, Transform, modal double-faced, Split, Fuse, Flip, Aftermath, Prepare, Omen, and Room |
| Standard frame effects | Snow, Devoid, and Nyx |

Standard covers colored, multicolored, artifact, and colorless cards including Eldrazi-style frames. The renderer derives the frame from the face data and accepts per-face templates for Transform and modal double-faced cards. A transforming Battle can use the Battle template on its front face.

Each linked face lives in its own JSON file with a reciprocal `otherFaceIds` reference and side `a` or `b`. Crucible assembles the pair for rendering. Transform and modal double-faced cards normally produce two images. Layouts that print both parts together return the same composite PNG for either selected part.

Boggled maps the face's MTGJSON fields to Crucible, including its loyalty or defense and the illustration stored at `boggled.artFile`. Structured editor inputs go under `boggled.crucible` and are also represented in the face's `text`. See [Set format](set-format.md).

The worker uses a set's `symbols/set-<rarity>.png` in place of the corresponding Crucible fire symbol. Custom icon bytes form part of the render cache key and apply only to renders for that set.

## Reusing renders

Selecting a card requests its face PNG. Linked layouts use both faces as inputs. The CLI command `boggled render` without a face ID checks the entire set.

Opening a set in the editor loads its files into server memory. A background job verifies existing PNGs and renders missing or stale previews. A verified in-memory preview can be returned without reading a set file or using the worker. The editor retains recently displayed previews and preloads a preview when the pointer settles over a card row. Disk changes invalidate affected images and discard pending edits to the affected files.

The server hashes the fields it passes to Crucible, including relevant structured rules, emphasis, templates, frame effects, and color indicators. The hash also includes illustration bytes, the selected side of a linked card, and the renderer version. Design notes, lore, and other metadata that the renderer does not use leave the hash unchanged.

The server records the input and PNG hashes alongside saved renders in `.boggled/render-cache/`. A matching PNG under `renders/` can be reused after a restart. The editor keeps newly generated previews in memory and publishes verified generated files when it saves changes. The ordinary API and CLI render routes update saved PNGs directly. A draft preview can reuse a matching saved PNG or the worker's memory cache and leaves the set files and undo history untouched.

## Verification

`cargo test -p api` checks draft revisions, cache reuse across restarts, notes-only edits, concurrent reads, and invalidation for changed render inputs and PNGs. `npm --prefix web run test:e2e` exercises browser editing and preview updates. Third-party assets and fonts retain their applicable terms.
