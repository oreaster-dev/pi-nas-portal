import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft, ChevronRight, Download, ExternalLink, FileText, X, ZoomIn,
} from "lucide-react";

const isIOS = /iPhone|iPad|iPod/i.test(
  typeof navigator !== "undefined" ? navigator.userAgent : "");
import { rawUrl, downloadUrl } from "../api/client";
import { renderMarkdown } from "../lib/markdown";
import { formatBytes, formatDate } from "../lib/format";
import { Button, Spinner } from "./ui";

export interface PreviewEntry {
  root: string;
  path: string;
  name: string;
  kind: string;
  size: number;
  modified: number;
  mime?: string;
}

const TEXT_EXTS = new Set(["txt", "log", "csv", "json", "xml", "yaml", "yml", "toml",
  "ini", "conf", "cfg", "py", "js", "ts", "tsx", "jsx", "html", "css", "sh", "c",
  "cpp", "h", "rs", "go", "java", "rb", "php", "sql", "service", "desktop", "env"]);

function extOf(name: string) {
  return name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
}

export function canPreview(e: PreviewEntry): boolean {
  if (e.kind === "image" || e.kind === "video" || e.kind === "audio") return true;
  if (e.name.toLowerCase().endsWith(".pdf")) return true;
  if (e.name.toLowerCase().endsWith(".md")) return true;
  return TEXT_EXTS.has(extOf(e.name)) && e.size < 8 * 1024 * 1024;
}

