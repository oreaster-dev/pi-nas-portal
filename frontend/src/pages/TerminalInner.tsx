import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { ClipboardPaste, Copy, Maximize2, Plug, PlugZap } from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { Button, Card } from "../components/ui";

export default function TerminalInner() {
  const { user } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "closed" | "error">("idle");
  const [error, setError] = useState("");

  const send = (data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(data));
  };

  const connect = async () => {
    setStatus("connecting");
    setError("");
    try {
      if (termRef.current) { termRef.current.dispose(); termRef.current = null; }
      const { ticket } = await api.post<{ ticket: string }>("/api/system/terminal/ticket");
      const term = new XTerm({
        cursorBlink: true,
        fontSize: 14,
        fontFamily: "JetBrains Mono, Menlo, Consolas, monospace",
        theme: {
          background: "#0b1220", foreground: "#e2e8f0", cursor: "#599fff",
          selectionBackground: "#1d5bf555",
        },
        scrollback: 5000,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current!);
      termRef.current = term;
      fitRef.current = fit;

      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/api/system/terminal/ws?ticket=${encodeURIComponent(ticket)}`);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      ws.onopen = () => {
        setStatus("connected");
        ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) term.write(new Uint8Array(ev.data));
        else term.write(String(ev.data));
      };
      ws.onclose = () => setStatus((s) => (s === "error" ? s : "closed"));
      ws.onerror = () => { setStatus("error"); setError("Connection failed."); };
      term.onResize(({ cols, rows }) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", cols, rows }));
      });
      // All keystrokes (including the password prompt) go straight to the PTY.
      term.onData((d) => send(d));

      // Tap the terminal to focus & raise the on-screen keyboard.
      containerRef.current!.addEventListener("click", () => term.focus());
      term.focus();
    } catch (e) {
      setStatus("error");
      setError((e as ApiError).message);
    }
  };

  const copySelection = () => {
    const sel = termRef.current?.getSelection();
    if (sel) void navigator.clipboard?.writeText(sel);
  };
  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) send(text);
    } catch { /* clipboard read needs permission; user can long-press paste */ }
  };

  useEffect(() => {
    void connect();
    const onResize = () => fitRef.current?.fit();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      wsRef.current?.close();
      termRef.current?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">Terminal</h1>
        <div className="ml-auto flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium
            ${status === "connected" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
              : status === "connecting" ? "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400"
              : "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}`}>
            {status === "connected" ? <PlugZap size={12} /> : <Plug size={12} />}
            {status}
          </span>
          <Button size="sm" variant="outline" onClick={copySelection} title="Copy selection">
            <Copy size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => void pasteFromClipboard()} title="Paste">
            <ClipboardPaste size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => fitRef.current?.fit()} title="Fit">
            <Maximize2 size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => void connect()}
            disabled={status === "connecting"}>
            Reconnect
          </Button>
        </div>
      </div>
      <p className="text-xs text-slate-400">
        Signed in as <b>{user?.username}</b> — a real shell on this Pi with your normal
        privileges. Tap the terminal and type directly.
      </p>
      {error && (
        <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
          {error}
        </div>
      )}
      <Card className="min-h-0 flex-1 overflow-hidden p-2">
        <div ref={containerRef} className="h-full w-full rounded-lg" />
      </Card>
    </div>
  );
}
