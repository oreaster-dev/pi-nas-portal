import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, History, Trash2 } from "lucide-react";
import { api, downloadUrl, ApiError } from "../api/client";
import { formatRelative, parentPath } from "../lib/format";
import { useToast } from "../store/toast";
import { FileTypeIcon } from "../components/FileIcon";
import { Button, Card, ConfirmDialog, EmptyState, Skeleton } from "../components/ui";

interface Rec { root: string; path: string; name: string; is_dir: number; accessed_at: number; }

export default function Recent() {
  const [items, setItems] = useState<Rec[] | null>(null);
  const [clearing, setClearing] = useState(false);
  const toast = useToast();

  const load = () =>
    api.get<{ entries: Rec[] }>("/api/files/recent")
      .then((r) => setItems(r.entries))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  const clear = async () => {
    try {
      await api.post("/api/files/recent/clear");
      setItems([]);
      toast.push("success", "Recent history cleared");
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setClearing(false);
  };

  return (
    <div className="p-4">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Recent Files</h1>
        {items && items.length > 0 && (
          <Button size="sm" variant="outline" className="text-rose-500"
            onClick={() => setClearing(true)}>
            <Trash2 size={14} /> Clear history
          </Button>
        )}
      </div>
      <ConfirmDialog open={clearing} danger title="Clear recent files?"
        body="This only clears your recent-files list — no files are deleted."
        confirmText="Clear" onClose={() => setClearing(false)}
        onConfirm={() => void clear()} />
      {items === null ? (
        <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : items.length === 0 ? (
        <Card><EmptyState icon={<History size={44} strokeWidth={1.2} />}
          title="No recent files"
          hint="Files you open or download will appear here."
          action={<Link to="/files"><Button size="sm"><FolderOpen size={14} /> Browse files</Button></Link>} /></Card>
      ) : (
        <Card className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((f) => (
            <div key={`${f.root}:${f.path}`} className="flex items-center gap-3 px-4 py-3">
              <FileTypeIcon kind={f.is_dir ? "folder" : "other"} size={20} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{f.name}</div>
                <div className="truncate text-xs text-slate-400">
                  {f.root}:{f.path} · {formatRelative(f.accessed_at)}
                </div>
              </div>
              <Link to={`/files?root=${encodeURIComponent(f.root)}&path=${encodeURIComponent(
                f.is_dir ? f.path : parentPath(f.path))}`}>
                <Button size="xs" variant="outline"><FolderOpen size={13} /> Locate</Button>
              </Link>
              {!f.is_dir && (
                <a href={downloadUrl(f.root, f.path)}>
                  <Button size="xs" variant="ghost">Download</Button>
                </a>
              )}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
