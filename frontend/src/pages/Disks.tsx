import { useEffect, useState } from "react";
import { Cpu, HardDrive, RefreshCw } from "lucide-react";
import { api, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useToast } from "../store/toast";
import { Badge, Button, Card, Skeleton, UsageBar } from "../components/ui";

interface Disk {
  device: string; mount: string; fstype: string;
  total: number; used: number; free: number; percent: number;
}
interface BlockDevice {
  name: string; model: string; size: number; type: string;
  mount: string | null; transport: string | null; fstype: string | null;
}

export default function Disks() {
  const [disks, setDisks] = useState<Disk[] | null>(null);
  const [devices, setDevices] = useState<BlockDevice[]>([]);
  const toast = useToast();

  const load = () => {
    api.get<Disk[]>("/api/storage/disks")
      .then(setDisks)
      .catch((e) => toast.push("error", (e as ApiError).message));
    api.get<{ block_devices: BlockDevice[] }>("/api/storage/overview")
      .then((r) => setDevices(r.block_devices ?? []))
      .catch(() => {});
  };
  useEffect(load, []);

  const physical = devices.filter((d) => d.type === "disk");

  return (
    <div className="space-y-6 p-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Disks & Volumes</h1>
          <p className="text-sm text-slate-400">Physical drives and mounted filesystems.</p>
        </div>
        <Button size="sm" variant="outline" onClick={load}><RefreshCw size={14} /> Refresh</Button>
      </div>

      {physical.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
            Physical drives
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {physical.map((d) => (
              <Card key={d.name}>
                <div className="flex items-center gap-2">
                  <HardDrive size={18} className="text-slate-400" />
                  <span className="font-mono text-sm font-medium">/dev/{d.name}</span>
                  {d.transport && <Badge tone="blue">{d.transport.toUpperCase()}</Badge>}
                </div>
                <div className="mt-1 text-xs text-slate-400">{d.model || "Generic drive"}</div>
                <div className="mt-2 text-lg font-semibold">{formatBytes(d.size, 0)}</div>
              </Card>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
          Mounted filesystems
        </h2>
        {disks === null ? (
          <div className="space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>
        ) : (
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800">
                  <th className="th">Mount</th><th className="th">Device</th>
                  <th className="th">Type</th><th className="th w-1/3">Usage</th>
                  <th className="th text-right">Total</th><th className="th text-right">Free</th>
                </tr>
              </thead>
              <tbody>
                {disks.map((d) => (
                  <tr key={d.mount} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                    <td className="td font-mono text-xs font-medium">{d.mount}</td>
                    <td className="td font-mono text-xs text-slate-400">{d.device}</td>
                    <td className="td"><Badge>{d.fstype}</Badge></td>
                    <td className="td">
                      <UsageBar used={d.used} total={d.total}
                        label={`${formatBytes(d.used)} used (${d.percent}%)`} />
                    </td>
                    <td className="td text-right text-slate-500">{formatBytes(d.total)}</td>
                    <td className="td text-right text-slate-500">{formatBytes(d.free)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>
    </div>
  );
}
