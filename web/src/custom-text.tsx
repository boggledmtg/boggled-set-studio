import { useState } from "react";
import { TextField } from "./card-fields";
import { textDraftKey, type TextDraft, type TextDraftKey, type TextFieldDefinition, type TextFields, type TextScope } from "./text-fields";

export function CustomTextInputs({ fields, draft, saved, update, flush }: {
  fields: TextFieldDefinition[];
  draft: TextDraft;
  saved: TextDraft;
  update: (key: TextDraftKey, value: string) => void;
  flush: () => void;
}) {
  return fields.map(({ key, label }) => {
    const field = textDraftKey(key);
    return <TextField key={key} label={label} value={draft[field] ?? ""} saved={saved[field] ?? ""}
      onChange={(value) => update(field, value)} onBlur={flush} wide multiline />;
  });
}

export function ManageTextFields({ fields, busy, change }: {
  fields: TextFields;
  busy: boolean;
  change: (scope: TextScope, change: { label: string } | { key: string }) => void;
}) {
  const [scope, setScope] = useState<TextScope>("cards");
  const [label, setLabel] = useState("");
  return (
    <fieldset className="text-field-manager wide" disabled={busy}>
      <legend>Manage text fields</legend>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!label.trim()) return;
        change(scope, { label: label.trim() });
        setLabel("");
      }}>
        <label>Applies to <select value={scope} onChange={(event) => setScope(event.target.value as TextScope)}>
          <option value="cards">Cards and tokens</option>
          <option value="set">Set</option>
        </select></label>
        <label className="field">Field name <input value={label} onChange={(event) => setLabel(event.target.value)} /></label>
        <button type="submit" disabled={!label.trim()}>Add text field</button>
      </form>
      {(["set", "cards"] as const).map((scope) => (
        <div key={scope}>
          <strong>{scope === "set" ? "Set fields" : "Card and token fields"}</strong>
          <ul>
            {fields[scope].map(({ key, label }) => <li key={key}>
              <span>{label}</span>
              <button type="button" aria-label={`Remove ${label} from ${scope === "set" ? "set" : "cards"}`}
                onClick={() => change(scope, { key })}>Remove</button>
            </li>)}
          </ul>
        </div>
      ))}
    </fieldset>
  );
}