export function PreviewModal({ entries, index, onClose, onNavigate }: {
  entries: PreviewEntry[];
  index: number;
  onClose: () => void;
  onNavigate: (i: number) => void;
}) {
  const entry = entries[index];
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState(false);
  const [loadingText, setLoadingText] = useState(false);
  const [zoom, setZoom] = useState(false);

  const prev = useCallback(
    () => index > 0 && onNavigate(index - 1), [index, onNavigate]);
  const next = useCallback(
    () => index < entries.length - 1 && onNavigate(index + 1), [index, entries.length, onNavigate]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", h);
    // Let the phone's back button/gesture close the viewer instead of
    // navigating away from the page.
    window.history.pushState({ preview: true }, "");
    const onPop = () => onClose();
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("keydown", h);
      window.removeEventListener("popstate", onPop);
    };
  }, [onClose, prev, next]);

  // Swipe down to dismiss (touch devices).
  const touchStartY = useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    touchStartY.current = e.touches[0].clientY;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchStartY.current === null) return;
    const dy = e.changedTouches[0].clientY - touchStartY.current;
    touchStartY.current = null;
    if (dy > 90) onClose();
  };

  useEffect(() => {
    setText(null);
    setTextError(false);
    setZoom(false);
    if (!entry) return;
    const ext = extOf(entry.name);
    const isText = (entry.kind === "document" || entry.kind === "code" || ext === "md")
      && !entry.name.toLowerCase().endsWith(".pdf");
    if (isText) {
      setLoadingText(true);
      fetch(rawUrl(entry.root, entry.path), { credentials: "same-origin" })
        .then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((t) => setText(t.slice(0, 2_000_000)))
        .catch(() => setTextError(true))
        .finally(() => setLoadingText(false));
    }
  }, [entry]);

  if (!entry) return null;
  const raw = rawUrl(entry.root, entry.path);
  const ext = extOf(entry.name);

  let body: React.ReactNode;
  if (entry.kind === "image") {
    body = (
      <div className={`flex h-full items-center justify-center overflow-auto bg-black/90 ${zoom ? "" : "p-2"}`}>
        <img src={raw} alt={entry.name} onClick={() => setZoom((z) => !z)}
          className={`${zoom ? "max-w-none" : "max-h-full max-w-full"} rounded shadow-pop cursor-zoom-in`} />
      </div>
    );
  } else if (entry.kind === "video") {
    body = (
      <div className="flex h-full items-center justify-center bg-black p-2">
        <video key={raw} src={raw} controls autoPlay={false}
          className="max-h-full max-w-full rounded" />
      </div>
    );
  } else if (entry.kind === "audio") {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-6 bg-gradient-to-br from-slate-800 to-slate-900 p-8">
        <div className="flex h-24 w-24 items-center justify-center rounded-2xl bg-accent-600/20 text-accent-400 text-4xl font-bold">
          {entry.name.slice(0, 1).toUpperCase()}
        </div>
        <div className="max-w-md truncate text-sm text-slate-300">{entry.name}</div>
        <audio key={raw} src={raw} controls className="w-full max-w-md" />
      </div>
    );
  } else if (entry.name.toLowerCase().endsWith(".pdf")) {
    if (isIOS) {
      // iOS Safari can't render PDFs in an iframe — open in a native tab
      // (Safari's built-in PDF viewer) instead.
      body = (
        <div className="flex h-full flex-col items-center justify-center gap-4 bg-slate-900 p-8 text-center">
          <FileText size={56} className="text-rose-400" />
          <div className="max-w-xs truncate text-sm text-slate-300">{entry.name}</div>
          <div className="flex gap-2">
            <a href={raw} target="_blank" rel="noopener noreferrer">
              <Button size="sm"><ExternalLink size={14} /> Open PDF</Button>
            </a>
            <a href={downloadUrl(entry.root, entry.path)}>
              <Button size="sm" variant="outline"><Download size={14} /> Download</Button>
            </a>
          </div>
          <p className="text-xs text-slate-500">Opens in Safari's built-in PDF viewer</p>
        </div>
      );
    } else {
      body = <iframe title={entry.name} src={raw} className="h-full w-full bg-white" />;
    }
  } else if (loadingText) {
    body = <div className="flex h-full items-center justify-center"><Spinner size={28} /></div>;
  } else if (textError) {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-slate-400">
        <p>Preview unavailable for this file.</p>
        <a href={downloadUrl(entry.root, entry.path)}><Button size="sm"><Download size={14} /> Download</Button></a>
      </div>
    );
  } else if (ext === "md" && text !== null) {
    body = (
      <div className="h-full overflow-y-auto bg-white p-6 dark:bg-slate-900">
        <div className="mx-auto max-w-2xl text-sm leading-relaxed"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
      </div>
    );
  } else {
    body = (
      <div className="h-full overflow-auto bg-slate-950 p-4">
        <pre className="text-xs leading-relaxed text-slate-200">{text}</pre>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-slate-950/95 animate-fade-in"
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="safe-top-fallback flex min-h-12 shrink-0 items-center gap-2 px-3 pt-2 text-slate-200">
        <button onClick={onClose}
          className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-2 text-sm font-medium hover:bg-white/20"
          aria-label="Close preview">
          <X size={18} /> <span className="hidden xs:inline">Close</span>
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{entry.name}</div>
          <div className="text-[11px] text-slate-400">
            {formatBytes(entry.size)} · {formatDate(entry.modified)}
            {entries.length > 1 && ` · ${index + 1} of ${entries.length}`}
          </div>
        </div>
        <a href={raw} target="_blank" rel="noopener noreferrer"
          className="rounded-lg p-1.5 hover:bg-white/10" title="Open in new tab">
          <ExternalLink size={16} />
        </a>
        {entry.kind === "image" && (
          <button onClick={() => setZoom((z) => !z)} className="rounded-lg p-1.5 hover:bg-white/10" title="Toggle zoom">
            <ZoomIn size={16} />
          </button>
        )}
        <a href={downloadUrl(entry.root, entry.path)}
          className="rounded-lg p-1.5 hover:bg-white/10" title="Download">
          <Download size={16} />
        </a>
      </div>
      <div className="relative min-h-0 flex-1">{body}</div>
      {index > 0 && (
        <button onClick={prev} aria-label="Previous"
          className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70">
          <ChevronLeft size={22} />
        </button>
      )}
      {index < entries.length - 1 && (
        <button onClick={next} aria-label="Next"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70">
          <ChevronRight size={22} />
        </button>
      )}
    </div>
  );
}
