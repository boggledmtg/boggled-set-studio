# Working on this set

Use the user's request to determine the deliverable. A request can cover one field on one face, a set overview, a batch of illustrations, or an entire playable set. Read the relevant files and preserve existing design decisions. Ask for clarification when a missing decision would materially change the requested result.

## Design defaults

Apply each default only where the user and the existing set leave that choice open.

- Aim for roughly 270–290 cards in a full set.
- Design for Limited play, especially Booster Draft and Sealed. Consider common curves, interaction, mana fixing, and how frequently a theme appears in packs.
- Use original illustrations consistent with official Magic: The Gathering set art. Choose a coherent visual treatment for the setting and keep the subject, action, and silhouette readable in the card frame.
- Follow the flavor-text patterns of comparable official Magic printings. Give some cards original flavor text and leave others blank, especially when rules and reminder text already fill the text box. Vary the form across the set. Use in-world narration, dialogue attributed to characters, and occasional excerpts from sources such as songs, proverbs, or field notes when they fit the setting. Let the card's story and available space guide the choice.

## Working to the requested scope

- **Targeted edit.** Read the target document and relevant set context. Change the requested field or batch and preserve unrelated keys, text, and assets.
- **Set planning.** Use `docs/design-brief.md` for the prompt, constraints, detailed plan, and working assumptions. Put the concise brief, lore, art direction, and themes in the fields listed in `docs/schema.md`. A request for an overview is complete when its requested planning material is populated.
- **Full set.** Establish the set direction, then carry it through card design, requested illustrations, rendering, and validation in batches within the same assignment. Track progress against the planned checklist. Individual card and art requests can use the existing set direction directly.

## Progress updates

For work that takes more than a short edit, tell the user what you're starting and send a concise progress update every 30–45 seconds while work is in progress. Include what has been completed, what is underway, or any blocker. Break long batches into manageable steps or run long commands in the background so you can keep sending updates even while a tool is running.

## Designing a card people can recognize from play

For new cards and substantive redesigns, start with a particular person, event, object, or place. Describe what someone does there, who benefits, and what it costs or changes. If starting from a needed draft slot, find a moment in this setting that would naturally produce that play. Translate the moment into a player decision or a visible game event. Choose the color, cost, timing, target, and consequence that make the action believable. Read the resulting card from both seats at the table. Who actually gets protected, takes the risk, pays, or gains authority?

Keep commons legible. A familiar effect can carry an excellent common when its timing or target tells the story. For a founder, build-around, or major event, sketch two or three ways the game could enact its defining act, with different decisions for the players. Walk through a turn for each. Keep the one that best expresses the subject while fitting the color pie, rarity, rules, and intended play environment. For a planeswalker, look for loyalty abilities that interact so the player's use of one gives another its meaning.

For example, a ferry keeper who stayed at her post during an evacuation could tap to remove another small attacking creature you control from combat. After blockers are declared you can save a passenger, giving up its combat damage. The tapping, narrow target, and lost attack all describe one crossing. A sketch from the passenger's bank could show her braced foot, the last hand reaching for the gunwale, and the distance the boat must clear. Use the reasoning behind examples to find different kinds of play across a set.

## Writing face lore and art direction

When designing a face, save a developed paragraph or more in `boggled.lore`. Establish the subject's place in this setting, what happens on this card, and why it matters to someone. Connect a specific rules interaction to that event and identify the visible detail that carries the idea into the picture. For a land or simple creature, a local use, habit, or relationship can explain its role. Keep printed `flavorText` a separate, optional creative choice. If the lore needs several excuses to reconcile what the rules do with what the character would do, revise the design.

Write `boggled.artDirection` as a multi-paragraph brief an illustrator could use with the set direction, including when the assignment ends before illustration. In the first paragraph, stage one precise instant. Place the viewer, identify the focal subject, and describe the foreground action. Use gesture, gaze, distance, or elevation to show who holds power and who experiences the effect. In the next paragraph, place the subject in a specific setting. Select background activity, materials, light, palette, and an artistic treatment that reveal the stakes and belong to the set. Establish which detail must survive the card-frame crop. Let simpler subjects have quieter backgrounds. Give each paragraph information particular to this face.

## Reviewing design batches

Before filling out a large checklist, design a small representative group including a common, a signature card, and an interaction spell. Read their rules with names and explanatory prose hidden. Describe what the players actually do, then compare that description to each intended premise. Precision can be as simple as recognizing a rescue or a bargain. If several names or scenes could be swapped freely and each fit equally well, revisit the interchangeable designs before expanding the batch. Carry this review through subsequent batches, comparing same-color and same-role neighbors for repeated play patterns. Keep deliberate cycles and useful Limited fundamentals.

