# Card renderer

Boggled uses [MTG Crucible](https://github.com/domainellipticlanguage/mtg-crucible) on Windows, macOS, and Linux. Install Node.js and run `npm ci` in `web/` to install the pinned release, its native canvas dependency, and its local frame assets and fonts. Rendering uses local files and works offline after installation. The install applies a pinned Crucible patch to draw explicit bold and italics. Crucible also italicizes parenthetical rules text automatically.

Axum starts one Node worker at server startup. The worker handles previews, autosave renders, and CLI renders, and retains Crucible's asset caches and eight recent card renders. Requests travel over the worker's standard input and output. If the worker disconnects, the next render starts a new one. The worker stops with the server. `BOGGLED_RENDER_WORKER` can point to a deployed `render-worker.mjs` with `text-format.mjs` and its dependencies installed alongside it. `BOGGLED_NODE` can select the Node executable.

## Card layouts

| Group | Layouts |
| --- | --- |
| Single face | Standard, planeswalker with up to three abilities, planeswalker with four abilities, Saga, Class, Battle, Case, Mutate, Prototype, and Leveler |
| Linked faces | Adventure, Transform, modal double-faced, Split, Fuse, Flip, Aftermath, Prepare, Omen, and Room |
| Standard frame effects | Snow, Devoid, and Nyx |

Standard covers colored, multicolored, artifact, and colorless cards including Eldrazi-style frames. The renderer derives the frame from the face data and accepts per-face templates for Transform and modal double-faced cards. A transforming Battle can use the Battle template on its front face.

Each linked face lives in its own JSON file with a reciprocal `otherFaceIds` reference and side `a` or `b`. Crucible assembles the pair for rendering. Transform and modal double-faced cards normally produce two images. Layouts that print both parts together return the same composite PNG for either selected part.

Boggled maps the face's MTGJSON fields to Crucible, including its loyalty or defense and the illustration stored at `boggled.artFile`. Structured editor inputs go under `boggled.crucible` and are also represented in the face's `text`. See [Set format](set-format.md). Each preview request renders a copy of the draft and leaves files and undo history untouched. Saving or running `boggled render` writes PNGs under `renders/`. An image read from the saved picture route can also refresh the PNG.

## Verification

`cargo test -p api` exercises the HTTP renderer and its draft revision handling. `npm --prefix web run test:e2e` exercises browser editing and preview updates. Third-party assets and fonts retain their applicable terms.
