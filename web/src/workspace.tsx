import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CardListEntry, CardSummary, Draft, SetDraft } from "./api";
import { changeGrid, initialGrid, type Grid, type GridChange } from "./card-columns";
import { CardFields, TextField, type FieldUpdate } from "./card-fields";
import { CardList } from "./card-list";
import { TerminalPane, type TerminalTransport } from "./terminal";
import { cardListShortcut, type CardListCommand } from "./shortcuts";
import { defaultSetIcons, setRarities, type SetIcons, type SetRarity } from "./set-icons";
import { CustomTextInputs, ManageTextFields } from "./custom-text";
import type { TextFields, TextScope } from "./text-fields";

const titles = {
  preview: "Card Preview",
  fields: "Card Fields",
  cards: "Card List",
  setInfo: "Set Info",
  keywords: "Keywords",
  statistics: "Placeholder",
  terminal: "Terminal",
};
export type Pane = keyof typeof titles;
const panes = Object.keys(titles) as Pane[];

export type WorkspaceId = "cards" | "set" | "statistics";
const workspaceLabels: Record<WorkspaceId, string> = { cards: "Cards", set: "Set", statistics: "Statistics" };
const workspaceGroups: Record<WorkspaceId, readonly Pane[]> = {
  cards: ["preview", "fields", "cards"],
  set: ["setInfo", "keywords"],
  statistics: ["statistics"],
};

type Picture = { image: Blob; name: string };
type View = {
  selected: string | null;
  loadedCard: string | null;
  selection: string[];
  supported: boolean;
  draft: Draft;
  saved: Draft;
  picture: Picture | null;
  previewError: string;
  cards: CardListEntry[];
  faces: CardSummary[];
  cardGrid: Grid;
  setDraft: SetDraft;
  setSaved: SetDraft;
  setIcons: SetIcons;
  textFields: TextFields;
  changingTextFields: boolean;
  hasSet: boolean;
  unsaved: boolean;
  os: string;
  cardCounts: { total: number; selected: number };
};
type Action =
  | { type: "field"; card: string | null; key: keyof Draft; value: string; immediate?: boolean; seq: number }
  | { type: "set-field"; key: keyof SetDraft; value: string; seq: number }
  | { type: "flush-set" }
  | { type: "set-icon"; rarity: SetRarity; file: File }
  | { type: "text-field"; scope: TextScope; change: { label: string } | { key: string } }
  | { type: "select"; id: string | null; ids?: string[] }
  | { type: "new-card" }
  | { type: "delete-cards" }
  | { type: CardListCommand }
  | { type: "illustrate" }
  | { type: "preload"; id: string }
  | { type: "grid"; edit: GridChange; seq: number }
  | { type: "flush" }
  | { type: "save" }
  | { type: "history"; kind: "undo" | "redo" }
  | { type: "input"; value: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "listen" };
type PendingAction = Extract<Action, { seq: number }>;
type Message = Action | { type: "ready" | "dock" | "close" | "hide" } |
  { type: "view"; view: Partial<View>; ack: number } |
  { type: "output"; bytes: Uint8Array } | { type: "terminal-reset" };

type Connection = {
  bus: BroadcastChannel;
  window?: Window;
  channel: string;
  ready: boolean;
  openedAt: number;
  ack: number;
  unsubscribe?: () => void;
  sent?: Partial<View>;
  sentAck?: number;
};

type Props = {
  view: View;
  transport: TerminalTransport | null;
  workspace: WorkspaceId;
  openPanes: Record<Pane, boolean>;
  hide: (pane: Pane) => void;
  update: FieldUpdate;
  flush: () => void;
  updateSet: (key: keyof SetDraft, value: string) => void;
  flushSet: () => void;
  uploadSetIcon: (rarity: SetRarity, file: File) => void;
  changeTextField: (scope: TextScope, change: { label: string } | { key: string }) => void;
  choose: (id: string | null, ids?: string[]) => void;
  newCard: () => void;
  deleteCards: () => void;
  cardListCommand: (action: CardListCommand) => void;
  illustrate: () => void;
  preload: (id: string) => void;
  changeCardGrid: (edit: GridChange) => void;
  save: () => void;
  history: (kind: "undo" | "redo") => void;
  report: (error: string) => void;
};

const native = () => "__TAURI_INTERNALS__" in window;

