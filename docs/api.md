# API, events, and CLI

How the frontend and the `boggled` CLI talk to the server. The machine-readable contract is [openapi.yaml](openapi.yaml). Command narrative is [cli.md](cli.md). The files they read and write are specified in [set-format.md](set-format.md). Import's request body is summarized here and specified in [import.md](import.md). Process lifetime and the `server.json` path are in [architecture.md](architecture.md).

## HTTP boundary

Prefix routes with `/api`. Send `Authorization: Bearer <token>` on every `/api` and `/events` request. `GET /terminal` upgrades without that header; the first WebSocket text frame carries the token. CORS allows any origin and exposes the response headers. Static files from the built editor do not require the token.

Every set-scoped route also sends the absolute set root in `X-Boggled-Set`. The server accepts that path when it is a set root this process has opened. Opening a set is `POST /api/sets/open` with the path the user picked. That registration is process state. The card data is not. History routes also accept a path that is closed, when this process still has a stack for it.

Intended route groups:

| Group | Role |
| --- | --- |
| `GET /api/health` | Liveness and the backend operating system. Requires the bearer token |
| `POST /api/sets/init`, `POST /api/sets/open`, `POST /api/sets/close`, `GET /api/sets` | Create, register, drop, or list set roots for this process |
| `GET /api/sets/recent` | List valid known sets by last-opened time |
| `GET /api/workspace`, `POST /api/workspace/save`, `POST /api/workspace/discard` | Load the in-memory editor, save pending files, or discard pending edits |
| `POST /api/workspace/cards/copy`, `POST /api/workspace/cards/paste` | Copy selected editor cards and stage a batch of duplicates |
| `GET` and `PUT /api/set` | `set.json` |
| `GET /api/text-fields`, `POST /api/text-fields/{scope}`, `DELETE /api/text-fields/{scope}/{key}` | List or stage changes to managed text field definitions |
| `GET /api/set/icons`, `PUT /api/set/icons/{rarity}` | Read and upload custom set symbols |
| `GET /api/cards`, `POST /api/cards`, `GET`, `PUT`, `DELETE /api/cards/{uuid}` | One file per card face |
| `POST /api/cards/{uuid}/art`, `GET /api/cards/{uuid}/picture`, `POST /api/cards/{uuid}/picture` | Copy an illustration, get the saved PNG, or render a draft |
| Same pattern for `/api/keywords` | Keyword definitions |
| `POST /api/render` and `POST /api/render/{uuid}` | Render one face or the whole set. Behavior in [renderer.md](renderer.md) |
| `POST /api/validate` | Schema and cross-reference check, no write |
| `POST /api/import`, `POST /api/import/mse` | Open an existing BSS folder or convert an MSE package. Bodies in [Import](import.md) |
| `GET /api/import/browse` | List server-local files and folders for the import picker |
| `POST /api/export` and `GET /api/export/formats` | Write one assembled file. `mtgjson` is the only format |
| `GET /api/history`, `POST /api/history/undo`, `POST /api/history/redo` | In-memory undo stack for this process |
| `GET /events` | File-change stream, read with `fetch` |
| `GET /terminal` | WebSocket upgrade |

`PUT` requires `If-Match` with the revision the client last read. The revision is the SHA-256 of the file bytes. The response sends it as a quoted `ETag` and as a raw `X-Revision`. A missing `If-Match` is 428. A mismatch returns 409 and does not write. Direct disk edits do not send `If-Match`; they just replace the file. The UI then reloads from the file-change event.

Omit `path` from `POST /api/sets/init` to create a managed set in `<support>/sets/<uuid>/`. Initialization writes one Grizzly Bear without illustration. `GET /api/sets/recent` returns `{ "sets": [...] }`, where entries contain `path`, `name`, `code`, `cards`, `lastOpened` (Unix milliseconds or null for legacy records), `lastModified` (the stored timestamp), and `icon` (a PNG data URL or null). The count groups linked faces and includes tokens. The scan prunes unavailable or invalid folders. The existing `GET /api/sets` reports roots currently open in the server process.

`GET /api/set/icons` returns an `icons` map of PNG data URLs for custom rarities. `PUT /api/set/icons/{rarity}` takes either `{ "path": "<server-local PNG>" }` or `{ "png": "<base64>" }` and returns `rarity` and the relative `path`. Accepted rarities are `common`, `uncommon`, `rare`, and `mythic`. The PNG limit is 1 MiB and 1024 × 1024 pixels. This PUT replaces one icon and uses no revision header. It writes `symbols/set-<rarity>.png` and records an undo step. With the editor workspace header, the icon stays staged until Save.

