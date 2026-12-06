import { useCallback, useEffect, useState } from "react";
import { Image as ImageIcon, RefreshCw } from "lucide-react";
import { api, thumbUrl, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useToast } from "../store/toast";
import { PreviewEntry, PreviewModal } from "../components/PreviewModal";
import { Button, EmptyState, Skeleton } from "../components/ui";

interface Entry {
  name: string; path: string; root: string; is_dir: boolean;
  size: number; kind: string; modified: number;
}
interface RootInfo { name: string; label: string; exists: boolean; }

// Folders your media lives in, by name (top level of each share).
const MEDIA_DIR_RE = /^(photos?|pictures?|videos?|movies?)$/i;

export default function Photos() {
  const toast = useToast();
  const [media, setMedia] = useState<Entry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [idx, setIdx] = useState<number | null>(null);

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      const { roots } = await api.get<{ roots: RootInfo[] }>("/api/files/roots");
      const all: Entry[] = [];
      let trunc = false;
      for (const r of roots.filter((x) => x.exists)) {
        try {
          // Find the share's Photos/Videos folders at the top level.
          const listing = await api.get<{ entries: Entry[]; total: number }>(
            `/api/files/list?root=${encodeURIComponent(r.name)}&limit=1000`);
          const mediaDirs = listing.entries.filter(
            (e) => e.is_dir && MEDIA_DIR_RE.test(e.name));
          // If the share has media folders, browse just those; otherwise fall
          // back to the whole share.
          const targets = mediaDirs.length ? mediaDirs.map((d) => d.path) : [""];
          for (const t of targets) {
            const res = await api.get<{ entries: Entry[]; truncated: boolean }>(
              `/api/files/search?root=${encodeURIComponent(r.name)}` +
              `&path=${encodeURIComponent(t)}&kinds=image,video&limit=2000`);
            all.push(...res.entries.filter((e) => !e.is_dir));
            trunc = trunc || res.truncated;
          }
        } catch { /* skip shares that fail */ }
      }
      // de-duplicate and show newest first
      const seen = new Set<string>();
      const unique = all.filter((e) => {
        const k = `${e.root}:${e.path}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      unique.sort((a, b) => b.modified - a.modified);
      setMedia(unique);
      setTruncated(trunc);
    } catch (e) {
      toast.push("error", (e as ApiError).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void scan(); }, [scan]);

  const images = media?.filter((m) => m.kind === "image") ?? [];
  const videos = media?.filter((m) => m.kind === "video") ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h1 className="text-base font-semibold">Photos & Videos</h1>
        {media !== null && (
          <span className="text-xs text-slate-400">
            {images.length} photos · {videos.length} videos
            {truncated && " · truncated"}
          </span>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void scan()}
          loading={loading}>
          <RefreshCw size={14} /> Refresh
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {loading && !media ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {Array.from({ length: 18 }).map((_, i) => <Skeleton key={i} className="aspect-square" />)}
          </div>
        ) : !media || media.length === 0 ? (
          <EmptyState icon={<ImageIcon size={44} strokeWidth={1.2} />}
            title="No photos or videos found"
            hint="Media from each share's Photos/Videos folders appears here automatically. Tap Refresh after adding some." />
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {media.map((m, i) => (
              <button key={`${m.root}:${m.path}`}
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
        )}
      </div>

      {idx !== null && media && (
        <PreviewModal entries={media as PreviewEntry[]} index={idx}
          onClose={() => setIdx(null)} onNavigate={setIdx} />
      )}
    </div>
  );
}
