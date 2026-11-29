# Boggled Set Studio

Boggled Set Studio is a desktop app for designing custom Magic: The Gathering sets. It combines a visual editor, an MTG Crucible renderer, and a terminal where the user runs their own coding agent inside the set folder.

The app targets Windows, macOS, and Linux. It does not target mobile.

## How a session works

The user keeps each set in its own folder anywhere on disk. That folder is the source of truth and is meant to become a git repo. The backend loads it into an editor workspace and writes pending editor changes when the user saves. A terminal pane on the right starts the user's coding tool (Codex, Claude, Grok, or anything else they configure) with its working directory set to that folder.

The agent builds a set from a prompt such as "steampunk commander set, artifacts matter, tribal." The set folder's own harness tells the agent how to fill lore and art direction, write cards, generate images with whatever tool the user has, and place those images where the renderer can find them. The app does not call an LLM and does not generate images itself.

When a file changes on disk, it replaces that file's pending editor changes and the UI updates. The backend also runs headless, with no window, so an agent can keep working while the editor is closed.

## What the user sees

The workspace bar switches among Cards, Set, and Statistics. Cards shows the preview, card fields, and card list. Set shows set info and keywords. Statistics shows a placeholder. Each pane can be hidden or detached, and the terminal can sit at the right of any workspace while keeping one shell session. Keyword definitions live in the set folder. See [docs/ui.md](docs/ui.md) for layout, light and dark themes, and typography.

The same React frontend loads in the Tauri window and in a normal browser. Tauri supplies a custom main-window title bar, native dialogs, and native pop-out windows. The browser opens detached panes on the same localhost origin.

Card frames come from MTG Crucible. The backend keeps a local Node render worker running. The user supplies the illustration, or the agent writes an image into the set after generating it externally (ComfyUI, a cloud image tool, Ollama, or any other tool the agent can drive).

## Where the code lives

Rust backend, React frontend, Tauri shell.

- The frontend talks to the backend with HTTP and one Server-Sent Events stream. The terminal is the only WebSocket.
- Tauri is the window. It does not own set data. Window drag, minimize, maximize, and close are the Tauri calls. File dialogs and "open this URL in the system browser" are Tauri calls. Everything about a set goes through the HTTP API or the files on disk.
- The backend is a set of modules behind an Axum server. The CLI and the UI share that server. If the server is not running, the CLI starts it.
- Agents may also edit the JSON and images directly. Those writes are valid. The API is not a gate.

## Docs

Read this file for how the product behaves. Open a doc below when the task touches that area. Do not load the others "just in case."

| Doc | Read it when |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | You need the map of the running system: Tauri versus the Axum server, the crate split, process lifetime, or the detached workspace. |
| [docs/set-format.md](docs/set-format.md) | You are changing card or set JSON, the set folder layout, validation, statistics, or the harness that `boggled set init` writes. |
| [docs/api.md](docs/api.md) | You are adding or changing an HTTP route, the file-change stream, the terminal socket, undo, or the local bearer token. |
| [docs/openapi.yaml](docs/openapi.yaml) | You are changing the HTTP contract. |
| [docs/cli.md](docs/cli.md) | You are changing the `boggled` command. |
| [docs/renderer.md](docs/renderer.md) | You are changing card rendering, the Node worker, template selection, or linked faces. |
| [docs/import.md](docs/import.md) | You are changing MSE `.mse-set` import, or adding another import format later. |
| [docs/ui.md](docs/ui.md) | You are changing the editor layout, color, or visual styling. |

## Rules that keep the design intact

- Treat the set folder as the database. Do not add a second source of truth.
- Put studio-only data under the `boggled` object. Leave MTGJSON fields recognizable.
- Keep one card face per file. Do not inline every card into `set.json`.
- Use the pinned Crucible release and pass local illustration bytes to the worker.
- Link faces using reciprocal `otherFaceIds` and `side` values in the face files.
- Keep one workspace draft and one terminal connection across detached views and across the Cards, Set, and Statistics workspaces.
- Distribute BSS under GPL-2.0-or-later.
- Keep the server bound to `127.0.0.1` and require its bearer token on HTTP, SSE, and the terminal socket.
- Leave account and cloud upload as placeholders. Set files stay usable with no account.

## Product scope

In scope: Set editing, keyword files, Crucible layouts and card renders, an agent CLI, server-side undo, a headless server, a per-set harness, and import from an MSE `.mse-set` package. That import writes a normal set folder and then stops. The `.mse-set` is not kept as a second database.

Out of scope for the architecture: mobile, an in-app chat model, an in-app image-generation provider, a generic multi-game engine.
