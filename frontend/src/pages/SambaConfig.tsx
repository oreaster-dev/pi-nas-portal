import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2, History, Pencil, Play, RotateCcw, Save, XCircle,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { AdminDisabledBanner, AdminOnly } from "../components/AdminGate";
import {
  Badge, Button, Card, ConfirmDialog, Field, Input, Modal, Select, Skeleton, Tabs,
  Textarea,
} from "../components/ui";

interface Config {
  global: Record<string, string>;
  shares: { name: string }[];
  path: string; exists: boolean; admin_enabled: boolean;
}
interface Backup { name: string; size: number; created: number; }

const GLOBAL_FIELDS: { key: string; label: string; hint?: string }[] = [
  { key: "workgroup", label: "Workgroup" },
  { key: "server string", label: "Server description" },
  { key: "netbios name", label: "NetBIOS name" },
  { key: "security", label: "Security mode" },
  { key: "interfaces", label: "Interfaces", hint: "e.g. lo eth0" },
  { key: "bind interfaces only", label: "Bind interfaces only (yes/no)" },
  { key: "log level", label: "Log level" },
  { key: "server min protocol", label: "Minimum SMB protocol", hint: "e.g. SMB2" },
  { key: "server max protocol", label: "Maximum SMB protocol", hint: "e.g. SMB3" },
  { key: "map to guest", label: "Map to guest", hint: "e.g. Bad User / Never" },
];

export default function SambaConfig() {
  return (
    <AdminOnly>
      <SambaConfigInner />
    </AdminOnly>
  );
}

