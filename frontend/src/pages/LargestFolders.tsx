import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, Folders } from "lucide-react";
import { api, ApiError } from "../api/client";
import { formatBytes, formatDate } from "../lib/format";
import { useToast } from "../store/toast";
import { Button, Card, EmptyState, Select, Skeleton } from "../components/ui";

interface RootInfo { name: string; label: string; exists: boolean; }
interface BigFolder {
  path: string; size_bytes: number; apparent_bytes: number;
  file_count: number; scanned_at: number;
}

export default function LargestFolders() {
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState("");
  const [items, setItems] = useState<BigFolder[] | null>(null);
  const [hasScan, setHasScan] = useState(true);
  const toast = useToast();

  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots?all=1").then((r) => {
      setRoots(r.roots);
      const first = r.roots.find((x) => x.exists);
      if (first) setRoot(first.name);
    }).catch((e) => toast.push("error", (e as ApiError).message));
  }, []);

  useEffect(() => {
    if (!root) return;
    setItems(null);
    api.get<{ scan_id: string | null; entries: BigFolder[] }>(
      `/api/storage/largest-folders?root=${encodeURIComponent(root)}&limit=200`)
      .then((r) => { setItems(r.entries); setHasScan(!!r.scan_id); })
      .catch((e) => toast.push("error", (e as ApiError).message));
  }, [root]);

  const max = Math.max(1, ...(items ?? []).map((f) => f.size_bytes));

  return (
    <div className="p-4">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Largest Folders</h1>
          <p className="text-sm text-slate-400">
            Total size per folder from the most recent scan (disk usage, not apparent size).
          </p>
        </div>
        <Select value={root} onChange={(e) => setRoot(e.target.value)} className="ml-auto w-44">
          {roots.map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
        </Select>
      </div>
      {items === null ? (
        <div className="space-y-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : !hasScan || items.length === 0 ? (
        <Card><EmptyState icon={<Folders size={40} strokeWidth={1.2} />}
          title="No scan data available"
          hint="Run a storage scan first — results feed this report."
          action={<Link to="/storage/analyzer"><Button size="sm">Open Storage Analyzer</Button></Link>} /></Card>
      ) : (
        <Card className="p-0">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((f) => (
              <div key={f.path || "/"} className="px-4 py-2.5">
                <div className="flex items-center gap-2 text-sm">
                  <Link to={`/files?root=${encodeURIComponent(root)}&path=${encodeURIComponent(f.path)}`}
                    className="truncate font-mono text-xs font-medium text-accent-600 hover:underline dark:text-accent-400">
                    /{f.path}
                  </Link>
                  <span className="ml-auto shrink-0 text-xs text-slate-400">
                    {f.file_count} files · scanned {formatDate(f.scanned_at)}
                  </span>
                  <span className="w-20 shrink-0 text-right text-sm font-semibold">
                    {formatBytes(f.size_bytes)}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-accent-500/70"
                    style={{ width: `${(f.size_bytes / max) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
