import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FileText, FolderOpen } from "lucide-react";
import { api, ApiError } from "../api/client";
import { baseName, formatBytes, formatDate, parentPath } from "../lib/format";
import { useToast } from "../store/toast";
import { Button, Card, EmptyState, Select, Skeleton } from "../components/ui";

interface RootInfo { name: string; label: string; exists: boolean; }
interface BigFile { path: string; size_bytes: number; modified: number; }

export default function LargestFiles() {
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState("");
  const [items, setItems] = useState<BigFile[] | null>(null);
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
    api.get<{ scan_id: string | null; entries: BigFile[] }>(
      `/api/storage/largest-files?root=${encodeURIComponent(root)}&limit=200`)
      .then((r) => { setItems(r.entries); setHasScan(!!r.scan_id); })
      .catch((e) => toast.push("error", (e as ApiError).message));
  }, [root]);

  return (
    <div className="p-4">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Largest Files</h1>
          <p className="text-sm text-slate-400">From the most recent completed storage scan.</p>
        </div>
        <Select value={root} onChange={(e) => setRoot(e.target.value)} className="ml-auto w-44">
          {roots.map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
        </Select>
      </div>
      {items === null ? (
        <div className="space-y-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : !hasScan || items.length === 0 ? (
        <Card><EmptyState icon={<FileText size={40} strokeWidth={1.2} />}
          title="No scan data available"
          hint="Run a storage scan first — results feed this report."
          action={<Link to="/storage/analyzer"><Button size="sm">Open Storage Analyzer</Button></Link>} /></Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800">
                <th className="th w-10">#</th><th className="th">File</th>
                <th className="th hidden sm:table-cell">Modified</th>
                <th className="th text-right">Size</th><th className="th w-24"></th>
              </tr>
            </thead>
            <tbody>
              {items.map((f, i) => (
                <tr key={f.path} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                  <td className="td text-slate-400">{i + 1}</td>
                  <td className="td">
                    <div className="font-medium">{baseName(f.path)}</div>
                    <div className="truncate font-mono text-[11px] text-slate-400">{f.path}</div>
                  </td>
                  <td className="td hidden text-slate-500 sm:table-cell">{formatDate(f.modified)}</td>
                  <td className="td text-right font-semibold">{formatBytes(f.size_bytes)}</td>
                  <td className="td text-right">
                    <Link to={`/files?root=${encodeURIComponent(root)}&path=${encodeURIComponent(parentPath(f.path))}`}>
                      <Button size="xs" variant="ghost"><FolderOpen size={13} /> Open</Button>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
