import { useRef, useState, type KeyboardEvent } from "react";
import type { StructuredAbilities } from "mtg-crucible/parser";
import type { Draft } from "./api";
import { faceTemplates, hasSeparateFaces, isLinked, isTokenFace } from "./layouts";
import { CARD_TYPES, SUBTYPES, SUPERTYPES } from "./type-words";
import { shortcutAria, shortcutLabel } from "./shortcuts";

function TypeLine({
  value,
  saved,
  onChange,
  onBlur,
}: {
  value: string;
  saved: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const spot = wordAt(value, caret);
  const pool = spot.subtype ? SUBTYPES : [...SUPERTYPES, ...CARD_TYPES];
  const matches = spot.word.length === 0
    ? []
    : pool
        .filter((item) => item.toLowerCase().startsWith(spot.word.toLowerCase()) && item.toLowerCase() !== spot.word.toLowerCase())
        .slice(0, 8);
  const shown = open && matches.length > 0;

  function remember(element: HTMLInputElement) {
    setCaret(element.selectionStart ?? element.value.length);
  }

  function choose(choice: string) {
    const next = value.slice(0, spot.start) + choice + value.slice(spot.end);
    onChange(next);
    const pos = spot.start + choice.length;
    setCaret(pos);
    setOpen(false);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input && input === document.activeElement) input.setSelectionRange(pos, pos);
    });
  }

  return (
    <label className="field wide type-field">
      <span>Type</span>
      <input
        ref={inputRef}
        aria-label="Type"
        aria-autocomplete="list"
        aria-expanded={shown}
        value={value}
        data-saved={saved}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          onChange(event.target.value);
          remember(event.currentTarget);
          setOpen(true);
          setActive(0);
        }}
        onSelect={(event) => remember(event.currentTarget)}
        onKeyUp={(event) => remember(event.currentTarget)}
        onClick={(event) => remember(event.currentTarget)}
        onFocus={(event) => {
          remember(event.currentTarget);
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          onBlur();
        }}
        onKeyDown={(event) => {
          if (!shown) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => (index + 1) % matches.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => (index + matches.length - 1) % matches.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            choose(matches[Math.min(active, matches.length - 1)] ?? "");
          } else if (event.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {shown && (
        <ul className="type-suggest" role="listbox" aria-label="Type suggestions">
          {matches.map((item, index) => (
            <li key={`${item}-${index}`}>
              <button
                type="button"
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(item);
                }}
              >
                {item}
              </button>
            </li>
          ))}
        </ul>
      )}
    </label>
  );
}

function wordAt(value: string, caret: number) {
  const index = Math.max(0, Math.min(caret, value.length));
  let start = index;
  while (start > 0 && !isTypeBreak(value[start - 1])) start -= 1;
  let end = index;
  while (end < value.length && !isTypeBreak(value[end])) end += 1;
  const before = value.slice(0, start);
  const subtype = before.includes("\u2014") || before.includes(" - ") || /(?:^|\s)-\s*$/.test(before);
  return { start, end, word: value.slice(start, end), subtype };
}

function isTypeBreak(ch: string) {
  return ch === " " || ch === "\n" || ch === "\u2014" || ch === "-";
}

function emphasize(event: KeyboardEvent<HTMLTextAreaElement>, change: (value: string) => void) {
  const tag = event.key.toLowerCase();
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
    event.nativeEvent.isComposing || (tag !== "i" && tag !== "b")) return;
  event.preventDefault();
  const field = event.currentTarget;
  const { value, selectionStart: start, selectionEnd: end } = field;
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  let from = start;
  let through = end;
  let replacement = value.slice(start, end);
  let selectionStart = start;
  let selectionEnd = end;
  if (start >= open.length && value.slice(start - open.length, start) === open && value.startsWith(close, end)) {
    from -= open.length;
    through += close.length;
    selectionStart -= open.length;
    selectionEnd -= open.length;
  } else if (replacement.startsWith(open) && replacement.endsWith(close)) {
    replacement = replacement.slice(open.length, -close.length);
    selectionEnd = start + replacement.length;
  } else {
    replacement = open + replacement + close;
    selectionStart += open.length;
    selectionEnd += open.length;
  }
  field.setRangeText(replacement, from, through);
  field.setSelectionRange(selectionStart, selectionEnd);
  change(field.value);
}