function SambaConfigInner() {
  const { sambaAdminEnabled } = useAuth();
  const toast = useToast();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [tab, setTab] = useState("structured");
  const [globals, setGlobals] = useState<Record<string, string>>({});
  const [raw, setRaw] = useState("");
  const [rawDraft, setRawDraft] = useState("");
  const [validation, setValidation] = useState<{ ok: boolean; output: string; verified: boolean } | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [rollbackTarget, setRollbackTarget] = useState<Backup | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const c = await api.get<Config>("/api/samba/config");
      setCfg(c);
      setGlobals({ ...c.global });
      if (c.exists) {
        const r = await api.get<{ content: string }>("/api/samba/config/raw");
        setRaw(r.content);
        setRawDraft(r.content);
      }
      const b = await api.get<{ backups: Backup[] }>("/api/samba/config/backups");
      setBackups(b.backups);
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };
  useEffect(() => { void load(); }, []);

  const changedGlobals = useMemo(
    () => Object.entries(globals).filter(([k, v]) => (cfg?.global[k] ?? "") !== v),
    [globals, cfg]);

  const buildRawFromStructured = (): string => {
    // Rebuild only the [global] section inside the raw text; keep shares verbatim.
    const lines = ["[global]"];
    for (const [k, v] of Object.entries(globals)) {
      if (String(v).trim()) lines.push(`   ${k} = ${v}`);
    }
    const newGlobal = lines.join("\n") + "\n";
    const m = raw.match(/^\s*\[global\][^\[]*/im);
    if (m) return raw.slice(0, m.index) + newGlobal + "\n" + raw.slice(m.index! + m[0].length);
    return newGlobal + "\n" + raw;
  };

  const validate = async (content: string) => {
    setBusy(true);
    try {
      const v = await api.post<{ ok: boolean; output: string; verified: boolean }>(
        "/api/samba/config/validate", { content });
      setValidation(v);
      toast.push(v.ok ? "success" : "error",
        v.ok ? (v.verified ? "testparm validation passed" : "testparm unavailable — not verified")
          : "Validation failed");
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const apply = async (content: string) => {
    setBusy(true);
    try {
      const r = await api.post<{ message: string; backup: string; reload: string }>(
        "/api/samba/config/apply", { content, confirm: true });
      toast.push("success", `${r.message} — backup: ${r.backup.split("/").pop()}`);
      setApplyOpen(false);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  if (!cfg) {
    return <div className="space-y-3 p-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>;
  }

  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Samba Configuration</h1>
        <p className="text-sm text-slate-400">
          {cfg.path} · {cfg.shares.length} share(s) defined. Every change is validated with
          testparm, timestamped backups are kept, and Samba is reloaded only after a valid apply.
        </p>
      </div>
      <AdminDisabledBanner />
      {!cfg.exists && (
        <Card><p className="text-sm text-slate-400">
          No smb.conf found at the configured path on this server.
        </p></Card>
      )}

      <Tabs active={tab} onChange={setTab} tabs={[
        { id: "structured", label: "Global settings", icon: <Pencil size={15} /> },
        { id: "raw", label: "Raw editor", icon: <History size={15} /> },
        { id: "backups", label: `Backups (${backups.length})`, icon: <RotateCcw size={15} /> },
      ]} />

      {tab === "structured" && (
        <Card title="Global settings"
          actions={
            <Button size="sm" disabled={!sambaAdminEnabled || changedGlobals.length === 0}
              onClick={() => setApplyOpen(true)}>
              <Save size={14} /> Apply {changedGlobals.length > 0 && `(${changedGlobals.length})`}
            </Button>
          }>
          <div className="grid gap-4 sm:grid-cols-2">
            {GLOBAL_FIELDS.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                <Input value={globals[f.key] ?? ""} disabled={!sambaAdminEnabled}
                  onChange={(e) => setGlobals((g) => ({ ...g, [f.key]: e.target.value }))} />
              </Field>
            ))}
          </div>
          {Object.keys(cfg.global).filter(
            (k) => !GLOBAL_FIELDS.some((f) => f.key === k)).length > 0 && (
            <div className="mt-4">
              <label className="label">Other active directives (edit in raw editor)</label>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(cfg.global)
                  .filter(([k]) => !GLOBAL_FIELDS.some((f) => f.key === k))
                  .map(([k, v]) => (
                    <Badge key={k}><span className="font-mono">{k} = {v}</span></Badge>
                  ))}
              </div>
            </div>
          )}
          <ConfirmDialog open={applyOpen} loading={busy}
            title="Apply global settings?"
            confirmText="Validate & apply"
            body={
              <div>
                <p className="mb-2">The new [global] section will be validated with testparm,
                  the current file backed up, and Samba reloaded. Changed values:</p>
                <ul className="max-h-32 list-disc overflow-y-auto pl-5 font-mono text-xs">
                  {changedGlobals.map(([k, v]) => (
                    <li key={k}>{k}: {cfg.global[k] ?? "∅"} → {v || "∅"}</li>
                  ))}
                </ul>
              </div>
            }
            onClose={() => setApplyOpen(false)}
            onConfirm={() => void apply(buildRawFromStructured())} />
        </Card>
      )}

      {tab === "raw" && (
        <Card title="smb.conf"
          actions={
            <div className="flex gap-2">
              <Button size="sm" variant="outline" loading={busy}
                onClick={() => void validate(rawDraft)}>
                <Play size={13} /> Validate
              </Button>
              <Button size="sm" disabled={!sambaAdminEnabled || rawDraft === raw}
                loading={busy} onClick={() => setApplyOpen(true)}>
                <Save size={13} /> Apply
              </Button>
            </div>
          }>
          <Textarea rows={22} value={rawDraft} disabled={!sambaAdminEnabled}
            onChange={(e) => setRawDraft(e.target.value)}
            className="w-full font-mono text-xs leading-relaxed" spellCheck={false} />
          {validation && (
            <div className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs
              ${validation.ok
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400"
                : "bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400"}`}>
              {validation.ok
                ? <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
                : <XCircle size={14} className="mt-0.5 shrink-0" />}
              <pre className="whitespace-pre-wrap font-mono">{validation.output || "OK"}</pre>
            </div>
          )}
          <ConfirmDialog open={applyOpen} loading={busy}
            title="Apply new smb.conf?"
            confirmText="Validate & apply"
            body="The configuration is validated with testparm first. On success the current
              file is backed up, the new file is written atomically, and Samba is reloaded.
              If anything fails, the previous configuration is restored automatically."
            onClose={() => setApplyOpen(false)}
            onConfirm={() => void apply(rawDraft)} />
        </Card>
      )}

      {tab === "backups" && (
        <Card title="Configuration backups">
          {backups.length === 0 ? (
            <p className="text-sm text-slate-400">No backups yet — one is created before every change.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {backups.map((b) => (
                <li key={b.name} className="flex items-center gap-3 py-2.5 text-sm">
                  <History size={15} className="text-slate-400" />
                  <span className="font-mono text-xs">{b.name}</span>
                  <span className="text-xs text-slate-400">{(b.size / 1024).toFixed(1)} KB</span>
                  <Button size="xs" variant="outline" className="ml-auto"
                    disabled={!sambaAdminEnabled} onClick={() => setRollbackTarget(b)}>
                    <RotateCcw size={12} /> Roll back
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <ConfirmDialog open={!!rollbackTarget} loading={busy}
            title={`Roll back to ${rollbackTarget?.name}?`}
            confirmText="Roll back"
            body="The backup is re-validated with testparm, written to smb.conf, and Samba reloaded.
              The current file is lost unless you apply a change first (which creates a new backup)."
            onClose={() => setRollbackTarget(null)}
            onConfirm={() => {
              setBusy(true);
              api.post("/api/samba/config/rollback",
                { name: rollbackTarget!.name, confirm: true })
                .then(() => {
                  toast.push("success", "Configuration rolled back");
                  setRollbackTarget(null); void load();
                })
                .catch((e) => toast.push("error", (e as ApiError).message))
                .finally(() => setBusy(false));
            }} />
        </Card>
      )}
    </div>
  );
}
