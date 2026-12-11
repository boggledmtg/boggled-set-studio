# Set folder and schema

On-disk contract for a set. The folder is the database. Import, the API, and the renderer all write this shape. See [architecture.md](architecture.md) for how the process is split, [api.md](api.md) for the routes that read and write it, and [import.md](import.md) for how foreign files become it.

## Set folder

Initialized by `boggled set init`. The user can put the folder anywhere.

```
<set-root>/
  AGENTS.md            harness for the coding agent working on this set
  README.md
  .gitignore
  .gitattributes       Git LFS for art/ and renders/
  docs/
    card-design.md     guidelines for designing and revising cards
    set-design.md      guidelines for the set's design brief, lore, and art direction
    schema.md          field map for set and face editing
  set.json
  cards/<uuid>.json    one MTGJSON card face per file
  tokens/<uuid>.json   token faces, same schema
  keywords/<id>.json
  art/<uuid>.<ext>     illustration crops
  renders/<uuid>.png   rendered card, including frame and text
  .boggled/render-cache/<uuid>.json  local hashes for reusing the saved render
  symbols/set-<rarity>.png  optional custom set symbols
```

`set.json` does not embed the card list. A consumer that wants a stock MTGJSON file uses the export, which inlines `cards` and `tokens` and can strip `boggled`.

`.gitignore` ignores OS junk and `.boggled/` (local lock and scratch). It does not ignore `art/` or `renders/`. Those are part of the set the user asked to commit. `.gitattributes` marks both trees for Git LFS so a few hundred print-resolution PNGs do not dominate normal diffs. Export sheets and PDFs go to `export/`, which is gitignored.

Filenames for cards and tokens are the MTGJSON `uuid`. Collector order is the `number` field, not the filename. Cross-face links use `otherFaceIds`. A transform, modal DFC, or adventure is two or more face files.

Atomicity stops at a single file. A multi-file change can be observed mid-write. Agents should write a face completely and rename into place, which the CLI already does. The UI tolerates a torn read by keeping the last good document and waiting for the next event.

Canonical JSON, used by UI and CLI writes: UTF-8, two-space indent, trailing newline, keys in schema order, and `boggled` last. Reads accept any equivalent JSON. The server does not rewrite a file just because it was read.

Writes are create-temp-in-the-same-directory, fsync, then rename.

## Schema

