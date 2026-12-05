import { useCallback, useEffect, useState } from "react";
import { ChevronRight, FolderOpen, Image as ImageIcon, RefreshCw, Search } from "lucide-react";
import { api, thumbUrl, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useToast } from "../store/toast";
import { PreviewEntry, PreviewModal } from "../components/PreviewModal";
import { Button, EmptyState, Input, Select, Skeleton } from "../components/ui";

interface Entry {
  name: string; path: string; root: string; is_dir: boolean;
  size: number; kind: string; modified: number;
}

interface RootInfo { name: string; label: string; exists: boolean; }

export default function Photos() {
  const toast = useToast();
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState("");
  const [path, setPath] = useState("");
  const [media, setMedia] = useState<Entry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [idx, setIdx] = useState<number | null>(null);

  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots").then((r) => {
      setRoots(r.roots);
      const first = r.roots.find((x) => x.exists);
      if (first) setRoot(first.name);
    }).catch((e) => toast.push("error", (e as ApiError).message));
  }, []);

  const scan = useCallback(async () => {
    if (!root) return;
    setLoading(true);
    try {
      const r = await api.get<{ entries: Entry[]; truncated: boolean }>(
        `/api/files/search?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}` +
        `&kinds=image,video`);
      setMedia(r.entries.filter((e) => !e.is_dir));
      setTruncated(r.truncated);
    } catch (e) {
      toast.push("error", (e as ApiError).message);
    } finally {
      setLoading(false);
    }
  }, [root, path]);

  useEffect(() => { if (root) void scan(); }, [root]);

  const images = media?.filter((m) => m.kind === "image") ?? [];
  const videos = media?.filter((m) => m.kind === "video") ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h1 className="text-base font-semibold">Photos & Videos</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select value={root} onChange={(e) => { setRoot(e.target.value); setPath(""); setMedia(null); }}
            className="w-auto py-1.5 text-sm" aria-label="Storage root">
            {roots.map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
          </Select>
          <div className="flex items-center gap-1">
            <FolderOpen size={14} className="text-slate-400" />
            <Input value={path} onChange={(e) => setPath(e.target.value)}
              placeholder="Folder (empty = entire root)" className="w-52 py-1.5 text-sm" />
          </div>
          <Button size="sm" onClick={() => void scan()} loading={loading}>
            <Search size={14} /> Browse media
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {loading && !media ? (
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {Array.from({ length: 16 }).map((_, i) => <Skeleton key={i} className="aspect-square" />)}
          </div>
        ) : !media ? (
          <EmptyState icon={<ImageIcon size={44} strokeWidth={1.2} />}
            title="Browse your media library"
            hint="Media is listed on demand — nothing is indexed in the background. Optionally narrow to a folder, then choose Browse media."
            action={<Button size="sm" onClick={() => void scan()}><RefreshCw size={14} /> Browse media</Button>} />
        ) : media.length === 0 ? (
          <EmptyState icon={<ImageIcon size={44} strokeWidth={1.2} />}
            title="No photos or videos found"
            hint={path ? `Nothing under "${path}". Try the whole root.` : "This root has no media files."} />
        ) : (
          <>
            <p className="mb-3 text-xs text-slate-400">
              {images.length} photos · {videos.length} videos
              {truncated && " · results truncated, narrow the folder"}
            </p>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
              {media.map((m, i) => (
                <button key={m.path}
                  className="group relative aspect-square overflow-hidden rounded-xl bg-slate-200 dark:bg-slate-800"
                  onClick={() => setIdx(i)}>
                  <img src={thumbUrl(m.root, m.path, 320)} alt={m.name} loading="lazy"
                    className="h-full w-full object-cover transition group-hover:scale-105"
                    onError={(e) => { (e.target as HTMLImageElement).style.opacity = "0"; }} />
                  {m.kind === "video" && (
                    <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                      video
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 hidden truncate bg-black/60 px-1.5 py-1 text-[10px] text-white group-hover:block">
                    {m.name} · {formatBytes(m.size)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {idx !== null && media && (
        <PreviewModal entries={media as PreviewEntry[]} index={idx}
          onClose={() => setIdx(null)} onNavigate={setIdx} />
      )}
    </div>
  );
}
