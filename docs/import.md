# Import

Import accepts an existing BSS set folder or a Magic Set Editor set package (`.mse-set`) for Magic. BSS folders open in place. The MSE importer reads the package once and writes a normal set folder.

The folder it writes is specified in [set-format.md](set-format.md). The route and the CLI entry point are also listed in [api.md](api.md).

`POST /api/import` takes a JSON body:

| Field | Meaning |
| --- | --- |
| `source` | Absolute path of the MSE file or BSS folder |
| `format` | `mse` (default), `bss`, or `auto` to detect the format from the source path |
| `dest` | Optional absolute path of the MSE set folder to create |

`dest` must not already exist. Omitting it for MSE creates `<support>/sets/<uuid>/`. MSE import returns its `setPath`, counts, and warnings. BSS import returns `setPath` and adds the folder to Recently Opened. If the imported set has no card or token faces, BSS adds a Grizzly Bear with blank illustration. In-place imports record that addition as one undo step.

`GET /api/import/browse?path=<directory>` lists server-local files and folders for BSS's cross-platform picker. Omit `path` to start in the server user's home directory. The picker submits the chosen path with `format: "auto"`.

`POST /api/import/mse?name=<filename>` accepts an MSE package body as `application/octet-stream` up to 128 MiB and creates a managed set. The filename must end in `.mse-set`.

`boggled import <file> [dest]` imports an MSE package, and `boggled import <folder> --format bss` opens an existing BSS set. Use `--format auto` to detect either format. Run `boggled render` to produce card images with Crucible.

## MSE set package

An `.mse-set` file is a zip. BSS requires the extension and a valid `set` entry for the Magic game. Other entries are images and auxiliary files the set references.

The `set` entry is MSE's indented package language, not JSON. It carries the game id, the default stylesheet, a `set info` block, `card` blocks with fields for one or more faces, keyword blocks, and per-card `stylesheet` and `styling` data.

The importer maps that onto the set folder:

| MSE set | Set folder |
| --- | --- |
| `set info` name, set code, and other set-info fields that match MTGJSON | `set.json` |
| Each `card` block | One file per imported face under `cards/` or `tokens/` |
| Card fields that match the MTGJSON face schema | Those keys on the face file |
| Card `stylesheet` | `boggled.stylesheet` |
| Card `styling` | `boggled.styling` |
| Card fields with no MTGJSON key | `boggled.mseFields`, under the MSE field name |
| Keyword blocks | `keywords/<id>.json` |
| Image entries referenced as illustration crops | `art/<uuid>.<ext>` and `boggled.artFile` |

The importer removes MSE formatting wrappers and spell-check annotations from editable text while preserving their contents. Symbol runs become braced symbols such as `{T}` and `{2}{U}{U}`. Explicit bold and italic rules and flavor text are saved as styling metadata under `boggled.crucible.textStyles`. MTGJSON export uses plain rules and flavor text.

Double-faced cards produce two linked files with a shared collector number and reciprocal `otherFaceIds`. Saga chapters appear in the rules text with Roman numerals, including combined chapters. Planeswalker starting loyalty is saved as `loyalty`, and ability costs appear in the rules text. The editor's chapter and loyalty fields use the structured versions of those abilities.

A card the Magic game marks as a token goes under `tokens/`. The importer maps its MSE card-color choices to the MTGJSON `colors` array. Every other face goes under `cards/`. A missing uuid gets a new uuid, and that uuid is the filename. Collector numbers come from the card's number field when it has one, and otherwise from document order starting at 1 after tokens are separated.

Illustration images inside the package are crops, not finished frames. They go to `art/` only. Import does not write `renders/` and does not set `boggled.renderFile`. The next `boggled render` paints the frame.

Every imported face records where it came from:

```json
"boggled": {
  "schemaVersion": 1,
  "import": {
    "format": "mse-set",
    "sourceName": "Brass Owl",
    "warnings": []
  }
}
```

The importer accepts MSE's underscore field names and the set's default stylesheet. The native short name `m15-altered` maps to `magic-m15-altered.mse-style`. Scalar set-info fields outside the standard mapping go under `boggled.mseFields`. Set-wide style options go under `boggled.styling`. For automatically numbered cards the import metadata records the initial BSS number, as provenance.

| Format id | Detect | Notes |
| --- | --- | --- |
| `mse-set` | `.mse-set` zip containing a `set` entry | Stylesheet, styling, keywords, and embedded art |