Card files are [MTGJSON Card (Set)](https://mtgjson.com/data-models/card/card-set/) objects. Token files use that same face schema, because a custom token still has rules text, a frame, and usually a power and toughness. The MTGJSON [Card (Token)](https://mtgjson.com/data-models/card/card-token/) model is a narrower export shape. `boggled export --format mtgjson` projects `tokens/` into that model. Set metadata is an [MTGJSON Set](https://mtgjson.com/data-models/set/) object without `cards`, `tokens`, or `booster`.

Required on a face the editor created: `uuid`, `name`, `layout`, `setCode`, `number`, `rarity`, `types`, `subtypes`, `supertypes`, `type`, `manaCost`, `manaValue`, `colors`, `colorIdentity`, `text`, `side`. Combat and planeswalker faces also carry `power`, `toughness`, or `loyalty` when those boxes exist. `otherFaceIds` links the rest of a multi-face card. `artist`, `flavorText`, `keywords`, and `identifiers` are present and may be empty.

Fields this app does not understand yet are still stored. Validation warns on a missing required field and on a `setCode` that disagrees with `set.json`. It does not fail a file for having extra MTGJSON keys.

Studio data sits in `boggled` so a strict export can drop one object and leave an MTGJSON document.

```json
{
  "uuid": "…",
  "name": "Brass Owl",
  "layout": "normal",
  "setCode": "STM",
  "number": "12",
  "manaCost": "{2}{U}",
  "manaValue": 3,
  "types": ["Artifact", "Creature"],
  "subtypes": ["Bird"],
  "supertypes": [],
  "type": "Artifact Creature — Bird",
  "text": "Flying",
  "power": "1",
  "toughness": "3",
  "rarity": "common",
  "artist": "",
  "flavorText": "",
  "colorIdentity": ["U"],
  "colors": ["U"],
  "side": "a",
  "keywords": ["Flying"],
  "boggled": {
    "schemaVersion": 1,
    "lore": "",
    "artDirection": "",
    "artPrompt": "",
    "designNotes": "",
    "artFile": "art/<uuid>.png",
    "renderFile": "renders/<uuid>.png",
    "crucible": {}
  }
}
```

`artFile` and `renderFile` are relative to the set root. `boggled.crucible` can specify a linked face's `template` and a list of `frameEffect` values. The editor stores structured rules under `structuredAbilities` with `unstructuredText` and a matching `oracleText` snapshot. When `text` is edited directly, the renderer uses the new text. Loyalty and defense use the top-level `loyalty` and `defense` fields. `textStyles` stores emphasis as entries with a plain `text` string and a `markup` string using `<b>` and `<i>`. Editor entries also identify the `field` they format. The editor restores the tags for editing, and the renderer applies the emphasis to matching text. MTGJSON export uses the plain strings. Token colors use the top-level `colors` array, with single-letter codes such as `["U", "R"]`.

Linked layouts use two files with the same `layout`, `side` values `a` and `b`, and reciprocal `otherFaceIds` arrays containing the other face's UUID. See [Renderer](renderer.md) for layouts.

`set.json` uses the same pattern. MTGJSON set fields in use: `name`, `code`, `releaseDate`, `type`, `baseSetSize`, `totalSetSize`, `keyruneCode`, `languages`, `translations`, and `block` when the user sets one. Studio fields:

```json
"boggled": {
  "schemaVersion": 1,
  "designBrief": "",
  "lore": "",
  "artDirection": "",
  "themes": [],
  "mechanicalThemes": [],
  "notes": "",
  "lastModified": 1735689600000
}
```

`themes` and `mechanicalThemes` are how a one-line prompt becomes something the agent can check against ("steampunk", "artifacts matter", "tribal").

`boggled.lastModified` is a Unix timestamp in milliseconds. Set creation, MSE import, and editor Save write it. The recent-set library uses an existing value, including legacy top-level `lastModified`, and backfills missing dates from set file modification times.

Each custom rarity symbol is stored at `symbols/set-common.png`, `symbols/set-uncommon.png`, `symbols/set-rare.png`, or `symbols/set-mythic.png`. Missing entries use Crucible's built-in fire symbol for that rarity. The recent-set tile uses the first available custom image in that order, with the bundled common symbol as its fallback.

### Editable studio text

Set Info and Card Fields expose three text fields by default. Both scopes use `boggled.lore` and `boggled.artDirection`. Notes uses `boggled.notes` in the set and `boggled.designNotes` in a card or token face. Existing values keep their keys. `boggled.artPrompt` remains available to a set's agent harness.

The set defines managed fields under `boggled.textFields.set` and `boggled.textFields.cards`. Each scope is an ordered array of objects with `key` and `label`. An omitted scope uses the three defaults. An empty array disables every field in that scope. Extra values live under `boggled.customText` in the applicable document. For example, the label **Balance notes** defaults to the JSON key `boggled.customText.balanceNotes`.

Adding a card-scoped field adds an empty string to every card and token face, including linked faces. Creating or pasting a face uses the current definitions. Removing a field deletes its key and value from each applicable document. The editor stages the definition and value changes together until Save.

### Keywords

Keyword files are not an MTGJSON type. Custom keyword definitions live here so reminder text can be generated and so the agent can invent a mechanic once.

```json
{
  "id": "steambind",
  "name": "Steambind",
  "reminder": "…",
  "rules": "…",
  "boggled": { "schemaVersion": 1, "lore": "", "designNotes": "" }
}
```

`schemaVersion` lives inside `boggled`. A migration walks every file in the set and bumps that number. It does not rewrite unrelated keys.

Imported metadata is described in [Import](import.md).

## Set harness

`boggled set init` writes a separate `AGENTS.md` into the set. That file is for the coding agent designing cards. The root `AGENTS.md` in this repository is for agents changing the app. They are not the same document.

The generated documents are maintained as Markdown in `crates/store/templates/`. Initialization copies them into the new set folder. Existing sets keep their own instructions and design work.

- `AGENTS.md` covers requests from a single field edit through an entire set, and links to the two design guides. It keeps the technical work: absolute-path CLI examples, rules-text paragraph serialization, a full-checklist audit with render spot-checks, and a 30–45 second progress update cadence for longer work.
- `docs/set-design.md` is non-technical guidance for the set fields: design brief, lore, art direction, themes, and notes. Where the user and set leave a choice open, the defaults are roughly 270 to 290 cards and Limited play. The design brief itself is the `boggled.designBrief` field.
- `docs/card-design.md` is non-technical guidance for designing and revising cards. It asks agents to translate a specific story into a player decision, compare alternative designs for signature cards, and check for interchangeable mechanics across each batch. Face lore explains the connection and a multi-paragraph illustration brief stages it, including for cards awaiting art. It also covers flavor text and how a creature's flying should read in the picture.
- `docs/schema.md` maps the design brief, lore, art direction, and theme lists to their fields in `set.json`. It also covers face metadata and asset paths.

For illustration batches, `AGENTS.md` asks the agent to plan visual variety by face UUID, verify a pilot crop in the target frame, record available generation prompts, and review a contact sheet of the rendered art crops. It also documents how to diagnose blank art and create a compatible PNG copy while retaining the original.

## Adding a card field

If MTGJSON already has the field, use that key. If it is studio data, add it under `boggled` and to `docs/schema.md` in the set scaffold. Bump `schemaVersion` only when old files must be rewritten.