export function textEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(".terminal")) return true;
  if (target.closest("input, textarea, select")) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

export function Workspace(props: Props) {
  const connections = useRef<Partial<Record<Pane, Connection>>>({});
  const [, redraw] = useState(0);
  const refresh = () => redraw((version) => version + 1);
  const latest = useRef(props);
  latest.current = props;
  const [sizes, setSizes] = useState<Record<Pane, number>>({
    preview: 22, fields: 24, cards: 30, setInfo: 34, keywords: 22, statistics: 22, terminal: 24,
  });
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const opened = [...workspaceGroups[props.workspace], "terminal" as Pane].filter((pane) => props.openPanes[pane]);
  const shown = opened.filter((pane) => !connections.current[pane]?.ready);

  function drop(pane: Pane, tellChild: boolean) {
    const connection = connections.current[pane];
    if (!connection) return;
    delete connections.current[pane];
    connection.unsubscribe?.();
    if (tellChild) {
      connection.bus.postMessage({ type: "close" } satisfies Message);
      connection.window?.close();
    }
    connection.bus.close();
    refresh();
  }

  function relayTerminal(connection: Connection) {
    if (connection.unsubscribe) return;
    connection.unsubscribe = latest.current.transport?.subscribe((bytes) =>
      connection.bus.postMessage({ type: "output", bytes } satisfies Message),
    );
  }

  function popout(pane: Pane) {
    if (connections.current[pane]) return;
    const channel = crypto.randomUUID();
    const bus = new BroadcastChannel(`boggled-pane-${channel}`);
    const connection: Connection = { bus, channel, ready: false, openedAt: Date.now(), ack: 0 };
    connections.current[pane] = connection;
    bus.onmessage = ({ data }: MessageEvent<Message>) => {
      if (connections.current[pane] !== connection) return;
      const { view, update, updateSet, flushSet, choose, preload, changeCardGrid, flush, history, transport, save, newCard, deleteCards, cardListCommand, illustrate, hide } = latest.current;
      switch (data.type) {
        case "ready": connection.ready = true; connection.sent = undefined; refresh(); break;
        case "dock": drop(pane, true); break;
        case "hide": hide(pane); drop(pane, false); break;
        case "field":
          if (pane === "fields" && view.selected === data.card) update(data.key, data.value, data.immediate);
          connection.ack = data.seq;
          refresh();
          break;
        case "set-field":
          if (pane === "setInfo") updateSet(data.key, data.value);
          connection.ack = data.seq;
          refresh();
          break;
        case "flush": if (pane === "fields") flush(); break;
        case "flush-set": if (pane === "setInfo") flushSet(); break;
        case "set-icon": if (pane === "setInfo") latest.current.uploadSetIcon(data.rarity, data.file); break;
        case "text-field": if (pane === "setInfo") latest.current.changeTextField(data.scope, data.change); break;
        case "save": save(); break;
        case "select":
          if (pane === "cards" || (data.ids === undefined && data.id && pane !== "terminal" &&
            view.faces.some((face) => face.uuid === data.id))) {
            choose(data.id, data.ids);
          }
          break;
        case "new-card": if (pane === "cards") newCard(); break;
        case "delete-cards": if (pane === "cards") deleteCards(); break;
        case "copy-cards":
        case "paste-cards":
        case "select-all-cards": if (pane === "cards") cardListCommand(data.type); break;
        case "illustrate": if (pane === "fields") illustrate(); break;
        case "preload": if (pane === "cards") preload(data.id); break;
        case "grid":
          if (pane === "cards") {
            changeCardGrid(data.edit);
            connection.ack = data.seq;
            refresh();
          }
          break;
        case "history": if (pane !== "terminal") history(data.kind); break;
        case "listen": if (pane === "terminal" && connection.ready) relayTerminal(connection); break;
        case "resize": if (pane === "terminal" && connection.ready) transport?.resize(data.cols, data.rows); break;
        case "input": if (pane === "terminal" && connection.ready) transport?.input(data.value); break;
      }
    };
    if (native()) {
      void import("@tauri-apps/api/core").then(({ invoke }) => invoke("open_pane", { pane, channel })).catch((err) => {
        drop(pane, true);
        latest.current.report(String(err));
      });
    } else {
      const url = new URL("/", location.origin);
      url.search = new URLSearchParams({ pane, channel }).toString();
      const popup = window.open(url, `boggled-${channel}`, "popup,width=660,height=720");
      if (popup) connection.window = popup;
      else {
        drop(pane, false);
        latest.current.report("Allow pop-ups for this site to open a pane in another window.");
      }
    }
    refresh();
  }

  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      for (const pane of panes) {
        const connection = connections.current[pane];
        if (!connection) continue;
        if (connection.window?.closed || (!connection.ready && Date.now() - connection.openedAt > 15000)) {
          drop(pane, true);
        }
      }
    }, 1000);
    let disposed = false;
    let stopListening: (() => void) | undefined;
    if (native()) {
      void import("@tauri-apps/api/event").then(({ listen }) => listen<string>("pane-closed", ({ payload }) => {
        const pane = panes.find((id) => connections.current[id]?.channel === payload);
        if (pane) drop(pane, false);
      })).then((stop) => {
        if (disposed) stop();
        else stopListening = stop;
      });
    }
    const close = () => {
      for (const pane of panes) drop(pane, true);
    };
    window.addEventListener("pagehide", close);
    return () => {
      disposed = true;
      stopListening?.();
      window.clearInterval(interval);
      window.removeEventListener("pagehide", close);
      close();
    };
  }, []);

  const { view, transport } = props;
  useEffect(() => {
    for (const pane of panes) {
      if (!props.openPanes[pane] && connections.current[pane]) drop(pane, true);
    }
  }, [props.openPanes]);

  useEffect(() => {
    const terminal = connections.current.terminal;
    if (terminal?.ready) {
      terminal.unsubscribe?.();
      terminal.unsubscribe = undefined;
      terminal.bus.postMessage({ type: "terminal-reset" } satisfies Message);
    }
  }, [transport]);

  useEffect(() => {
    for (const pane of panes) {
      const connection = connections.current[pane];
      if (!connection?.ready) continue;
      const snapshot = pane === "preview" ? { selected: view.selected, supported: view.supported, faces: view.faces, picture: view.picture, previewError: view.previewError } :
        pane === "fields" ? { selected: view.selected, loadedCard: view.loadedCard, supported: view.supported, faces: view.faces, draft: view.draft, saved: view.saved, os: view.os, textFields: view.textFields } :
        pane === "cards" ? { selected: view.selected, selection: view.selection, cards: view.cards, cardGrid: view.cardGrid, os: view.os, cardCounts: view.cardCounts } :
        pane === "setInfo" ? { setDraft: view.setDraft, setSaved: view.setSaved, setIcons: view.setIcons, textFields: view.textFields, changingTextFields: view.changingTextFields } :
          { hasSet: view.hasSet, unsaved: view.unsaved };
      const unchanged = connection.sent && Object.entries(snapshot).every(([key, value]) =>
        connection.sent?.[key as keyof View] === value,
      ) && connection.sentAck === connection.ack;
      if (unchanged) continue;
      connection.sent = snapshot;
      connection.sentAck = connection.ack;
      connection.bus.postMessage({ type: "view", view: snapshot, ack: connection.ack } satisfies Message);
    }
  });

  const minimums: Record<Pane, number> = {
    preview: 155, fields: 155, cards: 155, setInfo: 260, keywords: 155, statistics: 155, terminal: 155,
  };
  const divider = 8;
  const base = shown.reduce((sum, pane) => sum + minimums[pane], 0);
  const extra = Math.max(0, width - (shown.length - 1) * divider - base);
  const total = shown.reduce((sum, pane) => sum + sizes[pane], 0);
  const resize = (left: Pane, right: Pane, dx: number) => {
    if (extra <= 0) return;
    const delta = Math.max(0.01 - sizes[left], Math.min(sizes[right] - 0.01, dx * total / extra));
    setSizes({ ...sizes, [left]: sizes[left] + delta, [right]: sizes[right] - delta });
  };

  const action = (data: Action) => {
    if (data.type === "field") props.update(data.key, data.value, data.immediate);
    if (data.type === "set-field") props.updateSet(data.key, data.value);
    if (data.type === "flush") props.flush();
    if (data.type === "flush-set") props.flushSet();
    if (data.type === "set-icon") props.uploadSetIcon(data.rarity, data.file);
    if (data.type === "text-field") props.changeTextField(data.scope, data.change);
    if (data.type === "select") props.choose(data.id, data.ids);
    if (data.type === "preload") props.preload(data.id);
    if (data.type === "grid") props.changeCardGrid(data.edit);
    if (data.type === "new-card") props.newCard();
    if (data.type === "delete-cards") props.deleteCards();
    if (data.type === "illustrate") props.illustrate();
  };
  const columns = shown.flatMap((pane, i) => [
    ...(i > 0 ? [`${divider}px`] : []), `${minimums[pane] + (total > 0 ? extra * sizes[pane] / total : 0)}px`,
  ]);
  return (
    <div className="workspace" ref={grid} style={{ gridTemplateColumns: columns.join(" ") || "1fr" }}>
      {shown.flatMap((pane, i) => [
        ...(i === 0 ? [] : [<PaneSplitter key={`before-${pane}`}
          label={`Resize ${titles[shown[i - 1]]} and ${titles[pane]}`}
          move={(dx) => resize(shown[i - 1], pane, dx)} />]),
        <PaneFrame key={pane} pane={pane} disabled={!!connections.current[pane]} unsaved={view.unsaved}
          cardCounts={pane === "cards" ? view.cardCounts : undefined}
          actions={pane === "cards" ? <ListCommands selection={view.selection} action={action} /> : undefined}
          onPopout={() => popout(pane)} onHide={() => props.hide(pane)}>
          <PaneBody pane={pane} view={view} transport={transport} action={action} />
        </PaneFrame>,
      ])}
      {shown.length === 0 && <p className="empty-note">{opened.length === 0 ? "No panes open." : "All panes are in separate windows."}</p>}
    </div>
  );
}

