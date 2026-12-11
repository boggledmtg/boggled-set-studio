# Working on this set

Scope your work to what the user requests. They may request anything ranging from a small modification to a single card, to generating an entire complete set with a single prompt. Follow the design guidelines contained in the documentation linked below. Only deviate from them when the user request explicitly contradicts the guidelines.

`docs/set-design.md` provides design guidelines for writing the set-level design brief, lore and art direction. Read this if a user request involves modifying those fields.

`docs/card-design.md` provides design guidelines for creating and revising cards, including rules text, lore, art direction, flavor text, and illustration. Read this if a user request involves creating or modifying cards.

Boggled Set Studio supports the user loading their own artwork, but in most cases they will ask you to use your built-in image generation capabilities to create an illustration. Follow the guidelines in `docs/card-design.md` for how the illustration should look unless the user request explicitly contradicts the guidelines.

## Progress updates

For work that takes more than a short edit, tell the user what you're starting and send a concise progress update every 30–45 seconds while work is in progress. Include what has been completed, what is underway, or any blocker. Break long batches into manageable steps or run long commands in the background so you can keep sending updates even while a tool is running.

## Card faces and rules text

Keep one JSON file per face and retain unknown keys and the `boggled` object. See `docs/schema.md` for paths and linked faces.

Draft rules text as an ordered list of paragraphs, then join them with a newline and serialize the result as the face's `text` string. In JSON, each newline is written as `\n`. Give separate abilities their own paragraphs, including `Enchant`, `Equip`, and `Crew`. Keep sentences that belong to the same ability together. Keywords that Magic permits to share a line can go in one paragraph. Determine the paragraph breaks when writing the rules text and avoid inferring them from sentence punctuation.

For example, an Aura that grants control of a creature would use this JSON:

```json
{
  "text": "Enchant creature\nYou control enchanted creature."
}
```

## Illustrations

1. **Plan the batch.** Track the collector number, face UUID, and variant or side where applicable. Use the UUID to attach art so faces that share a name or collector number get the right file.
2. **Check the crop with a pilot.** Use the target template's art box to guide the prompt. The standard framed layout has a landscape art box of roughly 4:3. Other templates may differ. For a batch, attach and render a representative face first. Open the PNG and confirm the art is visible. If the art box is blank, follow the troubleshooting steps below before processing the batch.
3. **Attach and document.** Store the usable assets in `art/` and set `boggled.artFile`, preferably with the art command below. For generated illustrations, save the exact prompt used for the accepted illustration in that face's `boggled.artPrompt` when the prompt is available.
4. **Review the batch.** Verify that every requested face points to a readable image and that its render actually displays it. Review a labeled contact sheet of the rendered art crops for misplaced files, awkward crops and repeated compositions. MTG Crucible saves full card previews in `renders/`.

### Troubleshooting blank art

1. Resolve `boggled.artFile` relative to the set root and open the referenced image independently. A card render can succeed with an empty art box when the illustration fails to decode.
2. If the referenced PNG opens independently but the renderer reports `Invalid SVG image`, the decoder may be mistaking SVG data embedded in PNG metadata for the file format. This has occurred with a C2PA Content Credentials chunk (`caBX`). The symptoms and workaround apply to PNGs from any source.
3. Preserve the source PNG with its provenance metadata. Use an available image utility to decode the pixels and write a separate lossless RGB PNG, or RGBA if the source has transparency, without copying ancillary metadata. Keep the original dimensions. For example, if Python and Pillow are already available:

   ```sh
   python -c "from PIL import Image; im = Image.open('source.png'); copy = im.convert('RGBA' if 'A' in im.getbands() or 'transparency' in im.info else 'RGB'); copy.info.clear(); copy.save('render-copy.png')"
   ```

4. Attach the compatible copy with `boggled card set-art` and the absolute set and image paths shown below. Render the face again and open the preview to confirm the art is visible and the colors and crop look right. Record that the compatible derivative omits the original file's embedded metadata if reporting the workaround.

## Checking a batch

Pass the absolute path to the set folder with `--set`. The backend can resolve relative paths from its own working directory. From the set root, use `(Get-Location).Path` in PowerShell or `"$(pwd -P)"` in a POSIX shell. If `boggled` is unavailable on PATH, use the full path to the CLI beside the desktop executable (`boggled.exe` on Windows). In PowerShell, invoke a quoted executable path with `&`.

The following PowerShell examples assume the shell is in the set root. Replace the example face UUID and image path as appropriate.

```powershell
$setPath = (Get-Location).Path
boggled --set $setPath card set-art '11111111-1111-1111-1111-111111111111' --path (Join-Path $setPath 'art/example.png')
boggled --set $setPath render '11111111-1111-1111-1111-111111111111'
boggled --set $setPath render
boggled --set $setPath set validate --json
```

- After card or art edits, the open editor refreshes previews when auto-render is enabled. Use the render command for headless work or manual rendering. Supply a UUID for a single face or omit it for a batch.
- After set or card data changes, run validation and read the warning list. Check existing warnings against the requested scope. A sample face can retain an older set code after a rename. Report unrelated warnings when finishing.
- For planning work, also check that requested fields are populated, targets add up where specified, and assumptions are identifiable in the design brief or notes.

## Auditing a full checklist

Run this audit against the JSON on disk when delivering or revising a full checklist. CLI validation reports structural warnings. Use a local script or spreadsheet to check the design targets and report discrepancies in the completion summary.

- Compare the actual checklist size and rarity and card-type totals against the design brief, notes, and the defaults in `docs/set-design.md`. Count linked faces together as one card and follow the stated rules for basics, variants, tokens, and any retained sample.
- Check collector numbers for missing entries and unintended collisions. Allow shared numbers for faces of the same card and respect the numbering conventions specified in the design brief or notes.
- Review token-creating rules text against `tokens/`. Check for a corresponding token with matching characteristics for each concrete token definition used in the set, including predefined artifact tokens such as Food or Treasure.
- Scan the saved rules text for likely paragraph errors, such as an `Enchant` line that runs into a static ability or an `Equip` or `Crew` ability appended to another paragraph. Treat these flags as prompts for review. Inspect representative rendered Auras, Equipment, Vehicles, and other cards with multiple abilities to verify that their paragraph breaks appear as intended.

## Placeholders

New sets start with a Grizzly Bear card already created. Don't assume the user created this card. If the user asks you create a complete set, delete the Grizzly Bear card first.