import type { RecentSet } from "./api";
import { defaultSetIcons } from "./set-icons";

export function Welcome({ recent, busy, create, open, importSet, notice }: {
  recent: RecentSet[];
  busy: boolean;
  create: () => void;
  open: (path: string) => void;
  importSet: () => void;
  notice: React.ReactNode;
}) {
  return (
    <main className="welcome">
      <img className="welcome-easel easel-icon" src="/brushstroke-easel.png" alt="" />
      <h1>Boggled Set Studio</h1>
      <div className="welcome-options">
        <button type="button" disabled={busy} onClick={create}>New Set</button>
        <div className="welcome-import">
          <button type="button" disabled={busy} onClick={importSet}>Import</button>
          <span className="import-help">
            <button type="button" aria-label="Supported import formats" aria-describedby="import-help">?</button>
            <span id="import-help" role="tooltip">BSS set folders and Magic Set Editor (.mse-set) files are supported.</span>
          </span>
        </div>
      </div>
      {notice}
      <section className="recent-sets" aria-labelledby="recent-heading">
        <h2 id="recent-heading">Recently Opened</h2>
        {recent.length === 0 ? <p>No sets opened yet.</p> : <ul>
          {recent.map((set) => <li key={set.path}>
            <button type="button" className="recent-set" title={set.path} disabled={busy} onClick={() => open(set.path)}>
              <img src={set.icon || defaultSetIcons.common} alt="" />
              <span className="recent-set-info">
                <span><strong>{set.name} ({set.code})</strong> - <em>{set.cards} {set.cards === 1 ? "card" : "cards"}</em></span>
                <span>Last opened {set.lastOpened === null ? "unknown" : new Date(set.lastOpened).toLocaleDateString()}</span>
              </span>
            </button>
          </li>)}
        </ul>}
      </section>
    </main>
  );
}
