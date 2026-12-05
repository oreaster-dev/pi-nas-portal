import { useEffect, useState } from "react";
import { MonitorSmartphone, RefreshCw } from "lucide-react";
import { api, ApiError } from "../api/client";
import { useToast } from "../store/toast";
import { AdminOnly } from "../components/AdminGate";
import { Button, Card, EmptyState, Skeleton } from "../components/ui";

interface Connections {
  available: boolean;
  sessions: { pid: number; username: string; group: string; machine: string }[];
  shares: { service: string; pid: number; machine: string; connected_at: string }[];
  locks: { pid: number; uid: string; deny_mode: string; access: string; name: string }[];
  error?: string;
}

export default function ConnectionsPage() {
  return (
    <AdminOnly>
      <Inner />
    </AdminOnly>
  );
}

function Inner() {
  const [data, setData] = useState<Connections | null>(null);
  const [auto, setAuto] = useState(true);
  const toast = useToast();

  const load = () =>
    api.get<Connections>("/api/samba/connections")
      .then(setData)
      .catch((e) => toast.push("error", (e as ApiError).message));

  useEffect(() => {
    void load();
    if (!auto) return;
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [auto]);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Active Connections</h1>
          <p className="text-sm text-slate-400">Live view from smbstatus.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            auto-refresh
          </label>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw size={14} /> Refresh
          </Button>
        </div>
      </div>

      {data === null ? (
        <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : !data.available ? (
        <Card><EmptyState icon={<MonitorSmartphone size={40} strokeWidth={1.2} />}
          title="smbstatus is not available"
          hint={data.error || "Install Samba tools or run the portal on the Samba host."} /></Card>
      ) : (
        <>
          <Card title={`Connected clients (${data.sessions.length})`}>
            {data.sessions.length === 0 ? (
              <p className="text-sm text-slate-400">No active SMB sessions.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px]">
                  <thead><tr className="border-b border-slate-100 dark:border-slate-800">
                    <th className="th">User</th><th className="th">Group</th>
                    <th className="th">Machine</th><th className="th text-right">PID</th>
                  </tr></thead>
                  <tbody>
                    {data.sessions.map((s) => (
                      <tr key={s.pid} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                        <td className="td font-medium">{s.username}</td>
                        <td className="td text-slate-500">{s.group}</td>
                        <td className="td font-mono text-xs">{s.machine}</td>
                        <td className="td text-right font-mono text-xs text-slate-400">{s.pid}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Shares in use (${data.shares.length})`}>
            {data.shares.length === 0 ? (
              <p className="text-sm text-slate-400">No shares currently in use.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px]">
                  <thead><tr className="border-b border-slate-100 dark:border-slate-800">
                    <th className="th">Share</th><th className="th">Machine</th>
                    <th className="th">Connected at</th>
                  </tr></thead>
                  <tbody>
                    {data.shares.map((s, i) => (
                      <tr key={i} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                        <td className="td font-medium">{s.service}</td>
                        <td className="td font-mono text-xs">{s.machine}</td>
                        <td className="td text-xs text-slate-500">{s.connected_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Open file locks (${data.locks.length})`}>
            {data.locks.length === 0 ? (
              <p className="text-sm text-slate-400">No locked files.</p>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.locks.map((l, i) => (
                  <li key={i} className="flex items-center gap-2 py-2 text-xs">
                    <span className="font-mono text-slate-400">pid {l.pid}</span>
                    <span className="truncate font-mono">{l.name}</span>
                    <span className="ml-auto text-slate-400">{l.access}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