`POST /api/cards` accepts any supported layout. Its response describes the front face. A linked layout creates two files in one undo step and assigns reciprocal `otherFaceIds`. `PUT` merges fields on the selected face and preserves link identity. `DELETE` removes both faces of a linked card. Art may be set on either face.

`GET /api/cards` returns one summary per card or token face. Add `?include=document` to include the complete stored face as `document` on each summary. The editor uses it for optional, nested, and custom columns. The CLI uses the default summaries.

Writes preserve unknown top-level keys and merge `boggled` and its Crucible options. The editor sends shared fields such as name and type, layout-specific values such as `loyalty` and `defense`, and `boggled.crucible` for structured rules, frame effects, and per-face templates. A save that only changes `boggled.designNotes` preserves the current render fields. Set saves send the name, code, and `boggled.designBrief`.

`GET /api/cards/{uuid}/picture` returns the saved face PNG and refreshes `renders/{uuid}.png` when its render inputs or saved image change. `POST /api/cards/{uuid}/picture` applies draft fields to a copy of the face. It requires the saved revision in `If-Match` and returns 409 for a stale revision. Both return the selected face's base `X-Revision`. A draft render leaves card files, saved PNGs, and history untouched. A worker rendering error returns 422. See [Renderer](renderer.md) for cache behavior.

## Editor workspace

After registering a set, the editor calls `GET /api/workspace` with its set header. The response includes `dirty`, `ready` (the number of verified in-memory PNGs), and `hasCopiedCards`. The editor sends `X-Boggled-Workspace: editor` for set info, cards, art, pictures, and history to use the in-memory view. Those operations use in-memory revisions. Calls without that header continue to read and write disk.

The clipboard routes require the editor header. Copy accepts `{ "ids": ["<face UUID>"] }` and returns `{ "hasCopiedCards": true }`. It snapshots drafts and illustrations in memory for the open workspace, grouping reciprocal linked faces. Paste requires a populated clipboard and returns 201 with `{ "ids": ["<new front or single face UUID>"] }`. It creates new face IDs and illustration paths and uses the next collector number in each card or token sequence. A paste stages all files under one `Paste cards` editor history step.

Save commits staged files as one disk history step. Discard restores the disk view and clears editor history. Save and Discard require the editor header and return `dirty`. Save also returns `replaced`, the relative paths of external changes it found while checking the pending files, and `setRevision`, the current set document revision or null. Editor undo and redo affect the in-memory view. Saving makes any remaining pending changes durable.

### Managed text fields

`GET /api/text-fields` returns `{ "set": [...], "cards": [...] }`. Each definition has a `key` and `label`. Use the editor header to inspect staged definitions.

`POST /api/text-fields/{scope}` accepts `{ "label": "Balance notes", "key": "balanceNotes" }`. The optional key defaults to a name generated from the label. `DELETE /api/text-fields/{scope}/{key}` removes the definition and all its values. Scope is `set` or `cards`, and `cards` includes linked faces and tokens. Both mutations require a loaded editor workspace and return `{ "dirty": true }`. Each is one editor undo step. The usual workspace Save and Discard routes commit or discard the changes.

