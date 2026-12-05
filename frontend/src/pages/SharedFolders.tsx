import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, HardDrive, Share2, Users } from "lucide-react";
import { api, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useToast } from "../store/toast";
import { Badge, Button, Card, EmptyState, Skeleton, UsageBar } from "../components/ui";

interface RootInfo {
  name: string; label: string; path: string; read_only: boolean;
  exists: boolean; total: number; used: number; free: number;
}
interface Share {
  name: string; path: string; comment: string; read_only: boolean;
  guest_ok: boolean; valid_users: string[];
}

export default function SharedFolders() {
  const [roots, setRoots] = useState<RootInfo[] | null>(null);
  const [shares, setShares] = useState<Share[] | null>(null);
  const toast = useToast();

  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots")
      .then((r) => setRoots(r.roots))
      .catch((e) => toast.push("error", (e as ApiError).message));
    api.get<{ shares: Share[] }>("/api/samba/shares")
      .then((r) => setShares(r.shares))
      .catch(() => setShares([]));
  }, []);

  return (
    <div className="space-y-6 p-4">
      <div>
        <h1 className="text-xl font-semibold">Shared Folders</h1>
        <p className="text-sm text-slate-400">
          Storage locations on this NAS, including your existing Samba shares.
        </p>
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
          Browseable storage
        </h2>
        {roots === null ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2].map((i) => <Skeleton key={i} className="h-28" />)}
          </div>
        ) : roots.length === 0 ? (
          <Card><EmptyState icon={<HardDrive size={40} strokeWidth={1.2} />}
            title="No storage roots configured"
            hint="Set PINAS_STORAGE_ROOTS on the server, or expose existing Samba shares." /></Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {roots.map((r) => (
              <Card key={r.name} className="flex flex-col">
                <div className="flex items-center gap-2">
                  <HardDrive size={18} className="text-accent-500" />
                  <span className="font-medium">{r.label}</span>
                  {r.read_only && <Badge tone="amber">read-only</Badge>}
                  {!r.exists && <Badge tone="red">unavailable</Badge>}
                </div>
                <div className="mt-1 truncate font-mono text-xs text-slate-400">{r.path}</div>
                <div className="mt-3 flex-1">
                  {r.exists && <UsageBar used={r.used} total={r.total}
                    label={`${formatBytes(r.used)} of ${formatBytes(r.total)}`} />}
                </div>
                <div className="mt-3">
                  {r.exists && (
                    <Link to={`/files?root=${encodeURIComponent(r.name)}`}>
                      <Button size="sm" variant="outline" className="w-full">
                        <FolderOpen size={14} /> Browse
                      </Button>
                    </Link>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
          Samba shares on this server
        </h2>
        {shares === null ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2].map((i) => <Skeleton key={i} className="h-24" />)}
          </div>
        ) : shares.length === 0 ? (
          <Card><EmptyState icon={<Share2 size={40} strokeWidth={1.2} />}
            title="No Samba shares found"
            hint="The server could not read smb.conf, or no shares are defined." /></Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shares.map((s) => (
              <Card key={s.name}>
                <div className="flex items-center gap-2">
                  <Share2 size={18} className="text-emerald-500" />
                  <span className="font-medium">{s.name}</span>
                  {s.read_only ? <Badge>read-only</Badge> : <Badge tone="green">writable</Badge>}
                  {s.guest_ok && <Badge tone="amber">guest</Badge>}
                </div>
                {s.comment && <p className="mt-1 text-xs text-slate-400">{s.comment}</p>}
                <div className="mt-1 truncate font-mono text-xs text-slate-400">{s.path}</div>
                {s.valid_users.length > 0 && (
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-400">
                    <Users size={12} /> {s.valid_users.join(", ")}
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
