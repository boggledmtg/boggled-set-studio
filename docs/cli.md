# CLI

`boggled` is the command agents use. It reads `server.json`, starts `boggled serve` when nothing is listening, and calls the HTTP API. The routes are in [api.md](api.md) and [openapi.yaml](openapi.yaml). The files it writes are in [set-format.md](set-format.md).

`--help` on the binary and on each subcommand lists the flags. This page is the narrative.

## Global flags

| Flag | Effect |
| --- | --- |
| `--json` | Print the server's JSON, pretty-printed. Without it, the CLI prints a short summary. |
| `--set <path>` | Open this set folder and send it as `X-Boggled-Set`. Required for every command that edits one set. |

Both flags are global. `boggled --json --set <path> card list` and `boggled card list --json --set <path>` are the same command.

Errors go to stderr and the process exits 1. The server's `{ "error": "..." }` message is the stderr text.

## Server

`boggled serve` runs the API in the foreground and prints `boggled listening on http://127.0.0.1:<port>/`.

Every other command attaches to the server named in `server.json` when that port accepts a connection and `/api/health` succeeds. Otherwise it starts `boggled serve` as a child and waits until `server.json` is live.

The support directory holds `server.json` and `config.json`:

| OS | Directory |
| --- | --- |
| Windows | `%APPDATA%\boggled` |
| macOS | `~/Library/Application Support/boggled` |
| Linux | `$XDG_DATA_HOME/boggled` or `~/.local/share/boggled` |

`BOGGLED_HOME` replaces that directory. `BOGGLED_PORT` sets the listen port (`0` picks one). `BOGGLED_IDLE_SECS` is the idle exit, 15 minutes by default. `0` keeps the process up. The idle check exits only when no SSE client and no terminal session are open.

`config.json` stores recent set paths, last-opened times, the terminal command, and whether auto-render is on. The server creates `sets/` in the support directory at launch.

## Set

```
boggled set init [--path <dir>] [--name <name>] [--code <code>]
boggled set recent
boggled --set <dir> set validate
boggled --set <dir> set update [--name <name>] [--code <code>] [--brief <text>]
boggled --set <dir> set icons
boggled --set <dir> set set-icon <common|uncommon|rare|mythic> --path <png>
```

`init` creates a folder that does not exist yet, writes the harness, `set.json`, and one Grizzly Bear with blank illustration, and opens it. Omit `--path` to use a UUID folder under `<support>/sets/`. The default name is `Untitled Set` and the default code is `SET`. Init is not an undo step.

`recent` lists known sets in last-opened order. With `--json`, each entry includes its path, card count, last-opened and last-modified metadata, and optional custom icon.

`validate` prints the warning list. It does not write.

`update` changes the set name, the set code, or `boggled.designBrief`. Omitted flags stay as they are. This is one undo step labeled `Edit set`.

`icons` lists custom icons by rarity. `set-icon` writes one PNG to `symbols/set-<rarity>.png` inside the set folder. PNGs can be up to 1 MiB and 1024 × 1024 pixels. Unspecified rarities use the bundled Crucible fire symbols. Each upload is one undo step.

### Text fields

These commands manage definitions and values through the shared editor workspace.

```
boggled --set <dir> set fields list
boggled --set <dir> set fields add cards "Balance notes" [--key balanceNotes]
boggled --set <dir> set fields value cards balanceNotes "Check the cost" --card <face-uuid>
boggled --set <dir> set fields add set "World history"
boggled --set <dir> set fields value set worldHistory "The old empire"
boggled --set <dir> set fields remove cards balanceNotes
boggled --set <dir> set save
boggled --set <dir> set discard
```

Definitions and values stay staged until Save. Save and Discard operate on the shared editor workspace, including changes staged in the UI. [Set format](set-format.md#editable-studio-text)

## Cards

```
boggled --set <dir> card list
boggled --set <dir> card get <uuid>
boggled --set <dir> card create [--name <name>] [--cost <cost>] [--type <type>] ...
boggled --set <dir> card update <uuid> [--name <name>] ...
boggled --set <dir> card delete <uuid>
boggled --set <dir> card set-art <uuid> --path <image>
```

`list` prints collector number, name, and type line, one card per line. `--json` prints the summary objects from `GET /api/cards`, including faces the editor cannot render.

`create` defaults to a standard creature. Pass `--layout` to select a [Crucible layout](renderer.md). A linked layout creates both face files and returns the front face. Field flags include `--type`, `--cost`, `--text`, `--flavor`, `--power`, `--toughness`, `--loyalty`, `--defense`, `--rarity`, `--number`, and `--artist`.

`update` sends only the flags you pass. The server merges them and derives mana value, colors, and the type parts. The undo label uses the name after the save, so a rename to Copper Owl is `Edit Copper Owl`.

`delete` removes a card and its linked face, if present.

`set-art` copies a png, jpg, webp, or gif into `art/` and sets `boggled.artFile`. The undo step restores the previous image and the card JSON.

Saving a supported face renders it when auto-render is on. The PNG is not its own undo step.

## Import and export

```
boggled import <file.mse-set> [dest] [--format mse]
boggled import <set-folder> --format bss
boggled import <file-or-folder> --format auto
boggled --set <dir> export [--format mtgjson] [--out <file>]
```

`import` defaults to MSE. It converts the package into a new folder and opens it. Omit the destination to create it under `<support>/sets/<uuid>/`. With `--format bss`, it opens the BSS folder in place and adds it to the recent list. With `--format auto`, it detects either source type. An empty import adds one Grizzly Bear with blank illustration. MSE conversion is one undo step labeled `Import set`. See [Import](import.md).

`export` writes one assembled file. `mtgjson` is the only format. The default destination is `export/<code>.json` inside the set. The folder remains the database. Undo restores the previous file, or deletes it when export created it. The summary prints `Exported <path>`.

## Render

```
boggled --set <dir> render
boggled --set <dir> render <uuid>
```

The first checks every face. The second checks one. Supported faces reuse or refresh `renders/<uuid>.png` and appear in `rendered`. Unsupported faces or other failures are reported in `failed`. Render is outside undo history. After an undo or redo of a card, the server checks the restored card's render.

## Undo

```
boggled --set <dir> history
boggled --set <dir> undo
boggled --set <dir> redo
```

One stack per set, in the server process, from launch until exit. The UI and the CLI share it. A restart clears it. Reloading the editor does not.

`history` lists undo labels, then redo labels, newest first. `undo` and `redo` print the same shape after the step.

A direct edit of a file that an undo step would restore makes that undo return 409 (`the files changed outside this history`). The entry stays. Redo is cleared. When the bytes match again, undo works. Redo of a step whose files no longer match the recorded before-state returns 409 and leaves the redo entry.

`history`, `undo`, and `redo` still accept `X-Boggled-Set` after the set is closed, when this process has a stack for that path. That is how redo brings an undone import back.


## What the CLI does not do

The set folder is still a valid place to edit JSON and images by hand. Those writes show up in the editor through the file stream. They are not undo steps.

There is no `set stats` command and no format-in-place command. Writes are already canonical.
