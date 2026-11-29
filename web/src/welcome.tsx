import { useRef, useState } from "react";
import type { RecentSet } from "./api";
import { defaultSetIcons } from "./set-icons";

export type ImportFormat = "bss" | "mse";

function modifiedDate(value: RecentSet["lastModified"]): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function Welcome({ recent, busy, create, open, importPath, importFile, browse, notice }: {
  recent: RecentSet[];
  busy: boolean;
  create: () => void;
  open: (path: string) => void;
  importPath: (path: string, format: ImportFormat) => void;
  importFile: (file: File) => void;
  browse?: (format: ImportFormat) => Promise<string | null>;
  notice: React.ReactNode;
}) {
  const [format, setFormat] = useState<ImportFormat | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [path, setPath] = useState("");
  const [typeRequired, setTypeRequired] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function choose(next: ImportFormat) {
    setFormat(next);
    setChoosing(false);
    setTypeRequired(false);
    if (browse) {
      void browse(next).then((selection) => {
        if (!selection) return;
        setPath(selection);
        importPath(selection, next);
      });
    } else if (next === "mse") {
      fileInput.current?.click();
    } else {
      input.current?.focus();
    }
  }

  return (
    <main className="welcome">
      <img className="welcome-easel easel-icon" src="/brushstroke-easel.png" alt="" />
      <h1>Boggled Set Studio</h1>
      <div className="welcome-options">
        <button className="welcome-new" type="button" disabled={busy} onClick={create}>New Set</button>
        <form className="welcome-import" onSubmit={(event) => {
          event.preventDefault();
          if (busy || !path.trim()) return;
          if (format) importPath(path.trim(), format);
          else {
            setChoosing(true);
            setTypeRequired(true);
          }
        }}>
          <div className="welcome-import-heading">
            <h2>Import</h2>
            <span className="import-help">
              <button type="button" aria-label="Supported import formats" aria-describedby="import-help">?</button>
              <span id="import-help" role="tooltip">BSS set folders and Magic Set Editor (.mse-set) files are supported.</span>
            </span>
          </div>
          <label htmlFor="welcome-source">Select file or folder</label>
          <div className="path-row">
            <input id="welcome-source" ref={input} value={path} disabled={busy} autoComplete="off"
              onChange={(event) => setPath(event.target.value)} />
            <button type="button" disabled={busy} aria-expanded={choosing}
              onClick={() => setChoosing((open) => !open)}>Browse</button>
            <button type="submit" hidden tabIndex={-1}>Import selection</button>
          </div>
          {choosing && <div className="import-choices">
            <button type="button" onClick={() => choose("bss")}>BSS set folder</button>
            <button type="button" onClick={() => choose("mse")}>MSE set file</button>
          </div>}
          {typeRequired && <p role="alert">Choose an import type first.</p>}
          {!browse && format === "bss" && <p>Enter the set folder path and press Enter.</p>}
          <input ref={fileInput} type="file" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            setPath(file.name);
            importFile(file);
          }} />
        </form>
      </div>
      {notice}
      <section className="recent-sets" aria-labelledby="recent-heading">
        <h2 id="recent-heading">Recently Opened</h2>
        {recent.length === 0 ? <p>No sets opened yet.</p> : <ul>
          {recent.map((set) => <li key={set.path}>
            <button type="button" className="recent-set" title={set.path} disabled={busy} onClick={() => open(set.path)}>
              <img src={set.icon || defaultSetIcons.common} alt="" />
              <span className="recent-set-info">
                <strong>{set.name} ({set.code})</strong>
                <span>{set.cards} {set.cards === 1 ? "card" : "cards"}</span>
                <span>Last modified {modifiedDate(set.lastModified)}</span>
              </span>
            </button>
          </li>)}
        </ul>}
      </section>
    </main>
  );
}