Use the normal revision-checked set or card PUT route to edit a value. For an extra field, send `{ "boggled": { "customText": { "balanceNotes": "Check the cost" } } }`. The server merges individual custom values. Send the three defaults directly under `boggled` with the keys described in the set format. Field values must be strings and their definitions must be enabled. [Set format](set-format.md#editable-studio-text)

## Undo

One stack per set, in process memory, from launch until exit. Closing the editor window does not clear it. Restarting the server does. Two windows on the same set share the stack. History is keyed by the normalized path, so it survives close, and an undone import can be redone after the folder is gone.

Ordinary API and CLI mutations are disk history steps. They include creating, updating, or deleting a card, assigning an illustration, editing set info, exporting, importing, and editing keywords. Editor Save groups pending edits into a single disk step labeled `Save editor changes`. Set initialization, rendering, and direct disk edits are outside history.

The history body is `{ "undo": string[], "redo": string[] }`, newest first. Labels are `Create {name}`, `Edit {name}` (the name after the save), `Delete {name}`, `Set illustration`, `Edit set`, `Export {format}`, `Import set`, `Create keyword {name}`, `Edit keyword {name}`, and `Delete keyword {id}`.

Undo writes the previous bytes only when every touched file still matches the recorded result. Otherwise the response is 409 `the files changed outside this history`, the entry stays, and redo is cleared. Redo checks the current bytes against the before-snapshot. A failed redo leaves that entry in place. An empty stack is 400 `nothing to undo` or `nothing to redo`.

Export restores the previous output bytes, or deletes the file when export created it. Import deletes the created folder only when the tree still matches the manifest and no extra file is present. Illustration undo restores the image bytes and the card JSON.

Render PNGs and cache records are outside card snapshots. The card write sets `boggled.renderFile` before the after-snapshot, then ensures the PNG is current. After undo or redo, the server reuses or refreshes the PNG for the restored face. When a card is deleted, it removes both the PNG and its cache record.

The watcher still emits events for these writes. Those events are not new undo steps.

Unknown JSON keys are preserved on write. The server validates the fields it knows and round-trips the rest. An agent can add an official MTGJSON field this repo does not model yet without having it deleted on the next UI save.

Canonical JSON and atomic writes are defined in [set-format.md](set-format.md).

## SSE

`GET /events` is a stream for one open set. The browser cannot set `Authorization` on `EventSource`, so the client reads it with `fetch`. The server watches that set tree. After a short debounce (about 200 ms) it sends:

| Event | When |
| --- | --- |
| `set` | `set.json` changed |
| `card` | a file under `cards/` or `tokens/` changed or was removed |
| `keyword` | a file under `keywords/` changed or was removed |
| `art` | a file under `art/` changed |
| `render` | a file under `renders/` changed |
| `workspace` | Dirty state changed or files were replaced from disk, with `{ "dirty": boolean, "replaced": string[] }` |
| `text-fields` | A staged text field definition changed, with `{ "dirty": boolean }` |
| `rescan` | the watcher overflowed or the change is ambiguous |

The payload includes relative paths. The UI refetches those resources. It does not apply a patch from the event. Echoing the UI's own saves is fine; the refetch is idempotent.

This stream is independent of the terminal socket. Terminal output is not a file-change bus.

## Terminal

`terminal` uses `portable-pty`. A session has an id, a set root as its cwd, a size, and the configured command from `config.json`. The default command is the platform shell (`cmd.exe` on Windows, with no arguments). The user sets it to their coding tool.

The first text frame is `{ "type": "auth", "token", "set", "cols", "rows", "session"? }`. The server answers `{ "type": "started", "session" }` or `{ "type": "error", "error" }`. Output is binary. Input from the editor is binary. Resize is `{ "type": "resize", "cols", "rows" }` and close is `{ "type": "close" }`. A disconnected pane can reattach by session id while the PTY is still alive. The server replays up to 64 KB of buffered output. More than one session may exist. The workspace connects from its main window and shares one terminal session with the docked or detached view.

The coding tool is an ordinary process. The app does not inject tools into it. The set harness tells the agent to use `boggled` or to edit the files.

## CLI

`boggled` is the supported command for agents. The full narrative, including undo, is in [cli.md](cli.md). `--help` lists every flag.

| Command | Effect |
| --- | --- |
| `boggled serve` | Run the server in the foreground |
| `boggled set init --path <dir>` | Scaffold a set folder that does not exist yet |
| `boggled set validate` | `POST /api/validate` |
| `boggled set update` | Change the set name, code, or design brief |
| `boggled import <file> <dest>` | Convert an `.mse-set` package into a new set folder |
| `boggled export` | Write the assembled Set document (`--format mtgjson`, optional `--out`) |
| `boggled card list\|get\|create\|update\|delete` | Card routes |
| `boggled card set-art <uuid> --path <image>` | Copy the image into `art/` and set `boggled.artFile` |
| `boggled render [uuid]` | Render one face, or the whole set when the uuid is omitted |
| `boggled undo`, `redo`, `history` | The in-memory stack for `--set` |

Passing `--set <path>` selects the set. The CLI prints machine-readable JSON on stdout when `--json` is set.

Direct file edits remain valid. The set harness describes both. `set-art` and `render` exist so the agent does not have to guess paths or invoke the renderer by hand. A direct edit is not an undo step.

## Security

The API can read and write set folders, so it is a local file-write surface.

- Listen on `127.0.0.1` only.
- Require the per-process bearer token.
- Refuse set-scoped operations on roots that were not opened in this process. Import and initialization register the folders they open or create. See [Import](import.md).
- Resolve paths and reject anything that escapes the set root.
- Do not put the token in a set folder, a log line, the query string, or the frontend's persisted storage. The Tauri shell injects `window.__BOGGLED__` before the page scripts run. The CLI reads `server.json`. A browser opened by hand prompts for the token.

## Adding an endpoint

Add the behavior to `domain` or `store` first. Then add the route and the CLI command. Update the set harness if the agent is supposed to call it.

## Adding a frontend view

Build it against the existing routes. Subscribe to SSE for the resources it shows. The main workspace uses `shell=1` for the desktop title bar.
