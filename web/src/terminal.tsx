import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { socketUrl } from "./api";
import { useTheme } from "./theme";

type Output = (bytes: Uint8Array) => void;

export type TerminalTransport = {
  subscribe: (output: Output) => () => void;
  input: (data: string) => void;
  resize: (cols: number, rows: number) => void;
};

const replayLimit = 256 * 1024;

/** The workspace owns the socket. Docked and detached xterm views attach to it. */
export class TerminalSession implements TerminalTransport {
  private socket: WebSocket;
  private output = new Set<Output>();
  private history: Uint8Array[] = [];
  private size = 0;
  private cols = 80;
  private rows = 24;

  constructor(setPath: string, token: string, base: string) {
    const socket = this.socket = new WebSocket(socketUrl(base));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ type: "auth", token, set: setPath, cols: this.cols, rows: this.rows }));
    });
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        const message = JSON.parse(event.data);
        if (message.type === "error") this.receive(new TextEncoder().encode(`\r\n${message.error}\r\n`));
      } else {
        this.receive(new Uint8Array(event.data as ArrayBuffer));
      }
    });
    socket.addEventListener("close", () => {
      this.receive(new TextEncoder().encode("\r\nTerminal disconnected.\r\n"));
    });
  }

  private receive(bytes: Uint8Array) {
    this.history.push(bytes.slice(-replayLimit));
    this.size += this.history.at(-1)!.length;
    while (this.size > replayLimit) this.size -= this.history.shift()!.length;
    for (const output of this.output) output(bytes);
  }

  subscribe = (output: Output) => {
    for (const bytes of this.history) output(bytes);
    this.output.add(output);
    return () => { this.output.delete(output); };
  };

  input = (data: string) => {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(new TextEncoder().encode(data));
  };

  resize = (cols: number, rows: number) => {
    if (this.cols === cols && this.rows === rows) return;
    this.cols = cols;
    this.rows = rows;
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
  };

  close() {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "close" }));
    this.socket.close();
  }
}

function terminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const background = style.getPropertyValue("--surface").trim();
  const foreground = style.getPropertyValue("--ink").trim();
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: style.getPropertyValue("--selection").trim(),
  };
}

function openTerminal(node: HTMLDivElement, term: Terminal, transport: TerminalTransport) {
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(node);
  const resize = () => {
    if (!node.clientWidth || !node.clientHeight) return;
    fit.fit();
    transport.resize(term.cols, term.rows);
  };
  resize();
  const unsubscribe = transport.subscribe((bytes) => term.write(bytes));
  const disposeData = term.onData(transport.input);
  const observer = new ResizeObserver(resize);
  observer.observe(node);
  return () => {
    disposeData.dispose();
    observer.disconnect();
    unsubscribe();
    term.dispose();
  };
}

export function TerminalPane({ transport }: { transport: TerminalTransport | null }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const theme = useTheme();

  useEffect(() => {
    const node = host.current;
    if (!node || !transport) return;
    let disposed = false;
    let close: (() => void) | undefined;
    const fontFamily = "MPlantin, monospace";
    const fontSize = 13;
    // xterm measures its character grid on open, after the web font is available.
    void document.fonts.load(`${fontSize}px MPlantin`).catch(() => []).then(() => {
      if (disposed) return;
      const term = new Terminal({
        cursorBlink: true, fontFamily, fontSize, screenReaderMode: true, theme: terminalTheme(),
      });
      terminal.current = term;
      close = openTerminal(node, term, transport);
    });
    return () => {
      disposed = true;
      close?.();
      terminal.current = null;
    };
  }, [transport]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme();
  }, [theme]);

  return <div className="terminal-host" ref={host} />;
}
