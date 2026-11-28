# Boggled Set Studio

A desktop editor for custom Magic: The Gathering sets. The set folder is the database. The window is a client of a local server, and the same UI loads in a browser. Agents edit a set with the `boggled` CLI or by writing the files.

The Cards workspace has four resizable and detachable panes for the Crucible preview, layout-specific card fields, card list, and terminal. The card list has configurable JSON field columns with sorting and filtering. Boggled imports MSE `.mse-set` packages, exports MTGJSON, and keeps a shared undo history for API edits.

## Run the editor

Install Rust, Node.js, and [just](https://just.systems/man/en/installation.html). Run these recipes from this checkout.

```
just stop
just build
just start
```

`just stop` closes the editor and local server launched by this workflow, including any active terminal sessions. It is safe to run before the first build. `just build` installs the pinned frontend dependencies and builds the UI, server, and desktop binaries. `just start` launches the built editor in the background. The editor attaches to a running server or starts `boggled serve` from the sibling binary.

To use a browser instead, run `just build` and then `cargo run -p boggled -- serve`. Open the printed `http://127.0.0.1:<port>/` URL and paste the token from the support directory's `server.json`. On Windows that file is `%APPDATA%\boggled\server.json`.

For frontend work, leave `boggled serve` running and start Vite from `web/` with `npm run dev`. Vite listens on `127.0.0.1:5173` and proxies the API. Set `window.__BOGGLED__` in the page, or type the token into the connect field. `BOGGLED_API` overrides the proxy target (default `http://127.0.0.1:4173`).

The server runs the local MTG Crucible worker for both editor previews and CLI rendering. The worker and its native canvas dependency are installed with the frontend dependencies. See [Renderer](docs/renderer.md).

The editor starts in light mode. Toggle **Dark mode** in the menu bar. See [UI](docs/ui.md) for the palette, fonts, and brushstroke easel icon.

## Commands and API

`boggled --help` lists the commands. The narrative is [docs/cli.md](docs/cli.md). The HTTP contract is [docs/openapi.yaml](docs/openapi.yaml), with the surrounding rules in [docs/api.md](docs/api.md).

Undo and redo are server state. Ctrl+Z in the editor and `boggled undo` move the same stack. A restart clears it.

## Tests

```
cargo test
cd web
npx playwright test
```

Playwright drives the Vite app in Chromium against a real server. It covers card editing, linked faces, pane resizing and pop-outs, import and export, undo and redo, and the terminal.

## License

Boggled Set Studio is distributed under the GNU General Public License, version 2 or later. See [LICENSE](LICENSE). Third-party template assets and fonts retain their own terms.
