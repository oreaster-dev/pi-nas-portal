import {
  useCallback, useEffect, useMemo, useRef, useState,
} from "react";
import {
  ArrowLeft, ArrowRight, CheckSquare, ChevronRight, Copy, Download, FolderInput,
  FolderPlus, Grid, Heart, Info, LayoutList, MoreVertical, Pencil, RefreshCw,
  Scissors, Search, Square, Trash2, Upload, X,
} from "lucide-react";
import { api, downloadUrl, thumbUrl, uploadChunk, zipUrl, ApiError } from "../api/client";
import { baseName, formatBytes, formatDate, joinPath, parentPath } from "../lib/format";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { FileTypeIcon } from "./FileIcon";
import { canPreview, PreviewEntry, PreviewModal } from "./PreviewModal";
import {
  Button, ConfirmDialog, ContextMenu, Dropdown, EmptyState, Field, Input, MenuItem,
  Modal, ProgressBar, Select, Skeleton,
} from "./ui";

export interface Entry {
  name: string; path: string; root: string; is_dir: boolean; size: number;
  modified: number; kind: string; owner: string; group: string; permissions: string;
  read_only?: boolean;
}

interface Listing {
  entries: Entry[]; total: number; path: string; root: string;
  folder_size: number | null; folder_size_stale: boolean; read_only: boolean;
}

interface RootInfo {
  name: string; label: string; read_only: boolean; exists: boolean;
}

interface UploadItem {
  id: string; name: string; size: number; sent: number;
  status: "uploading" | "done" | "error" | "cancelled"; error?: string;
  file: File;
}

const PAGE = 200;
const CHUNK = 8 * 1024 * 1024;

