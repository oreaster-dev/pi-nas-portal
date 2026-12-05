import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, Heart, Trash2 } from "lucide-react";
import { api, ApiError } from "../api/client";
import { formatRelative, parentPath } from "../lib/format";
import { useToast } from "../store/toast";
import { FileTypeIcon } from "../components/FileIcon";
import { Button, Card, EmptyState, Skeleton } from "../components/ui";

interface Fav { root: string; path: string; name: string; is_dir: number; added_at: number; }

export default function Favorites() {
  const [items, setItems] = useState<Fav[] | null>(null);
  const toast = useToast();

  const load = () =>
    api.get<{ entries: Fav[] }>("/api/files/favorites")
      .then((r) => setItems(r.entries))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  const remove = async (f: Fav) => {
    try {
      await api.post("/api/files/favorites/remove", { root: f.root, path: f.path });
      setItems((x) => x?.filter((i) => !(i.root === f.root && i.path === f.path)) ?? null);
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  return (
    <div className="p-4">
      <h1 className="mb-4 text-xl font-semibold">Favorites</h1>
      {items === null ? (
        <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : items.length === 0 ? (
        <Card><EmptyState icon={<Heart size={44} strokeWidth={1.2} />}
          title="No favorites yet"
          hint="Right-click any file or folder in My Files and choose Add to favorites."
          action={<Link to="/files"><Button size="sm"><FolderOpen size={14} /> Browse files</Button></Link>} /></Card>
      ) : (
        <Card className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((f) => (
            <div key={`${f.root}:${f.path}`} className="flex items-center gap-3 px-4 py-3">
              <FileTypeIcon kind={f.is_dir ? "folder" : "other"} size={20} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{f.name || f.path}</div>
                <div className="truncate text-xs text-slate-400">
                  {f.root}:{f.path} · added {formatRelative(f.added_at)}
                </div>
              </div>
              <Link to={`/files?root=${encodeURIComponent(f.root)}&path=${encodeURIComponent(
                f.is_dir ? f.path : parentPath(f.path))}`}>
                <Button size="xs" variant="outline"><FolderOpen size={13} /> Open</Button>
              </Link>
              <Button size="xs" variant="ghost" onClick={() => void remove(f)}
                className="text-rose-500"><Trash2 size={13} /></Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