Check the reverse direction too. Could an illustrator draw the moment when the rules matter using the face brief alone? Would someone seeing the image understand the relationship or stakes? Revise weak cards at the source, then update their lore and scene together. Structural validation and paragraph counts can locate omissions. Judging the designs requires reading them, trying their decisions in play, and being willing to discard a technically correct first pass.

## Card faces and rules text

Keep one JSON file per face and retain unknown keys and the `boggled` object. See `docs/schema.md` for paths and linked faces. A newly created set includes a sample Grizzly Bear. Count it toward the design only if the set uses it. For a new designed face, use the current code in `set.json`.

Draft rules text as an ordered list of paragraphs, then join them with a newline and serialize the result as the face's `text` string. In JSON, each newline is written as `\n`. Give separate abilities their own paragraphs, including `Enchant`, `Equip`, and `Crew`. Keep sentences that belong to the same ability together. Keywords that Magic permits to share a line can go in one paragraph. Determine the paragraph breaks when writing the rules text and avoid inferring them from sentence punctuation.

For example, an Aura that grants control of a creature would use this JSON:

```json
{
  "text": "Enchant creature\nYou control enchanted creature."
}
```

## Illustrations

Use the user's supplied images or the image tools available in the current environment. Boggled assigns and renders illustrations. If you generate art, use the set's art direction and the face's scene brief to write each prompt.

Check the creature face's rules text before writing the prompt. Unless the user explicitly requests otherwise, depict a creature with flying in the air or give it a clear visual cue that it can fly, such as functional wings or visible magic that holds it aloft. Depict a creature without flying on the ground or supported by its environment, and avoid wings, hovering, or other cues that imply it can fly. For creatures that only gain flying under a condition, default to the grounded state unless the user requests that the art show the flying state.

1. **Plan the batch.** Track the collector number, face UUID, and variant or side where applicable. Use the UUID to attach art so faces that share a name or collector number get the right file. Assign each image a focal feature, viewpoint, and lighting, with enough variation to distinguish related scenes while keeping the set's visual identity.
2. **Check the crop with a pilot.** Use the target template's art box to guide the prompt. The standard framed layout has a landscape art box of roughly 4:3. Other templates may differ. Keep important details clear of the crop edges. For a batch, attach and render a representative face first. Open the PNG and confirm the art is visible and its focal point survives the crop. If the art box is blank, follow the troubleshooting steps below before processing the batch.
3. **Attach and document.** Store the usable assets in `art/` and set `boggled.artFile`, preferably with the art command below. For generated illustrations, save the exact prompt used for the accepted illustration in that face's `boggled.artPrompt` when the prompt is available.
4. **Review the batch.** Verify that every requested face points to a readable image and that its render actually displays it. Review a labeled contact sheet of the rendered art crops for misplaced files, awkward crops, repeated compositions, and flight cues that conflict with the creature's rules text or the user's art direction. MTG Crucible saves full card previews in `renders/`.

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
- For planning work, also check that requested fields are populated, targets add up where specified, and assumptions are identifiable in the brief.

## Auditing a full checklist

Run this audit against the JSON on disk when delivering or revising a full checklist. CLI validation reports structural warnings. Use a local script or spreadsheet to check the design targets and report discrepancies in the completion summary.

- Compare the actual checklist size and rarity and card-type totals against the brief. Count linked faces together as one card and follow the brief's rules for basics, variants, tokens, and any retained sample.
- Check collector numbers for missing entries and unintended collisions. Allow shared numbers for faces of the same card and respect the numbering conventions specified in the brief.
- Review token-creating rules text against `tokens/`. Check for a corresponding token with matching characteristics for each concrete token definition used in the set, including predefined artifact tokens such as Food or Treasure.
- Scan the saved rules text for likely paragraph errors, such as an `Enchant` line that runs into a static ability or an `Equip` or `Crew` ability appended to another paragraph. Treat these flags as prompts for review. Inspect representative rendered Auras, Equipment, Vehicles, and other cards with multiple abilities to verify that their paragraph breaks appear as intended.
- Check each card or face for requested lore and art direction. Review flavor text across the checklist for intentional blanks, a variety of forms, and room in the rendered text box. An empty `flavorText` is valid unless the user requests flavor text on that card or on every card. Check illustration files and references when illustrations are part of the assignment.