function PaneSplitter({ label, move }: { label: string; move: (dx: number) => void }) {
  return <div className="pane-splitter" tabIndex={0} role="separator" aria-label={label} aria-orientation="vertical"
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      const target = event.currentTarget;
      const origin = event.clientX;
      target.setPointerCapture(event.pointerId);
      const drag = (next: PointerEvent) => move(next.clientX - origin);
      target.addEventListener("pointermove", drag);
      target.addEventListener("lostpointercapture", () => target.removeEventListener("pointermove", drag), { once: true });
    }}
    onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -30 : 30);
    }} />;
}

export function detachedPane() {
  const query = new URLSearchParams(location.search);
  const pane = query.get("pane") as Pane;
  const channel = query.get("channel");
  return panes.includes(pane) && channel && /^[\da-f-]{36}$/i.test(channel) ? { pane, channel } : null;
}

export function DetachedWorkspace({ pane, channel }: { pane: Pane; channel: string }) {
  const bus = useRef<BroadcastChannel | null>(null);
  const [view, setView] = useState<Partial<View>>({});
  const [connected, setConnected] = useState(false);
  const [terminalVersion, resetTerminal] = useState(0);
  const sequence = useRef(0);
  const pending = useRef<PendingAction[]>([]);
  const output = useRef<((bytes: Uint8Array) => void) | null>(null);
  const explicitHide = useRef(false);
  const selectionRef = useRef<readonly string[]>([]);
  selectionRef.current = view.selection ?? [];
  const post = (value: Message) => bus.current?.postMessage(value);

  function close() {
    if (native()) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().close());
    } else window.close();
  }

  useEffect(() => {
    document.title = `${titles[pane]} | Boggled Set Studio`;
    const connection = new BroadcastChannel(`boggled-pane-${channel}`);
    bus.current = connection;
    connection.onmessage = ({ data }: MessageEvent<Message>) => {
      switch (data.type) {
        case "view": {
          const next = data.view;
          pending.current = pending.current.filter(({ seq }) => seq > data.ack);
          for (const pendingAction of pending.current) {
            if (pendingAction.type === "grid" && next.cardGrid) {
              next.cardGrid = changeGrid(next.cardGrid, pendingAction.edit);
            } else if (pendingAction.type === "field" && pendingAction.card === next.selected && next.draft) {
              next.draft = { ...next.draft, [pendingAction.key]: pendingAction.value };
            } else if (pendingAction.type === "set-field" && next.setDraft) {
              next.setDraft = { ...next.setDraft, [pendingAction.key]: pendingAction.value };
            }
          }
          setView(next);
          setConnected(true);
          break;
        }
        case "output": output.current?.(data.bytes); break;
        case "terminal-reset": resetTerminal((version) => version + 1); break;
        case "close": close(); break;
      }
    };
    post({ type: "ready" });
    const leaving = () => {
      if (!explicitHide.current) post({ type: "dock" });
    };
    window.addEventListener("pagehide", leaving);
    return () => {
      window.removeEventListener("pagehide", leaving);
      connection.close();
      bus.current = null;
    };
  }, [pane, channel]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && key === "s") {
        event.preventDefault();
        post({ type: "save" });
        return;
      }
      if (pane === "cards" && !textEntryTarget(event.target)) {
        const listCommand = cardListShortcut(event, view.os ?? "unknown");
        if (listCommand && connected) {
          event.preventDefault();
          if (!event.repeat) post({ type: listCommand });
          return;
        }
        const addCard = ctrl && key === "n" && !event.shiftKey && !event.altKey;
        const removeCards = event.key === "Delete" && !ctrl && !event.altKey && !event.shiftKey
          && selectionRef.current.length > 0;
        if (addCard || removeCards) {
          event.preventDefault();
          post({ type: addCard ? "new-card" : "delete-cards" });
          return;
        }
      }
      if (!ctrl || pane === "terminal" || !["z", "y"].includes(key)) return;
      const input = event.target;
      if ((input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement ||
        input instanceof HTMLSelectElement) && input.dataset.saved !== undefined && input.value !== input.dataset.saved) return;
      event.preventDefault();
      post({ type: "history", kind: key === "y" || event.shiftKey ? "redo" : "undo" });
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [pane, view.os, connected]);

  const transport = useMemo<TerminalTransport>(() => ({
    subscribe: (listener) => {
      output.current = listener;
      post({ type: "listen" });
      return () => { output.current = null; };
    },
    input: (value) => post({ type: "input", value }),
    resize: (cols, rows) => post({ type: "resize", cols, rows }),
  }), []);

  function action(data: Action) {
    if (data.type === "field") {
      data.seq = ++sequence.current;
      pending.current.push(data);
      setView((old) => old.draft ? { ...old, draft: { ...old.draft, [data.key]: data.value } } : old);
    } else if (data.type === "set-field") {
      data.seq = ++sequence.current;
      pending.current.push(data);
      setView((old) => old.setDraft ? { ...old, setDraft: { ...old.setDraft, [data.key]: data.value } } : old);
    } else if (data.type === "grid") {
      data.seq = ++sequence.current;
      pending.current.push(data);
      setView((old) => ({ ...old, cardGrid: changeGrid(old.cardGrid ?? initialGrid, data.edit) }));
    }
    post(data);
  }

  return (
    <main className="detached-workspace">
      <PaneFrame pane={pane} detached unsaved={view.unsaved}
        cardCounts={pane === "cards" ? view.cardCounts : undefined}
        actions={pane === "cards" ? <ListCommands selection={view.selection ?? []} action={action} /> : undefined}
        onPopout={() => {
          post({ type: "dock" });
          close();
        }}
        onHide={() => {
          explicitHide.current = true;
          post({ type: "hide" });
          close();
        }}>
        {connected ? <PaneBody key={pane === "terminal" ? terminalVersion : pane} pane={pane}
          view={view} transport={transport} action={action} /> : <p className="empty-note">Connecting to workspace…</p>}
      </PaneFrame>
    </main>
  );
}

