# Set folder reference

## Set-level fields

Read `set.json` for the current set name, code, and creative direction. Keep existing keys when editing JSON. The editable fields below live inside its `boggled` object.

| Key | Value | Purpose |
| --- | --- | --- |
| `designBrief` | string | Concise summary of the set and its play experience. Keep the detailed plan and original prompt in `docs/design-brief.md`. |
| `lore` | string | Current setting, characters, and story. |
| `artDirection` | string | Current visual style, motifs, and illustration guidance. |
| `themes` | array of strings | Creative themes such as winter folklore. |
| `mechanicalThemes` | array of strings | Gameplay themes such as Auras matter. |
| `notes` | string | Additional set notes. |

Record planned counts in the Markdown brief. Top-level `baseSetSize` and `totalSetSize` are MTGJSON metadata for the base and total set sizes. The editor initializes them to zero. A planning request alone can leave them at their current values. `boggled.lastModified` is a Unix timestamp in milliseconds.

## Faces and assets

Store each card face in `cards/<uuid>.json` and each token face in `tokens/<uuid>.json`. The face's `setCode` matches the set's top-level `code`. For a linked layout, give the faces the same layout, sides `a` and `b`, and reciprocal `otherFaceIds` arrays containing the other face's UUID. Editor and CLI card updates derive mana value, colors, color identity, and type arrays. Keep those values consistent when editing JSON directly.

Face-level studio fields include `boggled.lore`, `boggled.artDirection`, `boggled.designNotes`, and `boggled.artPrompt`. Use `boggled.artDirection` for the scene brief and `boggled.artPrompt` for the exact prompt used to generate the accepted illustration. The illustration path in `boggled.artFile` and the card preview path in `boggled.renderFile` are relative to the set root.

The default editable text fields are lore, art direction, and notes for each scope. A set can configure the displayed fields under `boggled.textFields.set` and `boggled.textFields.cards`. Additional field values live under `boggled.customText` on the applicable document. Preserve unknown fields and write JSON in UTF-8.
