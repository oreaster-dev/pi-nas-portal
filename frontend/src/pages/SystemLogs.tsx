import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDownToLine, Play, Power, RefreshCw, RotateCw, Server,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { AdminDisabledBanner, AdminOnly } from "../components/AdminGate";
import { Badge, Button, Card, ConfirmDialog, Select, Skeleton } from "../components/ui";

interface SambaStatus {
  smbd: string; nmbd: string; version: string;
  conf_exists: boolean; admin_enabled: boolean;
}

export default function SystemLogs() {
  return (
    <AdminOnly>
      <Inner />
    </AdminOnly>
  );
}

function StatusDot({ state }: { state: string }) {
  const color = state === "active" ? "bg-emerald-500"
    : state === "inactive" || state === "failed" ? "bg-rose-500" : "bg-amber-400";
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} />;
}

function Inner() {
  const { sambaAdminEnabled } = useAuth();
  const toast = useToast();
  const [status, setStatus] = useState<SambaStatus | null>(null);
  const [source, setSource] = useState("samba");
  const [logLines, setLogLines] = useState<any[]>([]);
  const [failedAuth, setFailedAuth] = useState<string[]>([]);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  const loadStatus = () =>
    api.get<SambaStatus>("/api/samba/status").then(setStatus).catch(() => {});
  const loadLogs = () =>
    api.get<{ entries: string[]; failed_auth?: string[] }>(
      `/api/system/logs?source=${source}&lines=300`)
      .then((r) => {
        setLogLines(r.entries);
        setFailedAuth(r.failed_auth ?? []);
        setTimeout(() => logRef.current?.scrollTo(0, logRef.current.scrollHeight), 50);
      })
      .catch((e) => toast.push("error", (e as ApiError).message));

  useEffect(() => { void loadStatus(); }, []);
  useEffect(() => { void loadLogs(); }, [source]);

  const doAction = async (action: string) => {
    setBusy(true);
    try {
      const r = await api.post<{ message: string }>("/api/samba/service",
        { action, confirm: true });
      toast.push("success", r.message);
      setConfirmAction(null);
      void loadStatus();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">System & Logs</h1>
        <p className="text-sm text-slate-400">
          Samba service status, controls (opt-in), and log inspection.
        </p>
      </div>
      <AdminDisabledBanner />

      {status === null ? <Skeleton className="h-24" /> : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <div className="flex items-center gap-2 text-sm">
              <StatusDot state={status.smbd} />
              <span className="font-medium">smbd</span>
              <Badge tone={status.smbd === "active" ? "green" : "red"}>{status.smbd}</Badge>
            </div>
            <div className="mt-1 text-xs text-slate-400">SMB file service {status.version}</div>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-sm">
              <StatusDot state={status.nmbd} />
              <span className="font-medium">nmbd</span>
              <Badge tone={status.nmbd === "active" ? "green" : status.nmbd === "unknown" ? "slate" : "red"}>
                {status.nmbd}
              </Badge>
            </div>
            <div className="mt-1 text-xs text-slate-400">NetBIOS name service</div>
          </Card>
          <Card>
            <div className="flex items-center gap-2 text-sm">
              <Server size={15} className="text-slate-400" />
              <span className="font-medium">Configuration</span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              smb.conf {status.conf_exists ? "found" : "not found"} · admin{" "}
              {status.admin_enabled ? "enabled" : "read-only"}
            </div>
          </Card>
          <Card title="Service controls">
            <div className="flex flex-wrap gap-1.5">
              <Button size="xs" variant="outline" disabled={!sambaAdminEnabled}
                onClick={() => void doAction("reload")}>
                <RotateCw size={12} /> Reload
              </Button>
              <Button size="xs" variant="outline" disabled={!sambaAdminEnabled}
                onClick={() => setConfirmAction("restart")}>
                <RefreshCw size={12} /> Restart
              </Button>
              <Button size="xs" variant="outline" disabled={!sambaAdminEnabled}
                onClick={() => void doAction("start")}>
                <Play size={12} /> Start
              </Button>
              <Button size="xs" variant="danger" disabled={!sambaAdminEnabled}
                onClick={() => setConfirmAction("stop")}>
                <Power size={12} /> Stop
              </Button>
            </div>
          </Card>
        </div>
      )}

      {failedAuth.length > 0 && (
        <Card title={<span className="flex items-center gap-2 text-rose-500">
          <AlertTriangle size={15} /> Failed authentication attempts ({failedAuth.length})</span>}>
          <pre className="max-h-40 overflow-y-auto font-mono text-xs text-slate-500">
            {failedAuth.join("\n")}
          </pre>
        </Card>
      )}

      <Card title="Logs"
        actions={
          <div className="flex items-center gap-2">
            <Select value={source} onChange={(e) => setSource(e.target.value)}
              className="w-40 py-1 text-xs">
              <option value="samba">Samba (journald)</option>
              <option value="audit">Portal audit log</option>
            </Select>
            <Button size="xs" variant="ghost" onClick={() => void loadLogs()}>
              <RefreshCw size={12} />
            </Button>
            <Button size="xs" variant="ghost"
              onClick={() => logRef.current?.scrollTo(0, logRef.current.scrollHeight)}>
              <ArrowDownToLine size={12} />
            </Button>
          </div>
        }>
        <pre ref={logRef}
          className="max-h-[420px] overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
          {logLines.length
            ? source === "audit"
              ? logLines.map((e) =>
                  `${new Date(e.ts * 1000).toLocaleString()}  ${String(e.username).padEnd(12)} ${String(e.action).padEnd(24)} ${e.detail}`
                ).join("\n")
              : logLines.join("\n")
            : "No log entries."}
        </pre>
      </Card>

      <ConfirmDialog open={!!confirmAction} danger={confirmAction === "stop"} loading={busy}
        title={`${confirmAction === "stop" ? "Stop" : "Restart"} Samba (smbd)?`}
        confirmText={confirmAction === "stop" ? "Stop Samba" : "Restart Samba"}
        body={
          confirmAction === "stop"
            ? "All SMB clients will be disconnected and file sharing will stop until you start it again. The web portal stays up."
            : "SMB clients may briefly disconnect. Active transfers will fail."
        }
        onClose={() => setConfirmAction(null)}
        onConfirm={() => confirmAction && void doAction(confirmAction)} />
    </div>
  );
}
