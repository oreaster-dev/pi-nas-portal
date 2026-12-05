import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, Copy, DownloadCloud, Play, Plug, PlugZap, Trash2 } from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { Button, Card } from "../components/ui";

/** Update the portal from the app (detached updater survives the restart). */
export function SelfUpdateCard() {
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState("");

  const check = async () => {
    try {
      const s = await api.get<{ running: boolean; log: string }>("/api/system/self-update");
      setRunning(s.running);
      setLog(s.log);
      return s.running;
    } catch { return false; }
  };

  const doUpdate = async () => {
    try {
      await api.post("/api/system/self-update");
      setRunning(true);
      toast.push("info", "Update started — the portal will restart in a few seconds.");
      // poll until the service comes back
      const t0 = Date.now();
      const iv = setInterval(async () => {
        const r = await check();
        try {
          await api.get("/api/health");
          if (!r) {
            clearInterval(iv);
            setRunning(false);
            toast.push("success", "Update complete — reloading…");
            setTimeout(() => location.reload(), 800);
          }
        } catch { /* restarting */ }
        if (Date.now() - t0 > 120000) { clearInterval(iv); setRunning(false); }
      }, 2500);
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  return (
    <Card className="p-3">
      <div className="flex items-center gap-2">
        <DownloadCloud size={16} className="text-accent-500" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Update the portal</div>
          <div className="text-xs text-slate-400">
            Pull the latest version and restart — right from here (no curl needed).
          </div>
        </div>
        <Button size="sm" onClick={() => void doUpdate()} loading={running} disabled={running}>
          {running ? "Updating…" : "Update"}
        </Button>
      </div>
      {running && log && (
        <pre className="mt-2 max-h-28 overflow-y-auto rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
          {log}
        </pre>
      )}
    </Card>
  );
}

interface PollResp { offset: number; output: string; alive: boolean; }

export default function TerminalInner() {
  const { user } = useAuth();
  const [lines, setLines] = useState("");
  const [session, setSession] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [alive, setAlive] = useState(false);
  const [cmd, setCmd] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [error, setError] = useState("");
  const outRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pollAbort = useRef(false);
  const offsetRef = useRef(0);
  const sessionRef = useRef<string | null>(null);

  const scrollDown = () => {
    requestAnimationFrame(() => {
      const el = outRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  };

  // ---- polling loop (long-poll for new output) ------------------------------
  const pollLoop = async (sid: string) => {
    while (!pollAbort.current && sessionRef.current === sid) {
      try {
        const r = await api.post<PollResp>("/api/system/terminal/poll",
          { session: sid, offset: offsetRef.current });
        offsetRef.current = r.offset;
        setOffset(r.offset);
        if (r.output) { setLines((s) => s + r.output); scrollDown(); }
        setAlive(r.alive);
        if (!r.alive) break;
      } catch (e) {
        const err = e as ApiError;
        if (err.code === "session_expired") { setAlive(false); break; }
        await new Promise((r2) => setTimeout(r2, 1500)); // backoff on error
      }
    }
  };

  const start = async () => {
    setError(""); setLines(""); setAlive(false);
    pollAbort.current = true;               // stop any old loop
    await new Promise((r) => setTimeout(r, 50));
    pollAbort.current = false;
    try {
      const r = await api.post<{ session: string; offset: number; output: string }>(
        "/api/system/terminal/start");
      sessionRef.current = r.session;
      setSession(r.session);
      offsetRef.current = r.offset;
      setLines(r.output);
      setAlive(true);
      scrollDown();
      void pollLoop(r.session);
      inputRef.current?.focus();
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  useEffect(() => {
    void start();
    return () => {
      pollAbort.current = true;
      const sid = sessionRef.current;
      if (sid) void api.post("/api/system/terminal/close", { session: sid, offset: 0 }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendInput = (data: string) => {
    const sid = sessionRef.current;
    if (!sid || !alive) return;
    void api.post("/api/system/terminal/input", { session: sid, data })
      .catch((e) => setError((e as ApiError).message));
  };

  const runCommand = () => {
    const c = cmd;
    if (!c.trim()) { sendInput("\n"); return; }
    setHistory((h) => (h[h.length - 1] === c ? h : [...h, c]));
    setHistIdx(-1);
    setCmd("");
    sendInput(c + "\n");
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); runCommand(); }
    else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHistIdx((i) => {
        const ni = i === -1 ? history.length - 1 : Math.max(0, i - 1);
        if (history[ni] !== undefined) setCmd(history[ni]);
        return ni;
      });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHistIdx((i) => {
        if (i === -1) return -1;
        const ni = i + 1;
        if (ni >= history.length) { setCmd(""); return -1; }
        setCmd(history[ni]);
        return ni;
      });
    } else if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault(); sendInput("\x03");
    } else if (e.ctrlKey && e.key.toLowerCase() === "l") {
      e.preventDefault(); setLines("");
    }
  };

  const copyAll = () => { void navigator.clipboard?.writeText(lines); };
  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) setCmd((c) => c + t);
      inputRef.current?.focus();
    } catch { inputRef.current?.focus(); }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">Terminal</h1>
        <div className="ml-auto flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium
            ${alive ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
              : "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}`}>
            {alive ? <PlugZap size={12} /> : <Plug size={12} />}
            {alive ? "live" : "disconnected"}
          </span>
          <Button size="sm" variant="outline" onClick={copyAll} title="Copy output">
            <Copy size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => void paste()} title="Paste into command">
            <ClipboardPaste size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => setLines("")} title="Clear screen">
            <Trash2 size={13} />
          </Button>
          <Button size="sm" variant="outline" onClick={() => void start()}>New session</Button>
        </div>
      </div>

      <SelfUpdateCard />
      <p className="text-xs text-slate-400">
        Hi <b>{user?.username}</b> — this opens a shell as <b>your</b> Pi account (
        <code className="font-mono">{user?.username}</code>). If it asks for a password, that's your
        normal Pi login password (once per session). Ctrl-C interrupts; ↑/↓ for history.
      </p>
      {error && (
        <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
          {error}
        </div>
      )}
      {/* Terminal: definite capped height so output scrolls internally on all screens */}
      <Card className="flex flex-col overflow-hidden p-0">
        {/* output pane — capped height; scrolls internally, never pushes input off screen */}
        <div ref={outRef}
          className="overflow-y-auto overflow-x-hidden bg-slate-950 p-3 font-mono text-[13px] leading-relaxed text-slate-100"
          style={{
            height: "calc(100dvh - 340px)",
            minHeight: "220px",
            overscrollBehavior: "contain",
            WebkitOverflowScrolling: "touch",
          }}
          onClick={() => inputRef.current?.focus()}>
          <pre className="whitespace-pre-wrap break-words">{lines || "Connecting…"}</pre>
        </div>
        {/* input row — always visible at the bottom of the card */}
        <div className="flex shrink-0 items-center gap-2 border-t border-slate-800 bg-slate-900 px-2 py-2">
          <span className="shrink-0 font-mono text-sm text-emerald-400">❯</span>
          <input
            ref={inputRef}
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={alive ? "type a command…" : "not connected"}
            disabled={!alive}
            autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-base text-slate-100 placeholder-slate-500 outline-none"
          />
          <Button size="sm" onClick={runCommand} disabled={!alive} title="Run">
            <Play size={14} />
          </Button>
        </div>
      </Card>
    </div>
  );
}