export function FileBrowser({ initialRoot, initialPath, searchQuery }: {
  initialRoot?: string; initialPath?: string; searchQuery?: string;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState(initialRoot ?? "");
  const [path, setPath] = useState(initialPath ?? "");
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [view, setView] = useState<"grid" | "list">(
    () => (localStorage.getItem("pinas-view") as "grid" | "list") || "list");
  const [sort, setSort] = useState("name");
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  // back/forward navigation history
  const historyRef = useRef<string[]>([initialPath ?? ""]);
  const historyIdx = useRef(0);
  const navFromHistory = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: Entry | null } | null>(null);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<{ paths: string[]; cut: boolean } | null>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [searchResults, setSearchResults] = useState<Entry[] | null>(null);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(new Set());

  // dialogs
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Entry | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Entry[] | null>(null);
  const [moveCopy, setMoveCopy] = useState<{ paths: string[]; copy: boolean } | null>(null);
  const [propsEntry, setPropsEntry] = useState<Entry | null>(null);
  const [busy, setBusy] = useState(false);

  const lastSelected = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // ------------------------------------------------------------ data loading
  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots").then((r) => {
      const usable = r.roots.filter((x) => x.exists);
      setRoots(r.roots);
      if (!root && usable.length) setRoot(usable[0].name);
    }).catch((e) => toast.push("error", e.message));
  }, []);

  useEffect(() => {
    api.get<{ entries: { root: string; path: string }[] }>("/api/files/favorites")
      .then((r) => setFavorites(new Set(r.entries.map((e) => `${e.root}:${e.path}`))))
      .catch(() => {});
  }, []);

  const load = useCallback(async (offset = 0, append = false) => {
    if (!root) return;
    if (!append) setLoading(true); else setLoadingMore(true);
    try {
      const data = await api.get<Listing>(
        `/api/files/list?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}` +
        `&offset=${offset}&limit=${PAGE}&sort=${sort}&order=${order}`);
      setListing((prev) => append && prev
        ? { ...data, entries: [...prev.entries, ...data.entries] }
        : data);
      if (!append) setSelected(new Set());
    } catch (e) {
      toast.push("error", (e as ApiError).message);
      if (!append) setListing(null);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [root, path, sort, order]);

  useEffect(() => { setSearchResults(null); void load(); }, [load]);

  // record navigation history for back/forward
  useEffect(() => {
    if (navFromHistory.current) { navFromHistory.current = false; return; }
    const cur = historyRef.current[historyIdx.current];
    if (path !== cur) {
      historyRef.current = historyRef.current.slice(0, historyIdx.current + 1);
      historyRef.current.push(path);
      historyIdx.current = historyRef.current.length - 1;
    }
  }, [path]);

  const goBack = () => {
    if (historyIdx.current > 0) {
      historyIdx.current -= 1;
      navFromHistory.current = true;
      setPath(historyRef.current[historyIdx.current]);
    }
  };
  const goForward = () => {
    if (historyIdx.current < historyRef.current.length - 1) {
      historyIdx.current += 1;
      navFromHistory.current = true;
      setPath(historyRef.current[historyIdx.current]);
    }
  };
  const canBack = historyIdx.current > 0;
  const canFwd = historyIdx.current < historyRef.current.length - 1;

  // ------------------------------------------------------------ search
  useEffect(() => {
    if (searchQuery === undefined || !root) return;
    if (!searchQuery.trim()) { setSearchResults(null); return; }
    let cancelled = false;
    api.get<{ entries: Entry[]; truncated: boolean }>(
      `/api/files/search?root=${encodeURIComponent(root)}&q=${encodeURIComponent(searchQuery)}`)
      .then((r) => { if (!cancelled) { setSearchResults(r.entries); setSearchTruncated(r.truncated); } })
      .catch((e) => toast.push("error", (e as ApiError).message));
    return () => { cancelled = true; };
  }, [searchQuery, root]);

  // ------------------------------------------------------------ helpers
  const entries = useMemo(
    () => (searchResults ?? listing?.entries ?? []), [searchResults, listing]);
  const readOnly = listing?.read_only ?? false;

  const openEntry = useCallback((e: Entry) => {
    if (e.is_dir) {
      setPath(e.path);
      setSearchResults(null);
    } else if (canPreview(e as PreviewEntry)) {
      const previewables = entries.filter((x) => !x.is_dir && canPreview(x as PreviewEntry));
      setPreviewIdx(previewables.findIndex((x) => x.path === e.path));
    } else {
      window.location.href = downloadUrl(e.root, e.path);
    }
  }, [entries]);

  const refreshFavorites = useCallback(() => {
    api.get<{ entries: { root: string; path: string }[] }>("/api/files/favorites")
      .then((r) => setFavorites(new Set(r.entries.map((e) => `${e.root}:${e.path}`))))
      .catch(() => {});
  }, []);

  // ------------------------------------------------------------ selection
  const toggleSelectOnly = (e: Entry, ev?: { shiftKey?: boolean }) => {
    const key = e.path;
    setSelected((prev) => {
      const next = new Set(prev);
      if (ev?.shiftKey && lastSelected.current) {
        const a = entries.findIndex((x) => x.path === lastSelected.current);
        const b = entries.findIndex((x) => x.path === key);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        for (let i = lo; i <= hi && i >= 0; i++) next.add(entries[i].path);
      } else if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    lastSelected.current = key;
  };

  /** Primary click behaviour: open in normal mode, toggle in select mode.
   *  Ctrl/Cmd+click always toggles selection (desktop power users). */
  const handleItemClick = (e: Entry, ev: React.MouseEvent) => {
    if (selectMode || ev.ctrlKey || ev.metaKey) {
      toggleSelectOnly(e, ev);
      return;
    }
    if (ev.shiftKey) {
      toggleSelectOnly(e, ev);
      setSelectMode(true);
      return;
    }
    openEntry(e);
  };

  const allSelected = entries.length > 0 && selected.size === entries.length;
  const toggleSelectAll = () => {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(entries.map((e) => e.path)));
  };
  const exitSelectMode = () => { setSelectMode(false); setSelected(new Set()); };

  // ------------------------------------------------------------ operations
  const doDelete = async (targets: Entry[]) => {
    setBusy(true);
    try {
      await api.post("/api/files/delete", { root, paths: targets.map((t) => t.path) });
      toast.push("success", `Deleted ${targets.length} item(s)`);
      setDeleteTargets(null);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const doPaste = async () => {
    if (!clipboard) return;
    setBusy(true);
    try {
      await api.post(`/api/files/${clipboard.cut ? "move" : "copy"}`,
        { root, paths: clipboard.paths, destination: path });
      toast.push("success", clipboard.cut ? "Moved" : "Copied");
      if (clipboard.cut) setClipboard(null);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const toggleFavorite = async (e: Entry) => {
    const key = `${e.root}:${e.path}`;
    try {
      if (favorites.has(key)) {
        await api.post("/api/files/favorites/remove", { root: e.root, path: e.path });
        toast.push("info", "Removed from favorites");
      } else {
        await api.post("/api/files/favorites",
          { root: e.root, path: e.path, name: e.name, is_dir: e.is_dir });
        toast.push("success", "Added to favorites");
      }
      refreshFavorites();
    } catch (err) { toast.push("error", (err as ApiError).message); }
  };

  // ------------------------------------------------------------ uploads
  const uploadFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const items: UploadItem[] = files.map((f) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: f.name, size: f.size, sent: 0, status: "uploading", file: f,
    }));
    setUploads((u) => [...u, ...items]);
    for (const item of items) {
      try {
        const start = await api.post<{ upload_id: string; received: number }>(
          "/api/files/upload/start",
          { root, path, name: item.name, size: item.size });
        let offset = start.received;
        while (offset < item.size) {
          const blob = item.file.slice(offset, offset + CHUNK);
          try {
            const r = await uploadChunk(
              `/api/files/upload/${start.upload_id}/chunk?offset=${offset}`, blob);
            offset = r.received;
          } catch (e) {
            if ((e as ApiError).code === "offset_mismatch") {
              const st = await api.get<{ received: number }>(
                `/api/files/upload/${start.upload_id}/status`);
              offset = st.received;
              continue;
            }
            throw e;
          }
          setUploads((u) => u.map((x) => x.id === item.id ? { ...x, sent: offset } : x));
        }
        await api.post(`/api/files/upload/${start.upload_id}/complete`);
        setUploads((u) => u.map((x) => x.id === item.id ? { ...x, status: "done", sent: x.size } : x));
      } catch (e) {
        setUploads((u) => u.map((x) => x.id === item.id
          ? { ...x, status: "error", error: (e as ApiError).message } : x));
      }
    }
    void load();
    setTimeout(() => setUploads((u) => u.filter((x) => x.status === "uploading")), 4000);
  }, [root, path, load]);

  // drag & drop
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let depth = 0;
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault(); depth++; setDragActive(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      depth--; if (depth <= 0) { depth = 0; setDragActive(false); }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault(); depth = 0; setDragActive(false);
      if (readOnly) { toast.push("error", "This location is read-only"); return; }
      void uploadFiles(Array.from(e.dataTransfer?.files ?? []));
    };
    el.addEventListener("dragenter", onDragEnter);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("dragover", onDragOver);
    el.addEventListener("drop", onDrop);
    return () => {
      el.removeEventListener("dragenter", onDragEnter);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("drop", onDrop);
    };
  }, [uploadFiles, readOnly, toast]);

  // ------------------------------------------------------------ context menu
  const menuItems = (entry: Entry | null): MenuItem[] => {
    const targets = entry
      ? (selected.has(entry.path) ? entries.filter((e) => selected.has(e.path)) : [entry])
      : [];
    const many = targets.length > 1;
    const items: MenuItem[] = [];
    if (entry && !many) {
      items.push({
        label: entry.is_dir ? "Open folder" : "Open",
        icon: <ChevronRight size={15} />, onClick: () => openEntry(entry),
      });
      items.push({
        label: favorites.has(`${entry.root}:${entry.path}`)
          ? "Remove from favorites" : "Add to favorites",
        icon: <Heart size={15} />, onClick: () => void toggleFavorite(entry),
      });
      items.push({ divider: true, label: "" });
    }
    if (targets.length) {
      items.push({
        label: many ? `Download ${targets.length} items` : "Download",
        icon: <Download size={15} />,
        onClick: () => {
          if (many) return;
          const t = targets[0];
          window.location.href = t.is_dir ? zipUrl(t.root, t.path) : downloadUrl(t.root, t.path);
        },
        disabled: many,
      });
      if (!readOnly) {
        items.push({
          label: "Cut", icon: <Scissors size={15} />,
          onClick: () => setClipboard({ paths: targets.map((t) => t.path), cut: true }),
        });
        items.push({
          label: "Copy", icon: <Copy size={15} />,
          onClick: () => setClipboard({ paths: targets.map((t) => t.path), cut: false }),
        });
        if (!many) items.push({
          label: "Rename…", icon: <Pencil size={15} />, onClick: () => setRenameTarget(entry),
        });
        items.push({
          label: "Move to…", icon: <FolderInput size={15} />,
          onClick: () => setMoveCopy({ paths: targets.map((t) => t.path), copy: false }),
        });
        items.push({ divider: true, label: "" });
        items.push({
          label: many ? `Delete ${targets.length} items` : "Delete",
          icon: <Trash2 size={15} />, danger: true, onClick: () => setDeleteTargets(targets),
        });
      }
    }
    if (clipboard && !readOnly) {
      items.push({
        label: `Paste ${clipboard.paths.length} item(s) here`, icon: <FolderInput size={15} />,
        onClick: () => void doPaste(),
      });
    }
    if (!many) {
      items.push({ divider: true, label: "" });
      items.push({
        label: "New folder…", icon: <FolderPlus size={15} />,
        onClick: () => setMkdirOpen(true), disabled: readOnly,
      });
      if (entry) {
        items.push({
          label: "Select", icon: <CheckSquare size={15} />,
          onClick: () => { setSelectMode(true); toggleSelectOnly(entry); },
        });
        items.push({
          label: "Properties", icon: <Info size={15} />, onClick: () => setPropsEntry(entry),
        });
      }
    }
    return items;
  };

  // ------------------------------------------------------------ render
  const crumbs = path ? path.split("/") : [];
  const previewEntries = entries.filter((e) => !e.is_dir && canPreview(e as PreviewEntry));

  return (
    <div ref={containerRef} className={`relative flex h-full flex-col ${dragActive ? "drop-active" : ""}`}>
      {/* toolbar — row 1: navigation (back/forward, share, breadcrumbs) */}
      <div className="flex items-center gap-1 border-b border-slate-200 px-2 py-1.5 dark:border-slate-800">
        <button onClick={goBack} disabled={!canBack} aria-label="Back"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/60 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800">
          <ArrowLeft size={16} />
        </button>
        <button onClick={goForward} disabled={!canFwd} aria-label="Forward"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/60 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800">
          <ArrowRight size={16} />
        </button>
        <Select value={root} onChange={(e) => { setRoot(e.target.value); setPath(""); }}
          className="w-auto max-w-[110px] shrink-0 py-1 text-sm" aria-label="Storage root">
          {roots.map((r) => (
            <option key={r.name} value={r.name} disabled={!r.exists}>
              {r.label}{r.read_only ? " (ro)" : ""}
            </option>
          ))}
        </Select>

        <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          aria-label="Breadcrumbs">
          <button onClick={() => setPath("")}
            className="shrink-0 rounded px-1.5 py-1 font-medium text-accent-600 hover:bg-slate-200/60 dark:text-accent-400 dark:hover:bg-slate-800">
            {root || "…"}
          </button>
          {crumbs.map((c, i) => (
            <span key={i} className="flex shrink-0 items-center gap-0.5">
              <ChevronRight size={13} className="text-slate-300 dark:text-slate-600" />
              <button onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
                className={`max-w-[120px] truncate rounded px-1.5 py-1 hover:bg-slate-200/60 dark:hover:bg-slate-800
                  ${i === crumbs.length - 1 ? "font-semibold text-slate-700 dark:text-slate-200" : "text-slate-500 dark:text-slate-400"}`}>
                {c}
              </button>
            </span>
          ))}
        </nav>
      </div>

      {/* toolbar — row 2: view/sort/actions */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 px-2 py-1.5 dark:border-slate-800">
        {searchResults !== null ? (
          <Button size="sm" variant="secondary" onClick={() => setSearchResults(null)}>
            <X size={14} /> Clear search
          </Button>
        ) : (
          <>
            <Dropdown align="left"
              trigger={<Button size="sm" variant="ghost">
                Sort: {sort} {order === "desc" ? "↓" : "↑"}
              </Button>}
              items={[
                { label: "Name", onClick: () => { setSort("name"); setOrder("asc"); } },
                { label: "Size", onClick: () => { setSort("size"); setOrder("desc"); } },
                { label: "Type", onClick: () => { setSort("kind"); setOrder("asc"); } },
                { label: "Modified", onClick: () => { setSort("modified"); setOrder("desc"); } },
              ]} />
            <div className="flex rounded-lg border border-slate-200 dark:border-slate-700">
              <button onClick={() => { setView("list"); localStorage.setItem("pinas-view", "list"); }}
                className={`p-1.5 ${view === "list" ? "bg-slate-200/80 dark:bg-slate-700" : ""}`}
                aria-label="List view"><LayoutList size={15} /></button>
              <button onClick={() => { setView("grid"); localStorage.setItem("pinas-view", "grid"); }}
                className={`p-1.5 ${view === "grid" ? "bg-slate-200/80 dark:bg-slate-700" : ""}`}
                aria-label="Grid view"><Grid size={15} /></button>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void load()} title="Refresh">
              <RefreshCw size={14} />
            </Button>
            <Button size="sm" variant={selectMode ? "secondary" : "ghost"}
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
              title="Toggle selection mode">
              <CheckSquare size={14} /> <span className="hidden sm:inline">Select</span>
            </Button>
            {!readOnly && (
              <div className="ml-auto flex items-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setMkdirOpen(true)}>
                  <FolderPlus size={14} /> <span className="hidden sm:inline">New folder</span>
                </Button>
                <label>
                  <input type="file" multiple className="hidden"
                    onChange={(e) => {
                      void uploadFiles(Array.from(e.target.files ?? []));
                      e.target.value = "";
                    }} />
                  <span className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-accent-600 px-2.5 py-1.5 text-sm font-medium text-white hover:bg-accent-500">
                    <Upload size={14} /> <span className="hidden sm:inline">Upload</span>
                  </span>
                </label>
              </div>
            )}
          </>
        )}
      </div>

      {/* selection action bar */}
      {selectMode && (
        <div className="flex items-center gap-2 border-b border-accent-200 bg-accent-50 px-3 py-1.5 text-sm dark:border-accent-900 dark:bg-accent-950/40">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium">
            <input type="checkbox" className="h-4 w-4 accent-accent-600"
              checked={allSelected} onChange={toggleSelectAll} />
            All
          </label>
          <span className="font-medium">{selected.size} selected</span>
          {!readOnly && selected.size > 0 && (
            <>
              <Button size="xs" variant="ghost"
                onClick={() => setMoveCopy({ paths: [...selected], copy: false })}>
                <FolderInput size={13} /> Move
              </Button>
              <Button size="xs" variant="ghost"
                onClick={() => setMoveCopy({ paths: [...selected], copy: true })}>
                <Copy size={13} /> Copy
              </Button>
              <Button size="xs" variant="ghost" className="text-rose-600"
                onClick={() => setDeleteTargets(entries.filter((e) => selected.has(e.path)))}>
                <Trash2 size={13} /> Delete
              </Button>
            </>
          )}
          <Button size="xs" variant="ghost" className="ml-auto" onClick={exitSelectMode}>
            <X size={13} /> Done
          </Button>
        </div>
      )}

      {/* content */}
      <div className="min-h-0 flex-1 overflow-y-auto"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}>
        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10" />)}
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<FolderPlus size={44} strokeWidth={1.2} />}
            title={searchResults ? "No matching files" : "This folder is empty"}
            hint={searchResults
              ? "Try a different search term."
              : readOnly ? "This location is read-only." : "Drop files here or use Upload."}
          />
        ) : view === "list" ? (
          <table className="w-full">
            <thead className="sticky top-0 bg-white/95 backdrop-blur dark:bg-slate-900/95">
              <tr className="border-b border-slate-100 dark:border-slate-800">
                {selectMode && (
                  <th className="th w-8">
                    <input type="checkbox" className="h-4 w-4 accent-accent-600 align-middle"
                      checked={allSelected} onChange={toggleSelectAll} aria-label="Select all" />
                  </th>
                )}
                <th className="th">Name</th>
                <th className="th hidden w-24 sm:table-cell">Size</th>
                <th className="th hidden w-40 md:table-cell">Modified</th>
                <th className="th hidden w-24 lg:table-cell">Kind</th>
                <th className="th w-10"></th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.path}
                  className={`row-hover cursor-pointer border-b border-slate-50 dark:border-slate-800/50
                    ${selected.has(e.path) ? "bg-accent-50 dark:bg-accent-950/30" : ""}`}
                  onClick={(ev) => handleItemClick(e, ev)}
                  onContextMenu={(ev) => {
                    ev.preventDefault(); ev.stopPropagation();
                    setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
                  }}>
                  {selectMode && (
                    <td className="px-3 py-2">
                      <span onClick={(ev) => { ev.stopPropagation(); toggleSelectOnly(e); }}>
                        {selected.has(e.path)
                          ? <CheckSquare size={15} className="text-accent-500" />
                          : <Square size={15} className="text-slate-300 dark:text-slate-600" />}
                      </span>
                    </td>
                  )}
                  <td className="td">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileTypeIcon kind={e.kind} size={18} className="shrink-0" />
                      <span className="min-w-0 truncate font-medium">{e.name}</span>
                      {favorites.has(`${e.root}:${e.path}`) && (
                        <Heart size={11} className="shrink-0 fill-rose-400 text-rose-400" />
                      )}
                    </div>
                  </td>
                  <td className="td hidden text-slate-500 sm:table-cell">
                    {e.is_dir ? "—" : formatBytes(e.size)}
                  </td>
                  <td className="td hidden text-slate-500 md:table-cell">{formatDate(e.modified)}</td>
                  <td className="td hidden capitalize text-slate-400 lg:table-cell">{e.kind}</td>
                  <td className="px-2">
                    <button className="rounded p-1 text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
                      }}
                      aria-label={`Actions for ${e.name}`}>
                      <MoreVertical size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="grid grid-cols-3 gap-2 p-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {entries.map((e) => (
              <button key={e.path}
                className={`group relative flex flex-col items-center gap-1.5 rounded-xl p-3 text-center transition
                  hover:bg-slate-100 dark:hover:bg-slate-800/70
                  ${selected.has(e.path) ? "bg-accent-50 ring-1 ring-accent-400 dark:bg-accent-950/40" : ""}`}
                onClick={(ev) => handleItemClick(e, ev)}
                onContextMenu={(ev) => {
                  ev.preventDefault(); ev.stopPropagation();
                  setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
                }}>
                {selectMode && (
                  <span className="absolute left-1.5 top-1.5"
                    onClick={(ev) => { ev.stopPropagation(); toggleSelectOnly(e); }}>
                    {selected.has(e.path)
                      ? <CheckSquare size={16} className="text-accent-500 drop-shadow" />
                      : <Square size={16} className="text-slate-400 drop-shadow" />}
                  </span>
                )}
                {(e.kind === "image" || e.kind === "video") ? (
                  <img src={thumbUrl(e.root, e.path, 160)} alt="" loading="lazy"
                    className="h-16 w-16 rounded-lg object-cover"
                    onError={(ev) => {
                      (ev.target as HTMLImageElement).style.display = "none";
                      (ev.target as HTMLImageElement).nextElementSibling?.classList.remove("hidden");
                    }} />
                ) : null}
                <FileTypeIcon kind={e.kind} size={34}
                  className={(e.kind === "image" || e.kind === "video") ? "hidden" : ""} />
                <span className="w-full break-words text-xs leading-tight line-clamp-2">
                  {e.name}
                </span>
                {!e.is_dir && (
                  <span className="text-[10px] text-slate-400">{formatBytes(e.size)}</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* load more */}
        {!searchResults && listing && listing.entries.length < listing.total && (
          <div className="flex justify-center p-4">
            <Button variant="secondary" size="sm" loading={loadingMore}
              onClick={() => void load(listing.entries.length, true)}>
              Load more ({listing.total - listing.entries.length} remaining)
            </Button>
          </div>
        )}
        {searchTruncated && (
          <p className="p-3 text-center text-xs text-slate-400">
            Results truncated — refine your search.
          </p>
        )}
      </div>

      {/* status bar */}
      <div className="flex items-center gap-3 border-t border-slate-200 px-3 py-1.5 text-xs text-slate-400 dark:border-slate-800">
        <span>{entries.length}{listing ? ` of ${listing.total}` : ""} items</span>
        {listing?.folder_size != null && (
          <span>
            Folder size: {formatBytes(listing.folder_size)}
            {listing.folder_size_stale && " (cached)"}
          </span>
        )}
        {readOnly && <span className="text-amber-500">read-only</span>}
        {clipboard && <span>{clipboard.paths.length} in clipboard ({clipboard.cut ? "cut" : "copy"})</span>}
      </div>

      {/* upload queue */}
      {uploads.length > 0 && (
        <div className="absolute bottom-10 right-3 z-30 w-72 card p-3 shadow-pop">
          <div className="mb-2 flex items-center justify-between text-xs font-semibold">
            <span>Uploads</span>
            <button onClick={() => setUploads([])} aria-label="Clear uploads"><X size={13} /></button>
          </div>
          <div className="max-h-48 space-y-2 overflow-y-auto">
            {uploads.map((u) => (
              <div key={u.id}>
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{u.name}</span>
                  <span className={
                    u.status === "done" ? "text-emerald-500"
                    : u.status === "error" ? "text-rose-500" : "text-slate-400"}>
                    {u.status === "uploading"
                      ? `${Math.round((u.sent / Math.max(1, u.size)) * 100)}%`
                      : u.status}
                  </span>
                </div>
                <ProgressBar value={(u.sent / Math.max(1, u.size)) * 100}
                  tone={u.status === "error" ? "red" : u.status === "done" ? "green" : "accent"} />
                {u.error && <div className="mt-0.5 truncate text-[10px] text-rose-500">{u.error}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="rounded-2xl bg-accent-600 px-6 py-4 text-sm font-medium text-white shadow-pop">
            Drop files to upload to this folder
          </div>
        </div>
      )}

      {/* context menu */}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)}
        onClose={() => setMenu(null)} />}

      {/* dialogs */}
      <NameDialog open={mkdirOpen} title="New folder" submitLabel="Create"
        onClose={() => setMkdirOpen(false)} busy={busy}
        onSubmit={async (name) => {
          setBusy(true);
          try {
            await api.post("/api/files/mkdir", { root, path, name });
            toast.push("success", `Created "${name}"`);
            setMkdirOpen(false);
            void load();
          } catch (e) { toast.push("error", (e as ApiError).message); }
          setBusy(false);
        }} />

      <NameDialog open={renameTarget !== null} title={`Rename "${renameTarget?.name}"`}
        submitLabel="Rename" initial={renameTarget?.name}
        onClose={() => setRenameTarget(null)} busy={busy}
        onSubmit={async (name) => {
          if (!renameTarget) return;
          setBusy(true);
          try {
            await api.post("/api/files/rename",
              { root, path: renameTarget.path, new_name: name });
            toast.push("success", "Renamed");
            setRenameTarget(null);
            void load();
          } catch (e) { toast.push("error", (e as ApiError).message); }
          setBusy(false);
        }} />

      <ConfirmDialog open={deleteTargets !== null} danger loading={busy}
        title={`Delete ${deleteTargets?.length ?? 0} item(s)?`}
        confirmText="Delete permanently"
        body={
          <div>
            <p className="mb-2">This permanently removes the following (no trash bin):</p>
            <ul className="max-h-32 list-disc overflow-y-auto pl-5 text-xs">
              {deleteTargets?.slice(0, 10).map((t) => <li key={t.path}>{t.path}</li>)}
              {(deleteTargets?.length ?? 0) > 10 && <li>…and more</li>}
            </ul>
          </div>
        }
        onClose={() => setDeleteTargets(null)}
        onConfirm={() => deleteTargets && void doDelete(deleteTargets)} />

      {moveCopy && (
        <FolderPicker root={root} title={moveCopy.copy ? "Copy to…" : "Move to…"}
          excludePaths={moveCopy.paths}
          onClose={() => setMoveCopy(null)}
          onPick={async (dest) => {
            setBusy(true);
            try {
              await api.post(`/api/files/${moveCopy.copy ? "copy" : "move"}`,
                { root, paths: moveCopy.paths, destination: dest });
              toast.push("success", moveCopy.copy ? "Copied" : "Moved");
              setMoveCopy(null);
              void load();
            } catch (e) { toast.push("error", (e as ApiError).message); }
            setBusy(false);
          }} />
      )}

      {propsEntry && (
        <PropertiesDialog entry={propsEntry} onClose={() => setPropsEntry(null)} />
      )}

      {previewIdx !== null && previewEntries[previewIdx] && (
        <PreviewModal entries={previewEntries as PreviewEntry[]} index={previewIdx}
          onClose={() => setPreviewIdx(null)} onNavigate={setPreviewIdx} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- name dialog
function NameDialog({ open, onClose, onSubmit, title, submitLabel, initial = "", busy }: {
  open: boolean; onClose: () => void; onSubmit: (name: string) => void;
  title: string; submitLabel: string; initial?: string; busy: boolean;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => { if (open) setValue(initial); }, [open, initial]);
  return (
    <Modal open={open} onClose={onClose} title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => value.trim() && onSubmit(value.trim())} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }>
      <Field label="Name">
        <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && value.trim() && onSubmit(value.trim())} />
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- folder picker
export function FolderPicker({ root, title, onClose, onPick, excludePaths = [] }: {
  root: string; title: string; onClose: () => void;
  onPick: (path: string) => void; excludePaths?: string[];
}) {
  const [current, setCurrent] = useState("");
  const [dirs, setDirs] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const toast = useToast();

  useEffect(() => {
    setLoading(true);
    api.get<Listing>(
      `/api/files/list?root=${encodeURIComponent(root)}&path=${encodeURIComponent(current)}&limit=500&sort=name`)
      .then((l) => setDirs(l.entries.filter((e) => e.is_dir)))
      .catch((e) => toast.push("error", (e as ApiError).message))
      .finally(() => setLoading(false));
  }, [current, root]);

  const crumbs = current ? current.split("/") : [];
  return (
    <Modal open onClose={onClose} title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onPick(current)}>
            Select {current ? `"${baseName(current)}"` : "root"}
          </Button>
        </>
      }>
      <div className="mb-2 flex items-center gap-1 text-sm">
        <button className="rounded p-1 hover:bg-slate-200/60 dark:hover:bg-slate-800"
          onClick={() => setCurrent(parentPath(current))} disabled={!current}
          aria-label="Up">
          <ArrowLeft size={15} />
        </button>
        <button className="rounded px-1.5 py-0.5 font-medium hover:bg-slate-200/60 dark:hover:bg-slate-800"
          onClick={() => setCurrent("")}>{root}</button>
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight size={12} className="text-slate-400" />
            <button className="rounded px-1.5 py-0.5 hover:bg-slate-200/60 dark:hover:bg-slate-800"
              onClick={() => setCurrent(crumbs.slice(0, i + 1).join("/"))}>{c}</button>
          </span>
        ))}
      </div>
      <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700">
        {loading ? (
          <div className="space-y-2 p-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>
        ) : dirs.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-400">No subfolders</div>
        ) : (
          dirs.map((d) => {
            const disabled = excludePaths.some((p) => d.path === p || d.path.startsWith(p + "/"));
            return (
              <button key={d.path} disabled={disabled}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm row-hover disabled:opacity-40"
                onDoubleClick={() => setCurrent(d.path)}
                onClick={() => setCurrent(d.path)}>
                <FileTypeIcon kind="folder" size={16} />
                <span className="truncate">{d.name}</span>
              </button>
            );
          })
        )}
      </div>
      <p className="mt-2 text-xs text-slate-400">Click a folder to enter it, then confirm.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- properties