function ListCommands({ selection, action }: {
  selection: readonly string[]; action: (action: Action) => void;
}) {
  return <>
    <button type="button" onClick={() => action({ type: "new-card" })}>Add Card</button>
    <button type="button" disabled={selection.length === 0} onClick={() => action({ type: "delete-cards" })}>
      Remove Card(s)
    </button>
  </>;
}

function PaneFrame({ pane, children, detached, onPopout, onHide, disabled, unsaved, actions, cardCounts }: {
  pane: Pane; children: ReactNode; detached?: boolean; onPopout: () => void; onHide: () => void;
  disabled?: boolean; unsaved?: boolean; actions?: ReactNode;
  cardCounts?: View["cardCounts"];
}) {
  const title = titles[pane];
  return <section className={`pane pane-${pane}${pane === "terminal" ? " terminal" : ""}`} aria-label={title}>
    <header className="pane-header">
      <span>{title}{cardCounts && <>{"    "}<em className="card-list-counts">{cardCounts.total} cards - {cardCounts.selected} selected</em></>}</span>
      <div className="pane-header-actions">
        {actions}
        <button type="button" className="pane-icon" aria-label={`${detached ? "Dock back" : "Pop out"} ${title}`}
          disabled={disabled} onClick={onPopout}>
          {detached ? <DockIcon /> : <PopOutIcon />}
        </button>
        <button type="button" className="pane-icon" aria-label={`Close ${title}`} onClick={onHide}>
          <CloseIcon />
        </button>
      </div>
    </header>
    {pane === "terminal" && unsaved && <p className="unsaved-warning" role="status">
      Unsaved changes. Agent writes to the same files will overwrite them.
    </p>}
    <div className="pane-body">{children}</div>
  </section>;
}

