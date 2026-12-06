import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, FolderOpen, Play, RefreshCw, Trash2, XCircle } from "lucide-react";
import { api, ApiError } from "../api/client";
import { baseName, formatBytes, formatDate } from "../lib/format";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { Badge, Button, Card, EmptyState, Field, ProgressBar, Select, Skeleton } from "../components/ui";

interface RootInfo { name: string; label: string; exists: boolean; }
interface ChildSize {
  root: string; path: string; name: string; size_bytes: number; apparent_bytes: number;
  file_count: number; dir_count: number; scanned_at: number; stale: boolean;
}
interface Scan {
  id: string; root: string; path: string; depth: number; status: string;
  progress: number; error: string; started_at: number; finished_at: number | null;
}

export default function StorageAnalyzer() {
  const { user } = useAuth();
  const toast = useToast();
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState("");
  const [path, setPath] = useState("");
  const [depth, setDepth] = useState(2);
  const [children, setChildren] = useState<ChildSize[] | null>(null);
  const [current, setCurrent] = useState<ChildSize | null>(null);
  const [active, setActive] = useState<Scan | null>(null);
  const [history, setHistory] = useState<Scan[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval>>();

  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots?all=1").then((r) => {
      setRoots(r.roots);
      const first = r.roots.find((x) => x.exists);
      if (first) setRoot(first.name);
    }).catch((e) => toast.push("error", (e as ApiError).message));
    void loadHistory();
    return () => clearInterval(pollRef.current);
  }, []);

  const loadBreakdown = useCallback(async () => {
    if (!root) return;
    try {
      const r = await api.get<{ current: ChildSize | null; children: ChildSize[] }>(
        `/api/storage/breakdown?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`);
      setCurrent(r.current);
      setChildren(r.children);
    } catch (e) { toast.push("error", (e as ApiError).message); }
  }, [root, path]);

  useEffect(() => { void loadBreakdown(); }, [loadBreakdown]);

  const loadHistory = async () => {
    try {
      setHistory(await api.get<Scan[]>("/api/storage/scans?limit=10"));
    } catch { /* ignore */ }
  };

  const trackScan = useCallback((id: string) => {
    clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const s = await api.get<Scan>(`/api/storage/scan/${id}`);
        setActive(s.status === "running" ? s : null);
        if (s.status !== "running") {
          clearInterval(pollRef.current);
          void loadBreakdown();
          void loadHistory();
          if (s.status === "done") toast.push("success", "Storage scan completed");
          if (s.status === "error") toast.push("error", `Scan failed: ${s.error}`);
        }
      } catch { clearInterval(pollRef.current); }
    }, 700);
  }, [loadBreakdown]);

  const startScan = async () => {
    try {
      const s = await api.post<Scan>("/api/storage/scan/start", { root, path, depth });
      setActive(s);
      trackScan(s.id);
      toast.push("info", "Storage scan started");
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  const cancelScan = async () => {
    if (!active) return;
    try {
      await api.post(`/api/storage/scan/${active.id}/cancel`);
      setActive(null);
      void loadHistory();
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  const maxSize = Math.max(1, ...(children ?? []).map((c) => c.size_bytes));
  const crumbs = path ? path.split("/") : [];

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Storage Analyzer</h1>
          <p className="text-sm text-slate-400">
            Folder sizes are computed by explicit, cancellable scans — never automatically.
          </p>
        </div>
      </div>

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Storage root">
            <Select value={root} onChange={(e) => { setRoot(e.target.value); setPath(""); }}
              className="w-44">
              {roots.map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
            </Select>
          </Field>
          <Field label="Scan depth">
            <Select value={depth} onChange={(e) => setDepth(Number(e.target.value))} className="w-36">
              {[0, 1, 2, 3, 4].map((d) => (
                <option key={d} value={d}>{d === 0 ? "This folder only" : `${d} level${d > 1 ? "s" : ""} deep`}</option>
              ))}
            </Select>
          </Field>
          <div className="pb-0.5">
            {active ? (
              <Button variant="danger" size="sm" onClick={() => void cancelScan()}>
                <XCircle size={14} /> Cancel scan
              </Button>
            ) : (
              <Button size="sm" onClick={() => void startScan()}>
                <Play size={14} /> Start scan here
              </Button>
            )}
          </div>
          <div className="ml-auto pb-1 text-xs text-slate-400">
            {current ? (
              <>This folder: <b>{formatBytes(current.size_bytes)}</b>
                {current.stale && <Badge tone="amber">stale</Badge>}
                <span className="ml-1">(scanned {formatDate(current.scanned_at)})</span></>
            ) : "No cached size for this folder yet."}
          </div>
        </div>
        {active && (
          <div className="mt-3">
            <div className="mb-1 flex justify-between text-xs text-slate-400">
              <span>Scanning {active.root}:{active.path || "/"} …</span>
              <span>{active.progress} folders processed</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700/70">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-accent-500" />
            </div>
          </div>
        )}
      </Card>

      <nav className="flex items-center gap-1 text-sm">
        <button onClick={() => setPath("")}
          className="rounded px-1.5 py-1 font-medium text-accent-600 hover:underline dark:text-accent-400">
          {root}
        </button>
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight size={13} className="text-slate-300 dark:text-slate-600" />
            <button onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
              className="rounded px-1.5 py-1 text-accent-600 hover:underline dark:text-accent-400">
              {c}
            </button>
          </span>
        ))}
      </nav>

      <Card title={path ? `Folders inside ${baseName(path)}` : "Top-level folders"}
        actions={<Button size="xs" variant="ghost" onClick={() => void loadBreakdown()}>
          <RefreshCw size={13} /> Refresh</Button>}>
        {children === null ? (
          <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : children.length === 0 ? (
          <EmptyState icon={<FolderOpen size={40} strokeWidth={1.2} />}
            title="No size data for this folder"
            hint="Run a scan to compute folder sizes, or navigate into a subfolder." />
        ) : (
          <div className="space-y-2.5">
            {children.map((c) => (
              <div key={c.path} className="group">
                <div className="mb-1 flex items-center gap-2 text-sm">
                  <button onClick={() => setPath(c.path)}
                    className="max-w-[40%] truncate font-medium text-accent-600 hover:underline dark:text-accent-400">
                    {c.name}
                  </button>
                  {c.stale && <Badge tone="amber">stale</Badge>}
                  <span className="ml-auto shrink-0 text-xs text-slate-400">
                    {c.file_count} files · {formatBytes(c.size_bytes)}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-accent-500/80 transition-all"
                    style={{ width: `${(c.size_bytes / maxSize) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Largest items"
          actions={<Link to="/storage/largest-files"
            className="text-xs text-accent-500 hover:underline">Details</Link>}>
          <LargestPreview root={root} />
        </Card>
        <Card title="Scan history"
          actions={user?.is_admin && history.length > 0 ? (
            <Button size="xs" variant="ghost" className="text-rose-500"
              onClick={async () => {
                try {
                  await api.post("/api/storage/clear-scans");
                  toast.push("success", "Scan history cleared");
                  void loadHistory();
                } catch (e) { toast.push("error", (e as ApiError).message); }
              }}>
              <Trash2 size={12} /> Clear
            </Button>
          ) : undefined}>
          {history.length === 0 ? (
            <p className="text-sm text-slate-400">No scans yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {history.map((s) => (
                <li key={s.id} className="flex items-center gap-2 py-2">
                  <Badge tone={s.status === "done" ? "green" : s.status === "cancelled" ? "amber" : s.status === "error" ? "red" : "blue"}>
                    {s.status}
                  </Badge>
                  <span className="font-mono text-xs">{s.root}:{s.path || "/"} (depth {s.depth})</span>
                  <span className="ml-auto text-xs text-slate-400">{formatDate(s.started_at)}</span>
                </li>
              ))}
            </ul>
          )}
          {user?.is_admin && (
            <Button size="xs" variant="ghost" className="mt-2 text-rose-500"
              onClick={async () => {
                try {
                  await api.post(`/api/storage/clear-cache?root=${encodeURIComponent(root)}`);
                  toast.push("success", "Cached sizes cleared for this root");
                  void loadBreakdown();
                } catch (e) { toast.push("error", (e as ApiError).message); }
              }}>
              <Trash2 size={12} /> Clear cached sizes for {root}
            </Button>
          )}
        </Card>
      </div>
    </div>
  );
}

function LargestPreview({ root }: { root: string }) {
  const [items, setItems] = useState<{ path: string; size_bytes: number }[]>([]);
  useEffect(() => {
    if (!root) return;
    api.get<{ entries: { path: string; size_bytes: number }[] }>(
      `/api/storage/largest-files?root=${encodeURIComponent(root)}&limit=8`)
      .then((r) => setItems(r.entries))
      .catch(() => {});
  }, [root]);
  if (items.length === 0) return <p className="text-sm text-slate-400">No scan data yet.</p>;
  return (
    <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
      {items.map((f) => (
        <li key={f.path} className="flex items-center gap-2 py-2">
          <span className="truncate font-mono text-xs">{f.path}</span>
          <span className="ml-auto shrink-0 text-xs font-medium">{formatBytes(f.size_bytes)}</span>
        </li>
      ))}
    </ul>
  );
}
