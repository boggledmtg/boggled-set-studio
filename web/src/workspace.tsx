import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CardSummary, Draft } from "./api";
import { CardFields, type FieldUpdate } from "./card-fields";
import { TerminalPane, type TerminalTransport } from "./terminal";

const titles = { preview: "Card Preview", fields: "Card Fields", cards: "Card List", terminal: "Terminal" };
type Pane = keyof typeof titles;
const panes = Object.keys(titles) as Pane[];

type Picture = { image: Blob; name: string };
type View = {
  selected: string | null;
  supported: boolean;
  draft: Draft;
  saved: Draft;
  picture: Picture | null;
  previewError: string;
  cards: CardSummary[];
  faces: CardSummary[];
  search: string;
  hasSet: boolean;
};
type Action =
  | { type: "field"; card: string | null; key: keyof Draft; value: string; immediate?: boolean; seq: number }
  | { type: "select"; id: string }
  | { type: "search"; value: string }
  | { type: "flush" }
  | { type: "history"; kind: "undo" | "redo" }
  | { type: "input"; value: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "listen" };
type Message = Action | { type: "ready" | "dock" | "close" } |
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
  tab: "cards" | "set";
  setInfo: ReactNode;
  update: FieldUpdate;
  flush: () => void;
  choose: (id: string) => void;
  search: (value: string) => void;
  history: (kind: "undo" | "redo") => void;
  report: (error: string) => void;
};

const native = () => "__TAURI_INTERNALS__" in window;

export function Workspace(props: Props) {
  const connections = useRef<Partial<Record<Pane, Connection>>>({});
  const [, redraw] = useState(0);
  const refresh = () => redraw((version) => version + 1);
  const latest = useRef(props);
  latest.current = props;
  const [sizes, setSizes] = useState<Record<Pane, number>>({ preview: 22, fields: 24, cards: 30, terminal: 24 });
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [infoShare, setInfoShare] = useState(0.66);
  const shown = panes.filter((pane) => (props.tab === "cards" || pane === "terminal") && !connections.current[pane]?.ready);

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
      const { view, update, choose, search, flush, history, transport } = latest.current;
      switch (data.type) {
        case "ready": connection.ready = true; connection.sent = undefined; refresh(); break;
        case "dock": drop(pane, true); break;
        case "field":
          if (pane === "fields" && view.selected === data.card) update(data.key, data.value, data.immediate);
          connection.ack = data.seq;
          refresh();
          break;
        case "flush": if (pane === "fields") flush(); break;
        case "select":
          if (pane === "cards" || (pane !== "terminal" && view.faces.some((face) => face.uuid === data.id))) {
            choose(data.id);
          }
          break;
        case "search": if (pane === "cards") search(data.value); break;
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
        pane === "fields" ? { selected: view.selected, supported: view.supported, faces: view.faces, draft: view.draft, saved: view.saved } :
        pane === "cards" ? { selected: view.selected, cards: view.cards, search: view.search } : { hasSet: view.hasSet };
      const unchanged = connection.sent && Object.entries(snapshot).every(([key, value]) =>
        connection.sent?.[key as keyof View] === value,
      ) && connection.sentAck === connection.ack;
      if (unchanged) continue;
      connection.sent = snapshot;
      connection.sentAck = connection.ack;
      connection.bus.postMessage({ type: "view", view: snapshot, ack: connection.ack } satisfies Message);
    }
  });

  const minimum = 155;
  const setMinimum = 260;
  const divider = 8;
  const extra = Math.max(0, width - (shown.length - 1) * divider - shown.length * minimum);
  const infoExtra = Math.max(0, width - divider - setMinimum - minimum);
  const total = shown.reduce((sum, pane) => sum + sizes[pane], 0);
  const resize = (left: Pane, right: Pane, dx: number) => {
    if (extra <= 0) return;
    const delta = Math.max(0.01 - sizes[left], Math.min(sizes[right] - 0.01, dx * total / extra));
    setSizes({ ...sizes, [left]: sizes[left] + delta, [right]: sizes[right] - delta });
  };

  const action = (data: Action) => {
    if (data.type === "field") props.update(data.key, data.value, data.immediate);
    if (data.type === "flush") props.flush();
    if (data.type === "select") props.choose(data.id);
    if (data.type === "search") props.search(data.value);
  };
  const columns = shown.flatMap((pane, i) => [
    ...(i > 0 ? [`${divider}px`] : []), `${minimum + extra * sizes[pane] / total}px`,
  ]);
  if (props.tab === "set") {
    columns.splice(0, columns.length, ...(shown.length
      ? [`${setMinimum + infoExtra * infoShare}px`, `${divider}px`, `${minimum + infoExtra * (1 - infoShare)}px`]
      : ["minmax(260px, 1fr)"]));
  }
  return (
    <div className="workspace" ref={grid} style={{ gridTemplateColumns: columns.join(" ") || "1fr" }}>
      {props.tab === "set" && props.setInfo}
      {props.tab === "set" && shown.length > 0 && <PaneSplitter label="Resize Set info and Terminal"
        move={(dx) => {
          if (infoExtra > 0) setInfoShare(Math.max(0, Math.min(1, infoShare + dx / infoExtra)));
        }} />}
      {shown.flatMap((pane, i) => [
        ...(i === 0 ? [] : [<PaneSplitter key={`before-${pane}`}
          label={`Resize ${titles[shown[i - 1]]} and ${titles[pane]}`}
          move={(dx) => resize(shown[i - 1], pane, dx)} />]),
        <PaneFrame key={pane} pane={pane} control="Pop out" disabled={!!connections.current[pane]}
          onControl={() => popout(pane)}>
          <PaneBody pane={pane} view={view} transport={transport} action={action} />
        </PaneFrame>,
      ])}
      {props.tab === "cards" && shown.length === 0 && <p className="empty-note">All panes are in separate windows.</p>}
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
  const pending = useRef<(Action & { type: "field" })[]>([]);
  const output = useRef<((bytes: Uint8Array) => void) | null>(null);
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
          for (const edit of pending.current) {
            if (edit.card === next.selected && next.draft) next.draft = { ...next.draft, [edit.key]: edit.value };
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
    const leaving = () => post({ type: "dock" });
    window.addEventListener("pagehide", leaving);
    return () => {
      window.removeEventListener("pagehide", leaving);
      connection.close();
      bus.current = null;
    };
  }, [pane, channel]);

  useEffect(() => {
    if (pane === "terminal") return;
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !["z", "y"].includes(event.key.toLowerCase())) return;
      const input = event.target;
      if ((input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement ||
        input instanceof HTMLSelectElement) && input.dataset.saved !== undefined && input.value !== input.dataset.saved) return;
      event.preventDefault();
      post({ type: "history", kind: event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo" });
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [pane]);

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
    } else if (data.type === "search") {
      setView((old) => ({ ...old, search: data.value }));
    }
    post(data);
  }

  return (
    <main className="detached-workspace">
      <PaneFrame pane={pane} control="Dock back" onControl={() => {
        post({ type: "dock" });
        close();
      }}>
        {connected ? <PaneBody key={pane === "terminal" ? terminalVersion : pane} pane={pane}
          view={view} transport={transport} action={action} detached /> : <p className="empty-note">Connecting to workspace…</p>}
      </PaneFrame>
    </main>
  );
}

