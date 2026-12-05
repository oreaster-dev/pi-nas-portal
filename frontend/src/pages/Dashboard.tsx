import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity, Cpu, HardDrive, History, MemoryStick, Network, Server, Thermometer,
} from "lucide-react";
import { api } from "../api/client";
import { formatBytes, formatDate, formatRate, formatUptime } from "../lib/format";
import { useAuth } from "../store/auth";
import { Badge, Card, Skeleton, UsageBar } from "../components/ui";

interface Overview {
  hostname: string; model: string; kernel: string; uptime_sec: number;
  load: number[]; cpu_percent: number; cpu_count: number;
  memory: { total: number; used: number; percent: number; available: number };
  network: { rx_bytes: number; tx_bytes: number; rx_rate: number; tx_rate: number };
  temperature_c: number | null; time: number;
  samba: { smbd: string; nmbd: string; version: string; admin_enabled: boolean };
  storage: { roots: { name: string; label: string; total: number; used: number }[] };
  recent_files: { root: string; path: string; name: string; accessed_at: number }[];
  recent_audit?: { ts: number; username: string; action: string; detail: string }[];
}

function tempStatus(c: number | null): string {
  if (c === null) return "SoC thermal zone";
  // Pi throttles at ~85°C; 50–65°C is a normal idle range for Pi 4/5.
  if (c < 70) return "SoC · normal";
  if (c < 80) return "SoC · warm";
  if (c < 85) return "SoC · hot";
  return "SoC · throttling!";
}

function StatCard({ icon, label, value, sub }: {
  icon: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode;
}) {
  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-accent-600/10 p-2 text-accent-500">{icon}</div>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-wide text-slate-400">{label}</div>
          <div className="mt-0.5 truncate text-lg font-semibold">{value}</div>
          {sub && <div className="mt-0.5 text-xs text-slate-400">{sub}</div>}
        </div>
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState<Overview | null>(null);

  useEffect(() => {
    let alive = true;
    const fetchData = () =>
      api.get<Overview>("/api/system/overview")
        .then((d) => alive && setData(d))
        .catch(() => {});
    fetchData();
    const t = setInterval(fetchData, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  if (!data) {
    return (
      <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
      </div>
    );
  }

  const sambaOk = data.samba.smbd === "active";
  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">
            Welcome back{user?.display_name ? `, ${user.display_name}` : ""}
          </h1>
          <p className="text-sm text-slate-400">
            {data.hostname} · {data.model} · Linux {data.kernel}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Badge tone={sambaOk ? "green" : "amber"}>
            <Server size={11} /> Samba {data.samba.version || ""} · {data.samba.smbd}
          </Badge>
          <Badge tone="blue">uptime {formatUptime(data.uptime_sec)}</Badge>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard icon={<Cpu size={18} />} label="CPU"
          value={`${data.cpu_percent}%`}
          sub={`${data.cpu_count} cores · load ${data.load.map((l) => l.toFixed(2)).join(" ")}`} />
        <StatCard icon={<MemoryStick size={18} />} label="Memory"
          value={`${data.memory.percent}%`}
          sub={`${formatBytes(data.memory.used)} of ${formatBytes(data.memory.total)}`} />
        <StatCard icon={<Thermometer size={18} />} label="Temperature"
          value={data.temperature_c !== null ? `${data.temperature_c}°C` : "N/A"}
          sub={tempStatus(data.temperature_c)} />
        <StatCard icon={<Network size={18} />} label="Network"
          value={<span className="text-base">↓ {formatRate(data.network.rx_rate)} · ↑ {formatRate(data.network.tx_rate)}</span>}
          sub={`total ↓ ${formatBytes(data.network.rx_bytes)} · ↑ ${formatBytes(data.network.tx_bytes)}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Storage" actions={<Link to="/storage/analyzer"
          className="text-xs text-accent-500 hover:underline">Analyze</Link>}>
          <div className="space-y-4">
            {data.storage.roots.map((r) => (
              <div key={r.name}>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 font-medium">
                    <HardDrive size={14} className="text-slate-400" /> {r.label}
                  </span>
                  <span className="text-xs text-slate-400">
                    {formatBytes(r.used)} / {formatBytes(r.total)}
                  </span>
                </div>
                <UsageBar used={r.used} total={r.total} />
              </div>
            ))}
          </div>
        </Card>

        <Card title="Recent files" actions={<Link to="/recent"
          className="text-xs text-accent-500 hover:underline">View all</Link>}>
          {data.recent_files.length === 0 ? (
            <p className="text-sm text-slate-400">No recent activity yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.recent_files.map((f) => (
                <li key={`${f.root}:${f.path}`} className="flex items-center gap-2 py-2 text-sm">
                  <History size={13} className="shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-slate-400">
                    {formatDate(f.accessed_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {data.recent_audit && (
        <Card title="Recent administrative activity"
          actions={<Link to="/admin/system" className="text-xs text-accent-500 hover:underline">
            Logs</Link>}>
          {data.recent_audit.length === 0 ? (
            <p className="text-sm text-slate-400">No administrative actions recorded.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {data.recent_audit.map((a, i) => (
                <li key={i} className="flex items-center gap-2 py-2">
                  <Activity size={13} className="shrink-0 text-slate-400" />
                  <span className="shrink-0 font-mono text-xs">{a.action}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-400">{a.detail}</span>
                  <span className="ml-auto shrink-0 text-xs text-slate-400">
                    {a.username} · {formatDate(a.ts)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
