import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image as ImageIcon, RefreshCw } from "lucide-react";
import { api, thumbUrl, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useToast } from "../store/toast";
import { PreviewEntry, PreviewModal } from "../components/PreviewModal";
import { Button, EmptyState, Skeleton } from "../components/ui";
import { FileTypeIcon } from "../components/FileIcon";

interface Entry {
  name: string; path: string; root: string; is_dir: boolean;
  size: number; kind: string; modified: number;
}
interface RootInfo { name: string; label: string; exists: boolean; }

const MEDIA_DIR_RE = /^(photos?|pictures?|videos?|movies?)$/i;
const PAGE = 60; // render this many tiles at a time (scroll to load more)

export default function Photos() {
  const toast = useToast();
  const [media, setMedia] = useState<Entry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [idx, setIdx] = useState<number | null>(null);
  const [shown, setShown] = useState(PAGE);
  const scrollRef = useRef<HTMLDivElement>(null);

  const scan = useCallback(async () => {
    setLoading(true);
    setShown(PAGE);
    try {
      const { roots } = await api.get<{ roots: RootInfo[] }>("/api/files/roots");
      const all: Entry[] = [];
      let trunc = false;
      for (const r of roots.filter((x) => x.exists)) {
        try {
          const listing = await api.get<{ entries: Entry[] }>(
            `/api/files/list?root=${encodeURIComponent(r.name)}&limit=1000`);
          const mediaDirs = listing.entries.filter((e) => e.is_dir && MEDIA_DIR_RE.test(e.name));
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

  // Load more tiles as you near the bottom (only render what's needed).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 600) {
        setShown((s) => (media && s < media.length ? Math.min(s + PAGE, media.length) : s));
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [media]);

  const images = media?.filter((m) => m.kind === "image") ?? [];
  const videos = media?.filter((m) => m.kind === "video") ?? [];
  const visible = useMemo(() => (media ? media.slice(0, shown) : []), [media, shown]);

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

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-3">
        {loading && !media ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {Array.from({ length: 18 }).map((_, i) => <Skeleton key={i} className="aspect-square" />)}
          </div>
        ) : !media || media.length === 0 ? (
          <EmptyState icon={<ImageIcon size={44} strokeWidth={1.2} />}
            title="No photos or videos found"
            hint="Media from each share's Photos/Videos folders appears here automatically. Tap Refresh after adding some." />
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
              {visible.map((m, i) => (
                <MediaTile key={`${m.root}:${m.path}`} entry={m} onOpen={() => setIdx(i)} />
              ))}
            </div>
            {media.length > shown && (
              <p className="py-3 text-center text-xs text-slate-400">
                Showing {shown} of {media.length} — scroll for more
              </p>
            )}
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

/** A tile that only requests its thumbnail when scrolled into view. */
function MediaTile({ entry, onOpen }: { entry: Entry; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [inView, setInView] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <button ref={ref}
      className="group relative aspect-square overflow-hidden rounded-xl bg-slate-200 dark:bg-slate-800"
      onClick={onOpen}>
      {inView && !failed ? (
        <img src={thumbUrl(entry.root, entry.path, 320)} alt={entry.name} loading="lazy"
          className="h-full w-full object-cover transition group-hover:scale-105"
          onError={() => setFailed(true)} />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <FileTypeIcon kind={entry.kind} size={28} />
        </div>
      )}
      {entry.kind === "video" && (
        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
          video
        </span>
      )}
      <span className="absolute inset-x-0 bottom-0 hidden truncate bg-black/60 px-1.5 py-1 text-[10px] text-white group-hover:block">
        {entry.name} · {formatBytes(entry.size)}
      </span>
    </button>
  );
}