function PaneFrame({ pane, children, control, onControl, disabled }: {
  pane: Pane; children: ReactNode; control: string; onControl: () => void; disabled?: boolean;
}) {
  return <section className={`pane pane-${pane}${pane === "terminal" ? " terminal" : ""}`} aria-label={titles[pane]}>
    <header className="pane-header"><span>{titles[pane]}</span>
      <button type="button" aria-label={`${control} ${titles[pane]}`} disabled={disabled} onClick={onControl}>{control}</button>
    </header>
    <div className="pane-body">{children}</div>
  </section>;
}

function PaneBody({ pane, view, action, transport, detached }: {
  pane: Pane; view: Partial<View>; action: (action: Action) => void; transport: TerminalTransport | null; detached?: boolean;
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
          view.previewError || "Rendering card…"
      } error={view.previewError} /></>;;
    case "fields":
      if (!view.selected || !view.supported || !view.draft || !view.saved) {
        return <p className="empty-note">{view.selected ? "This layout is unsupported" : "No card selected"}</p>;
      }
      return <>{facePicker}<CardFields key={view.selected} draft={view.draft} saved={view.saved}
        update={(key, value, immediate) => action({ type: "field", card: view.selected ?? null, key, value, immediate, seq: 0 })}
        flush={() => action({ type: "flush" })} /></>;;
    case "cards": {
      const cards = view.cards ?? [];
      return <>
        {detached && <input className="pane-search" aria-label="Search cards" placeholder="Search cards"
          value={view.search ?? ""} onChange={(event) => action({ type: "search", value: event.target.value })} />}
        <table>
          <thead><tr>{["Name", "Cost", "MV", "Type", "P/T", "Rarity", "Number", "Color"].map((label) =>
            <th key={label}>{label}</th>,
          )}</tr></thead>
          <tbody>{cards.map((card) => <tr key={card.uuid} aria-selected={card.uuid === view.selected}
            tabIndex={0} onClick={() => action({ type: "select", id: card.uuid })}
            onKeyDown={(event) => {
              if (event.key === "Enter") action({ type: "select", id: card.uuid });
            }}>
            <td>{card.name}{card.otherFaceIds?.length > 0 && <span className="face-side"> ({card.side.toUpperCase()})</span>}</td>
            <td>{card.manaCost}</td><td>{card.manaValue}</td><td>{card.type}</td>
            <td>{card.power || card.toughness ? `${card.power}/${card.toughness}` : ""}</td>
            <td>{card.rarity}</td><td>{card.number}</td><td>{card.colors.join("")}</td>
          </tr>)}</tbody>
        </table>
        {!cards.length && <p className="empty-note">No cards</p>}
      </>;
    }
  }
}

function CardPreview({ picture, empty, error }: { picture?: Picture | null; empty: string; error?: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!picture) return;
    const next = URL.createObjectURL(picture.image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [picture]);
  if (!picture || !url) return <p className="empty-note">{empty}</p>;
  return <div className="card-stage">
    <img alt={`Rendered ${picture.name}`} src={url} />
    {error && <p role="status">{error}</p>}
  </div>;
}
