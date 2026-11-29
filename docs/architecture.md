# Architecture

Boggled Set Studio uses one React and TypeScript frontend, an Axum server, and a Tauri desktop shell. The frontend works in the desktop webview and in a browser. `boggled` is the CLI for the same server.

## Processes and state

- The set folder is the source of truth for JSON, illustrations, and generated renders. Axum keeps a disposable in-memory workspace for each set opened in the editor. Editor operations stage changes there, and Save flushes them to the set folder. CLI and ordinary API writes go directly to disk. File watching replaces affected workspace files with the disk version.
- Axum serves the built frontend, the authenticated API, the file-change stream, and the terminal socket on `127.0.0.1`. Each request identifies its set root. Multiple workspaces can open different sets.
- Tauri starts or attaches to Axum, creates native windows, and provides native dialogs and main-window controls. The main webview loads `/?shell=1` for its custom title bar and sets the native window title to the open set's name and code. Detached pane webviews use their own native window borders.
- The browser opens pane views on the same origin. Both hosts use a same-origin `BroadcastChannel` for each pop-out. The main window owns selection, active field input, API credentials, and the terminal WebSocket. Pane windows exchange view data and UI actions with the main window, including Save and the unsaved indicator.
- The server starts one persistent Node worker for MTG Crucible. Previews and file renders use the same worker. See [Renderer](renderer.md).
- The terminal runs the configured command in a PTY whose working directory is the open set. Axum bridges the PTY and the workspace over a WebSocket.

Open the desktop app or run `boggled serve` to start Axum. The CLI starts it when it cannot attach to an existing server. The server can continue without an editor window and exits after an idle timeout when it has neither a connected file stream nor an open PTY.

For a local checkout, `just build` builds both debug binaries and the frontend. `just start` launches the desktop binary in the background, and `just stop` closes the checkout's editor and server processes before a rebuild.

In development, Vite proxies `/api`, `/events`, and `/terminal` to Axum. In production, Axum serves the built frontend and these routes on one port.

The support directory contains `server.json` with the process ID, port, and bearer token, and `config.json` with recent set paths, last-opened timestamps, the terminal command, and the auto-render preference. Backend launch creates `sets/` for managed set folders.

| OS | Support directory |
| --- | --- |
| Windows | `%APPDATA%\boggled` |
| macOS | `~/Library/Application Support/boggled` |
| Linux | `$XDG_DATA_HOME/boggled` or `~/.local/share/boggled` |

`BOGGLED_HOME` overrides the support directory. `BOGGLED_PORT` sets the listening port. `BOGGLED_IDLE_SECS` controls idle exit and defaults to 15 minutes. Use `0` to keep the server running.

## Code organization

| Component | Responsibility |
| --- | --- |
| `domain` | Card and set fields, canonical JSON, derivation, and validation |
| `store` | Set folders, in-memory editor files, path checks, and atomic file writes |
| `import` | Convert an MSE `.mse-set` archive into a set folder |
| `export` | Assemble an MTGJSON file |
| `api` | HTTP routes, file watching, in-memory set history, and the renderer bridge |
| `web/render-worker.mjs` | Crucible mapping, rendering, and render cache |
| `terminal` | PTY sessions |
| `cli` | The `boggled` client |
| `boggled-desktop` | Tauri window management, file dialogs, and server startup |
| `web/src` | React editor and detached pane views |

The API and terminal wire protocols are in [API](api.md). The data contract is in [Set format](set-format.md). Account and cloud upload are placeholders.