function PaneBody({ pane, view, action, transport }: {
  pane: Pane; view: Partial<View>; action: (action: Action) => void; transport: TerminalTransport | null;
}) {
  const facePicker = (view.faces?.length ?? 0) > 1 && <label className="face-picker">
    <span>Face</span>
    <select aria-label="Card face" value={view.selected ?? ""} onChange={(event) => {
      action({ type: "select", id: event.target.value });
    }}>
      {view.faces!.map((face) => <option key={face.uuid} value={face.uuid}>
        {face.side === "a" ? "Front" : "Back"}: {face.name}
      </option>)}
    </select>
  </label>;
  switch (pane) {
    case "terminal":
      return view.hasSet ? <TerminalPane transport={transport} /> : <p className="empty-note">No set open</p>;
    case "preview":
      return <>{facePicker}<CardPreview picture={view.picture} empty={
        !view.selected ? "No card selected" : !view.supported ? "This layout is unsupported" :
          view.previewError || "Loading preview…"
      } error={view.previewError} /></>;
    case "setInfo": {
      if (!view.setDraft || !view.setSaved) return <p className="empty-note">No set open</p>;
      const draft = view.setDraft;
      const saved = view.setSaved;
      return <div className="fields">
        <TextField label="Set name" value={draft.name} saved={saved.name} wide
          onChange={(value) => action({ type: "set-field", key: "name", value, seq: 0 })}
          onBlur={() => action({ type: "flush-set" })} />
        <TextField label="Set code" value={draft.code} saved={saved.code}
          onChange={(value) => action({ type: "set-field", key: "code", value, seq: 0 })}
          onBlur={() => action({ type: "flush-set" })} />
        <TextField label="Design brief" value={draft.designBrief} saved={saved.designBrief} wide multiline
          onChange={(value) => action({ type: "set-field", key: "designBrief", value, seq: 0 })}
          onBlur={() => action({ type: "flush-set" })} />
        {view.textFields && <>
          <CustomTextInputs fields={view.textFields.set} draft={draft} saved={saved}
            update={(key, value) => action({ type: "set-field", key, value, seq: 0 })}
            flush={() => action({ type: "flush-set" })} />
          <ManageTextFields fields={view.textFields} busy={view.changingTextFields ?? false}
            change={(scope, change) => action({ type: "text-field", scope, change })} />
        </>}
        <fieldset className="set-icons wide">
          <legend>Set icons</legend>
          {setRarities.map((rarity) => {
            const label = rarity[0].toUpperCase() + rarity.slice(1);
            return <label key={rarity} className="set-icon-row">
              <img src={view.setIcons?.[rarity] ?? defaultSetIcons[rarity]} alt={`${label} set icon`} />
              <span>{label}</span>
              <input type="file" accept="image/png,.png" aria-label={`Upload ${rarity} set icon`}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) action({ type: "set-icon", rarity, file });
                }} />
            </label>;
          })}
        </fieldset>
      </div>;
    }
    case "keywords":
    case "statistics":
      return <p>hello world</p>;
    case "fields": {
      const ready = !!(view.selected && view.supported && view.draft && view.saved);
      return <>
        {facePicker}
        <div className="fields-actions">
          <button type="button" disabled={!view.selected} onClick={() => action({ type: "illustrate" })}>
            Set illustration
          </button>
        </div>
        {ready ? <CardFields key={view.selected} draft={view.draft!} saved={view.saved!} os={view.os ?? "unknown"}
          update={(key, value, immediate) => action({ type: "field", card: view.selected ?? null, key, value, immediate, seq: 0 })}
          flush={() => action({ type: "flush" })} /> :
          <p className="empty-note">{view.selected ? "This layout is unsupported" : "No card selected"}</p>}
        {view.selected && view.loadedCard === view.selected && view.textFields?.cards.length && view.draft && view.saved
          ? <div className="fields card-custom-text">
            <CustomTextInputs fields={view.textFields.cards} draft={view.draft} saved={view.saved}
              update={(key, value) => action({ type: "field", card: view.selected ?? null, key, value, seq: 0 })}
              flush={() => action({ type: "flush" })} />
          </div> : null}
      </>;
    }
    case "cards":
      return <CardList cards={view.cards ?? []} selected={view.selected} selection={view.selection}
        grid={view.cardGrid ?? initialGrid}
        change={(edit) => action({ type: "grid", edit, seq: 0 })}
        preload={(id) => action({ type: "preload", id })}
        choose={(next) => action({ type: "select", id: next.active, ids: next.ids })} />;
  }
}