export function TextField({
  label,
  value,
  saved,
  onChange,
  onBlur,
  disabled,
  wide,
  multiline,
  formatted,
  os,
}: {
  label: string;
  value: string;
  saved: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  disabled?: boolean;
  wide?: boolean;
  multiline?: boolean;
  formatted?: boolean;
  os?: string;
}) {
  return (
    <label className={wide ? "field wide" : "field"}>
      <span>{label}</span>
      {multiline ? (
        <textarea
          aria-label={label}
          value={value}
          data-saved={saved}
          disabled={disabled}
          rows={3}
          aria-keyshortcuts={formatted && os ? `${shortcutAria(os, "B")} ${shortcutAria(os, "I")}` : undefined}
          onKeyDown={formatted ? (event) => emphasize(event, onChange) : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      ) : (
        <input
          aria-label={label}
          value={value}
          data-saved={saved}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      )}
    </label>
  );
}

export type FieldUpdate = (key: keyof Draft, value: string, immediate?: boolean) => void;

export function CardFields({ draft, saved, update, flush, os }: {
  draft: Draft;
  saved: Draft;
  update: FieldUpdate;
  flush: () => void;
  os: string;
}) {
  const field = (key: keyof Draft, label: string, wide = false, multiline = false) => (
    <TextField label={label} value={draft[key]} saved={saved[key]} wide={wide} multiline={multiline}
      formatted={key === "text" || key === "flavorText"} os={os}
      onChange={(value) => update(key, value)} onBlur={flush} />
  );
  const type = draft.type.toLowerCase();
  const token = isTokenFace(draft.layout, draft.type);
  const template = draft.template || draft.layout;
  const parsed: StructuredAbilities | undefined = draft.rulesData ? JSON.parse(draft.rulesData) : undefined;
  const savedRules: StructuredAbilities | undefined = saved.rulesData ? JSON.parse(saved.rulesData) : undefined;
  const special = template !== "normal" && template !== "token" && !isLinked(template) ? template :
    parsed?.kind ?? (/\bplaneswalker\b/.test(type) ? "planeswalker" :
      /\bsaga\b/.test(type) ? "saga" : /\bclass\b/.test(type) ? "class" :
      /\bcase\b/.test(type) ? "case" : "");
  const setRules = (rules: StructuredAbilities) => update("rulesData", JSON.stringify(rules));
  const select = (key: keyof Draft, label: string, options: readonly (readonly [string, string])[]) => (
    <label className="field">
      <span>{label}</span>
      <select value={draft[key]} data-saved={saved[key]} onChange={(event) => update(key, event.target.value, true)}>
        {options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select>
    </label>
  );
  return (
    <div className="fields">
      {field("name", "Name", true)}
      <TypeLine value={draft.type} saved={saved.type} onChange={(value) => update("type", value)} onBlur={flush} />
      {!token && field("manaCost", "Mana cost")}
      {token && <fieldset className="frame-options wide">
        <legend>Token colors</legend>
        {([["W", "White"], ["U", "Blue"], ["B", "Black"], ["R", "Red"], ["G", "Green"]] as const)
          .map(([code, label]) => <label key={code}>
            <input type="checkbox" checked={draft.colors.includes(code)} onChange={(event) => {
              const colors = "WUBRG".split("").filter((color) =>
                color === code ? event.target.checked : draft.colors.includes(color),
              );
              update("colors", colors.join(""), true);
            }} />{label}
          </label>)}
      </fieldset>}
      {hasSeparateFaces(draft.layout) && field("colorIndicator", "Color indicator (WUBRG)")}
      {select("rarity", "Rarity", [["common", "Common"], ["uncommon", "Uncommon"], ["rare", "Rare"], ["mythic", "Mythic"]])}
      {hasSeparateFaces(draft.layout) && select("template", "Face template", [
        ["", "Automatic"], ...faceTemplates.map(([id, title]) => [id, title] as const),
      ])}
      {/\bcreature\b|\bvehicle\b/.test(type) && <>{field("power", "Power")}{field("toughness", "Toughness")}</>}
      {(special.startsWith("planeswalker") || /\bplaneswalker\b/.test(type)) && field("loyalty", "Starting loyalty")}
      {(special === "battle" || /\bbattle\b/.test(type)) && field("defense", "Defense")}
      <p className="format-help wide">Use {shortcutLabel(os, "B")} for bold or {shortcutLabel(os, "I")} for italics in rules and flavor text.</p>
      {(special !== "planeswalker" && special !== "planeswalker_tall" || draft.text) && field("text", "Rules", true, true)}
      <StructuredRules kind={special} rules={parsed} savedRules={savedRules} update={setRules} flush={flush} os={os} />
      {field("flavorText", "Flavor", true, true)}
      {field("number", "Collector number")}
      {field("artist", "Artist")}
      <fieldset className="frame-options wide">
        <legend>Frame effects</legend>
        {(["snow", "devoid", "nyx"] as const).map((effect) => {
          const current = draft.frameEffect.split(",").filter(Boolean);
          return <label key={effect}>
            <input type="checkbox" checked={current.includes(effect)}
              onChange={(event) => update("frameEffect", (event.target.checked ? [...current, effect] :
                current.filter((value) => value !== effect)).join(","), true)} />
            {effect[0].toUpperCase() + effect.slice(1)}
          </label>;
        })}
      </fieldset>
      {field("designNotes", "Notes", true, true)}
    </div>
  );
}

function StructuredRules({ kind, rules, savedRules, update, flush, os }: {
  kind: string;
  rules?: StructuredAbilities;
  savedRules?: StructuredAbilities;
  update: (rules: StructuredAbilities) => void;
  flush: () => void;
  os: string;
}) {
  const field = (label: string, value: string, saved: string | undefined, change: (value: string) => void, multiline = false) =>
    <TextField label={label} value={value} saved={saved ?? ""} onChange={change} onBlur={flush} wide={multiline} multiline={multiline} formatted={multiline} os={os} />;

  switch (kind) {
    case "planeswalker":
    case "planeswalker_tall": {
      const abilities = rules?.kind === "planeswalker" ? rules.loyaltyAbilities : [];
      const saved = savedRules?.kind === "planeswalker" ? savedRules.loyaltyAbilities : [];
      const count = Math.max(kind === "planeswalker_tall" ? 4 : 3, abilities.length);
      return Array.from({ length: count }, (_, index) => {
        const ability = abilities[index] ?? { cost: "", text: "" };
        const change = (key: "cost" | "text", value: string) => {
          const rows = Array.from({ length: count }, (_, row) => abilities[row] ?? { cost: "", text: "" });
          rows[index] = { ...ability, [key]: value };
          update({ kind: "planeswalker", loyaltyAbilities: rows });
        };
        return <fieldset className="rule-group wide" key={index}><legend>Ability {index + 1}</legend>
          {field("Loyalty cost", ability.cost, saved[index]?.cost, (value) => change("cost", value))}
          {field("Ability text", ability.text, saved[index]?.text, (value) => change("text", value), true)}
        </fieldset>;
      });
    }
    case "saga": {
      const chapters = rules?.kind === "saga" ? rules.chapters : [];
      const saved = savedRules?.kind === "saga" ? savedRules.chapters : [];
      const count = Math.max(4, chapters.length);
      return Array.from({ length: count }, (_, index) => {
        const chapter = chapters[index] ?? { chapterNumbers: [index + 1], text: "" };
        const change = (patch: Partial<typeof chapter>) => {
          const rows = Array.from({ length: count }, (_, row) => chapters[row] ?? { chapterNumbers: [row + 1], text: "" });
          rows[index] = { ...chapter, ...patch };
          update({ kind: "saga", chapters: rows });
        };
        return <fieldset className="rule-group wide" key={index}><legend>Chapter ability {index + 1}</legend>
          <ChapterNumbers numbers={chapter.chapterNumbers} onCommit={(chapterNumbers) => change({ chapterNumbers })} />
          {field("Chapter text", chapter.text, saved[index]?.text, (text) => change({ text }), true)}
        </fieldset>;
      });
    }
    case "class": {
      const levels = rules?.kind === "class" ? rules.classLevels : [];
      const saved = savedRules?.kind === "class" ? savedRules.classLevels : [];
      return [1, 2, 3].map((level, index) => {
        const row = levels[index] ?? { level, cost: "", text: "" };
        const change = (key: "cost" | "text", value: string) => {
          const rows = [1, 2, 3].map((item, i) => levels[i] ?? { level: item, cost: "", text: "" });
          rows[index] = { ...row, [key]: value };
          update({ kind: "class", classLevels: rows });
        };
        return <fieldset className="rule-group wide" key={level}><legend>Level {level}</legend>
          {level > 1 && field("Level cost", row.cost, saved[index]?.cost, (value) => change("cost", value))}
          {field("Level text", row.text, saved[index]?.text, (value) => change("text", value), true)}
        </fieldset>;
      });
    }
    case "leveler": {
      const levels = rules?.kind === "leveler" ? rules.creatureLevels : [];
      const saved = savedRules?.kind === "leveler" ? savedRules.creatureLevels : [];
      const defaults = [
        { level: [1, 3], power: "", toughness: "", rulesText: "" },
        { level: [4, 99], power: "", toughness: "", rulesText: "" },
      ];
      return defaults.map((fallback, index) => {
        const row = levels[index] ?? fallback;
        const change = (patch: Partial<typeof row>) => {
          const rows = defaults.map((item, i) => levels[i] ?? item);
          rows[index] = { ...row, ...patch };
          update({ kind: "leveler", creatureLevels: rows });
        };
        return <fieldset className="rule-group wide" key={index}><legend>Level range {index + 1}</legend>
          {field("From level", String(row.level[0]), String(saved[index]?.level[0] ?? fallback.level[0]),
            (value) => change({ level: [Number(value) || 0, row.level[1]] }))}
          {field("Through level (99 for no limit)", String(row.level[1]), String(saved[index]?.level[1] ?? fallback.level[1]),
            (value) => change({ level: [row.level[0], Number(value) || 0] }))}
          {field("Level power", row.power, saved[index]?.power, (power) => change({ power }))}
          {field("Level toughness", row.toughness, saved[index]?.toughness, (toughness) => change({ toughness }))}
          {field("Level rules", row.rulesText, saved[index]?.rulesText, (rulesText) => change({ rulesText }), true)}
        </fieldset>;
      });
    }
    case "prototype": {
      const prototype = rules?.kind === "prototype" ? rules.prototype : { manaCost: "", power: "", toughness: "" };
      const saved = savedRules?.kind === "prototype" ? savedRules.prototype : undefined;
      return ([
        ["manaCost", "Prototype cost"], ["power", "Prototype power"], ["toughness", "Prototype toughness"],
      ] as const).map(([key, label]) => <div key={key}>
        {field(label, prototype[key], saved?.[key], (value) => update({ kind, prototype: { ...prototype, [key]: value } }))}
      </div>);
    }
    case "mutate":
      return field("Mutate cost", rules?.kind === "mutate" ? rules.mutateCost : "",
        savedRules?.kind === "mutate" ? savedRules.mutateCost : undefined,
        (mutateCost) => update({ kind, mutateCost }));
    case "case": {
      const caseConditions = rules?.kind === "case" ? rules.caseConditions : { toSolve: "", solved: "" };
      const saved = savedRules?.kind === "case" ? savedRules.caseConditions : undefined;
      return ([
        ["toSolve", "To solve"], ["solved", "Solved"],
      ] as const).map(([key, label]) => <div className="wide" key={key}>
        {field(label, caseConditions[key], saved?.[key], (value) => update({ kind, caseConditions: { ...caseConditions, [key]: value } }), true)}
      </div>);
    }
    default:
      return null;
  }
}

function ChapterNumbers({ numbers, onCommit }: {
  numbers: number[];
  onCommit: (numbers: number[]) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return <TextField label="Chapter numbers" value={editing ?? numbers.join(", ")}
    saved={numbers.join(", ")} onChange={setEditing} onBlur={() => {
      if (editing === null) return;
      const parsed = editing.split(",").map(Number).filter((number) => Number.isInteger(number) && number > 0 && number <= 20);
      if (parsed.length) onCommit(parsed);
      setEditing(null);
    }} />;
}