function PropertiesDialog({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const [size, setSize] = useState<number | null>(null);
  const [computing, setComputing] = useState(false);
  const toast = useToast();

  useEffect(() => {
    api.get<{ size: { size_bytes: number } | null }>(
      `/api/storage/folder-size?root=${encodeURIComponent(entry.root)}&path=${encodeURIComponent(entry.path)}`)
      .then((r) => setSize(r.size?.size_bytes ?? null))
      .catch(() => {});
  }, [entry]);

  const compute = async () => {
    setComputing(true);
    try {
      const scan = await api.post<{ id: string }>("/api/storage/folder-size/compute",
        { root: entry.root, path: entry.path });
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const st = await api.get<{ status: string }>(`/api/storage/scan/${scan.id}`);
        if (st.status !== "running") break;
      }
      const r = await api.get<{ size: { size_bytes: number } | null }>(
        `/api/storage/folder-size?root=${encodeURIComponent(entry.root)}&path=${encodeURIComponent(entry.path)}`);
      setSize(r.size?.size_bytes ?? null);
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setComputing(false);
  };

  const rows: [string, React.ReactNode][] = [
    ["Name", entry.name],
    ["Location", `${entry.root}:${entry.path || "/"}`],
    ["Type", entry.kind],
    ["Size", entry.is_dir
      ? (size !== null ? formatBytes(size) : "Not calculated")
      : formatBytes(entry.size)],
    ["Modified", formatDate(entry.modified)],
    ["Owner", `${entry.owner}:${entry.group}`],
    ["Permissions", entry.permissions],
  ];
  return (
    <Modal open onClose={onClose} title="Properties"
      footer={
        entry.is_dir ? (
          <Button size="sm" variant="outline" onClick={() => void compute()} loading={computing}>
            {size === null ? "Calculate size" : "Recalculate"}
          </Button>
        ) : undefined
      }>
      <div className="mb-4 flex items-center gap-3">
        <FileTypeIcon kind={entry.kind} size={36} />
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{entry.name}</div>
          <div className="text-xs capitalize text-slate-400">{entry.kind}</div>
        </div>
      </div>
      <dl className="space-y-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 text-sm">
            <dt className="shrink-0 text-slate-400">{k}</dt>
            <dd className="truncate text-right font-mono text-xs sm:text-sm">{v}</dd>
          </div>
        ))}
      </dl>
      <button className="mt-4 text-xs text-accent-500 hover:underline"
        onClick={() => {
          void navigator.clipboard?.writeText(`${entry.root}:${entry.path}`);
          toast.push("info", "Path copied to clipboard");
        }}>
        Copy path
      </button>
    </Modal>
  );
}