type PreviewFrame = { id: number; picture: Picture };

function CardPreview({ picture, empty, error }: { picture?: Picture | null; empty: string; error?: string }) {
  const [incoming, setIncoming] = useState<PreviewFrame | null>(null);
  const [visible, setVisible] = useState<PreviewFrame | null>(null);
  const sequence = useRef(0);
  const current = useRef(picture);
  current.current = picture;

  useEffect(() => {
    if (!picture) {
      setIncoming(null);
      setVisible(null);
      return;
    }
    setIncoming({ id: ++sequence.current, picture });
  }, [picture]);

  if (!picture) return <p className="empty-note">{empty}</p>;
  const frames = visible === incoming ? [visible] : [visible, incoming];
  return <div className="card-stage">
    {frames.map((frame) => frame && <PreviewImage key={frame.id}
      picture={frame.picture} pending={frame !== visible}
      onReady={() => {
        if (current.current === frame.picture) setVisible(frame);
      }} />)}
    {!visible && <p className="empty-note">{empty}</p>}
    {visible && error && <p role="status">{error}</p>}
  </div>;
}

function PreviewImage({ picture, pending, onReady }: {
  picture: Picture; pending: boolean; onReady: () => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = URL.createObjectURL(picture.image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [picture]);
  if (!url) return null;
  return <img alt={pending ? "" : `Rendered ${picture.name}`} src={url}
    className={pending ? "preview-pending" : undefined} aria-hidden={pending || undefined}
    onLoad={(event) => {
      if (pending) void event.currentTarget.decode().then(onReady).catch(() => undefined);
    }} />;
}

export function WorkspaceBar({ workspace, open, onWorkspace, onToggle }: {
  workspace: WorkspaceId;
  open: Record<Pane, boolean>;
  onWorkspace: (id: WorkspaceId) => void;
  onToggle: (pane: Pane) => void;
}) {
  const box = (id: WorkspaceId) => <WorkspaceBox key={id} id={id} label={workspaceLabels[id]}
    active={workspace === id} panes={workspaceGroups[id]} open={open}
    onWorkspace={onWorkspace} onToggle={onToggle} />;
  return <div className="workspace-bar" aria-label="Workspaces">
    {box("cards")}
    {box("set")}
    {box("statistics")}
    <button type="button" className="terminal-toggle" aria-pressed={open.terminal} onClick={() => onToggle("terminal")}>
      Terminal
    </button>
  </div>;
}

function WorkspaceBox({ id, label, active, panes: members, open, onWorkspace, onToggle }: {
  id: WorkspaceId; label: string; active: boolean; panes: readonly Pane[]; open: Record<Pane, boolean>;
  onWorkspace: (id: WorkspaceId) => void; onToggle: (pane: Pane) => void;
}) {
  return <div className={active ? "workspace-box active" : "workspace-box"} onClick={() => onWorkspace(id)}>
    <button type="button" className="workspace-title" aria-pressed={active}>{label}</button>
    <div className="workspace-panes" onClick={(event) => event.stopPropagation()}>
      {members.map((pane) => <button key={pane} type="button" aria-pressed={open[pane]} onClick={() => onToggle(pane)}>
        {titles[pane]}
      </button>)}
    </div>
  </div>;
}

function PopOutIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true">
    <rect x="2.5" y="6.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 2.5h5.5V8M13.5 2.5 8 8" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>;
}

function DockIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true">
    <rect x="2.5" y="6.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M13.5 2.5 8 8M8 4.5V8h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>;
}

function CloseIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M4 4l8 8M12 4 4 12" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>;
}
