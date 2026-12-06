import { useEffect, useState } from "react";
import {
  CheckCircle2, ExternalLink, Github, Image, Info, KeyRound, Lock, Moon, Shield,
  Sun, SunMoon, Trash2, XCircle,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { formatBytes } from "../lib/format";
import { useAuth } from "../store/auth";
import { useTheme, Theme } from "../store/theme";
import { useToast } from "../store/toast";
import { AdminOnly } from "../components/AdminGate";
import { Badge, Button, Card, Field, Input, Select, Skeleton, Switch, Textarea } from "../components/ui";

interface SysInfo {
  app: string; version: string; auth_provider: string; samba_admin_enabled: boolean;
  thumbnails_enabled: boolean; environment: string; port: number; max_upload_mb: number;
  session_ttl_minutes: number; scan_default_depth: number;
  features: Record<string, boolean>;
}

function useSysInfo() {
  const [info, setInfo] = useState<SysInfo | null>(null);
  useEffect(() => {
    api.get<SysInfo>("/api/system/info").then(setInfo).catch(() => {});
  }, []);
  return info;
}

// ------------------------------------------------------------------ config editor
interface SettingRow {
  key: string; label: string; kind: string; value: string; in_file: boolean;
}

function ConfigEditor() {
  const toast = useToast();
  const [rows, setRows] = useState<SettingRow[] | null>(null);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ settings: SettingRow[] }>("/api/system/settings")
      .then((r) => { setRows(r.settings); setEdited({}); })
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  const dirty = Object.keys(edited).length > 0;

  const save = async (restart: boolean) => {
    setBusy(true);
    try {
      await api.post("/api/system/settings", { changes: edited, restart });
      toast.push("success", restart
        ? "Saved — restarting the portal to apply…"
        : "Saved. Restart the portal to apply (or use the button).");
      setEdited({});
      if (restart) setTimeout(() => location.reload(), 4000);
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const renderField = (r: SettingRow) => {
    const val = edited[r.key] ?? r.value;
    const set = (v: string) => setEdited((e) => ({ ...e, [r.key]: v }));
    if (r.kind === "bool") {
      return (
        <Switch checked={val === "true"}
          onChange={(v) => set(v ? "true" : "false")} />
      );
    }
    if (r.kind.startsWith("choice:")) {
      const opts = r.kind.split(":")[1].split(",");
      return (
        <Select value={val} onChange={(e) => set(e.target.value)} className="w-44">
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      );
    }
    if (r.kind === "json") {
      return (
        <div className="w-full">
          <Textarea
            value={val}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => set(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder='[{"name":"media","path":"/srv/media"}]'
            className="w-full font-mono text-xs leading-relaxed"
          />
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Extra locations to browse besides your Samba shares. Each needs a{" "}
            <b>name</b> and an absolute <b>path</b> — e.g.{" "}
            <code className="rounded bg-slate-100 px-1 font-mono text-[11px] dark:bg-slate-800">
              [{"{"}"name":"media","path":"/srv/media"{"}"}]
            </code>
            . Leave it <code className="font-mono">[]</code> to use only your Samba
            shares (recommended).
          </p>
        </div>
      );
    }
    return (
      <Input value={val} onChange={(e) => set(e.target.value)} className="w-40"
        inputMode={r.kind === "int" ? "numeric" : undefined} />
    );
  };

  if (!rows) return <Skeleton className="h-40" />;
  return (
    <Card title="Edit configuration"
      actions={dirty ? (
        <div className="flex gap-2">
          <Button size="xs" variant="secondary" onClick={() => setEdited({})}>Reset</Button>
          <Button size="xs" variant="outline" loading={busy} onClick={() => void save(false)}>Save</Button>
          <Button size="xs" loading={busy} onClick={() => void save(true)}>Save & restart</Button>
        </div>
      ) : undefined}>
      <p className="mb-3 text-xs text-slate-400">
        Admin-only. Changes write to the server config file and take effect on restart.
      </p>
      <div className="space-y-3">
        {rows.map((r) => {
          const wide = r.kind === "json";
          return (
            <div key={r.key}
              className={`gap-3 border-b border-slate-50 pb-2.5 last:border-0 dark:border-slate-800/50
                ${wide ? "flex flex-col" : "flex items-center justify-between"}`}>
              <div className="min-w-0">
                <div className="text-sm font-medium">{r.label}</div>
                <div className="break-all font-mono text-[10px] text-slate-400">{r.key}</div>
              </div>
              <div className={wide ? "w-full" : "shrink-0"}>{renderField(r)}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ appearance
export function SettingsAppearance() {
  const { theme, setTheme } = useTheme();
  const options: { id: Theme; label: string; icon: React.ReactNode; hint: string }[] = [
    { id: "light", label: "Light", icon: <Sun size={18} />, hint: "Always use the light theme" },
    { id: "dark", label: "Dark", icon: <Moon size={18} />, hint: "Always use the dark theme" },
    { id: "system", label: "System", icon: <SunMoon size={18} />, hint: "Follow your device setting" },
  ];
  return (
    <div className="max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Appearance</h1>
      <Card title="Theme">
        <div className="grid gap-3 sm:grid-cols-3">
          {options.map((o) => (
            <button key={o.id} onClick={() => setTheme(o.id)}
              className={`flex flex-col items-center gap-2 rounded-xl border-2 p-4 transition
                ${theme === o.id
                  ? "border-accent-500 bg-accent-50 dark:bg-accent-950/30"
                  : "border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600"}`}>
              <span className={theme === o.id ? "text-accent-500" : "text-slate-400"}>{o.icon}</span>
              <span className="text-sm font-medium">{o.label}</span>
              <span className="text-center text-[11px] text-slate-400">{o.hint}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-400">
          The choice is stored in this browser only. File list/grid preference is also remembered per browser.
        </p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ application
export function SettingsApplication() {
  const info = useSysInfo();
  const toast = useToast();
  const { user } = useAuth();
  const [thumbs, setThumbs] = useState<{ count: number; bytes: number; max_bytes: number } | null>(null);

  useEffect(() => {
    if (user?.is_admin) {
      api.get<{ count: number; bytes: number; max_bytes: number }>("/api/system/thumbnails")
        .then(setThumbs).catch(() => {});
    }
  }, [user]);

  if (!info) return <div className="p-4"><Skeleton className="h-40" /></div>;
  const rows: [string, React.ReactNode][] = [
    ["Listen port", String(info.port)],
    ["Authentication", info.auth_provider === "pam" ? "Linux/PAM accounts" : "Portal accounts"],
    ["Session duration", `${info.session_ttl_minutes} minutes (sliding)`],
    ["Upload limit", `${info.max_upload_mb} MB per file`],
    ["Thumbnails", info.thumbnails_enabled ? "enabled (on demand)" : "disabled"],
    ["Default scan depth", String(info.scan_default_depth)],
    ["Samba administration", info.samba_admin_enabled
      ? <Badge tone="amber">enabled</Badge> : <Badge tone="green">read-only (safe default)</Badge>],
  ];
  return (
    <div className="max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Application Settings</h1>
      <Card title="Current server configuration">
        <dl className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between py-2.5 text-sm">
              <dt className="text-slate-400">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
          These values come from the server configuration (PINAS_* variables in config.env).
        </p>
      </Card>
      {user?.is_admin && <ConfigEditor />}
      {user?.is_admin && thumbs && (
        <Card title="Thumbnail cache"
          actions={
            <Button size="xs" variant="outline" className="text-rose-500"
              onClick={() => {
                api.post<{ removed: number }>("/api/system/thumbnails/clear")
                  .then((r) => {
                    toast.push("success", `Cleared ${r.removed} cached thumbnails`);
                    setThumbs({ ...thumbs, count: 0, bytes: 0 });
                  })
                  .catch((e) => toast.push("error", (e as ApiError).message));
              }}>
              <Trash2 size={12} /> Clear cache
            </Button>
          }>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {thumbs.count} files cached · {formatBytes(thumbs.bytes)} of{" "}
            {formatBytes(thumbs.max_bytes)} max. Thumbnails are generated on demand only;
            disable them entirely with PINAS_THUMBNAILS_ENABLED=false.
          </p>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ security
export function SettingsSecurity() {
  const { user, authProvider, logout } = useAuth();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const info = useSysInfo();

  const changePassword = async () => {
    if (next !== confirm) {
      toast.push("error", "New passwords do not match");
      return;
    }
    setBusy(true);
    try {
      await api.post("/api/auth/password",
        { current_password: current, new_password: next });
      toast.push("success", "Password changed — please sign in again");
      setTimeout(() => void logout(), 1200);
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  return (
    <div className="max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Security</h1>
      <Card title="Your account">
        <div className="mb-4 flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-600/15 font-semibold text-accent-600 dark:text-accent-300">
            {(user?.display_name || user?.username || "?").slice(0, 2).toUpperCase()}
          </span>
          <div>
            <div className="text-sm font-medium">{user?.display_name || user?.username}</div>
            <div className="text-xs text-slate-400">
              {user?.is_admin ? "Administrator" : "Standard user"} · {user?.auth_source} authentication
            </div>
          </div>
        </div>
        {user?.auth_source === "app" ? (
          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <Field label="Current password">
              <Input type="password" autoComplete="current-password" value={current}
                onChange={(e) => setCurrent(e.target.value)} />
            </Field>
            <Field label="New password" hint="Minimum 8 characters">
              <Input type="password" autoComplete="new-password" value={next}
                onChange={(e) => setNext(e.target.value)} />
            </Field>
            <Field label="Confirm new password">
              <Input type="password" autoComplete="new-password" value={confirm}
                onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            <Button onClick={() => void changePassword()} loading={busy}
              disabled={!current || next.length < 8 || next !== confirm}>
              <KeyRound size={14} /> Change password
            </Button>
            <p className="text-xs text-slate-400">
              Changing your password signs out all of your sessions.
            </p>
          </div>
        ) : (
          <p className="border-t border-slate-100 pt-4 text-xs text-slate-400 dark:border-slate-800">
            Your account authenticates against the system ({authProvider}). Change its password
            with OS tools (passwd / smbpasswd) or ask an administrator.
          </p>
        )}
      </Card>
      <Card title="Session security">
        <ul className="space-y-2 text-sm text-slate-500 dark:text-slate-400">
          <li className="flex gap-2"><Lock size={14} className="mt-0.5 shrink-0" />
            Sessions use HttpOnly, SameSite cookies with CSRF tokens on every change request.</li>
          <li className="flex gap-2"><Shield size={14} className="mt-0.5 shrink-0" />
            Sign-in is rate-limited and failed attempts are logged.</li>
          <li className="flex gap-2"><KeyRound size={14} className="mt-0.5 shrink-0" />
            Passwords are stored as scrypt hashes; Samba/Linux hashes are never exposed.</li>
        </ul>
        {info && (
          <p className="mt-3 text-xs text-slate-400">
            Serving on port {info.port}. For HTTPS, put the portal behind a reverse proxy
            (nginx/Caddy) — see docs/INSTALL.md. Always prefer VPN access (WireGuard/Tailscale)
            over public exposure.
          </p>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ scanning
export function SettingsScanning() {
  const info = useSysInfo();
  const toast = useToast();
  const { user } = useAuth();
  if (!info) return <div className="p-4"><Skeleton className="h-40" /></div>;
  return (
    <div className="max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Storage Scan Settings</h1>
      <Card title="How scanning works">
        <ul className="space-y-2 text-sm text-slate-500 dark:text-slate-400">
          <li className="flex gap-2"><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
            Scans run only when you start them — nothing indexes your NAS in the background.</li>
          <li className="flex gap-2"><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
            One scan runs at a time; scans are cancellable and report progress.</li>
          <li className="flex gap-2"><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
            Folder sizes are cached in the portal database and marked stale after an hour.</li>
          <li className="flex gap-2"><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-500" />
            Symlinks are never followed outside storage roots, so nothing is double-counted or escaped.</li>
        </ul>
        <dl className="mt-4 divide-y divide-slate-100 text-sm dark:divide-slate-800">
          <div className="flex justify-between py-2">
            <dt className="text-slate-400">Default scan depth</dt>
            <dd className="font-medium">{info.scan_default_depth} levels</dd>
          </div>
          <div className="flex justify-between py-2">
            <dt className="text-slate-400">Thumbnails</dt>
            <dd className="font-medium">{info.thumbnails_enabled ? "on demand" : "disabled"}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-slate-400">
          Change the default depth with PINAS_SCAN_DEFAULT_DEPTH on the server.
          {user?.is_admin && " You can clear cached folder sizes per root from the Storage Analyzer."}
        </p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ about
export function SettingsAbout() {
  const info = useSysInfo();
  if (!info) return <div className="p-4"><Skeleton className="h-40" /></div>;
  const featureList = Object.entries(info.features);
  return (
    <div className="max-w-2xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">About</h1>
      <Card>
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-600 text-white">
            <Image size={22} className="hidden" />
            <Info size={22} />
          </div>
          <div>
            <div className="font-semibold">{info.app}</div>
            <div className="text-xs text-slate-400">version {info.version}</div>
          </div>
        </div>
        <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
          A lightweight private-cloud and Samba management portal for a Raspberry Pi NAS.
          React + TypeScript frontend, FastAPI backend, SQLite for application data.
          Designed for remote access over WireGuard/Tailscale.
        </p>
        <a href="https://github.com/oreaster-dev/pi-nas-portal" target="_blank" rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-sm text-accent-500 hover:underline">
          <Github size={14} /> Project repository <ExternalLink size={12} />
        </a>
      </Card>
      <Card title="Detected server capabilities">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {featureList.map(([k, v]) => (
            <div key={k} className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-2 text-xs dark:bg-slate-800/60">
              {v
                ? <CheckCircle2 size={13} className="text-emerald-500" />
                : <XCircle size={13} className="text-slate-300 dark:text-slate-600" />}
              <span className="font-mono">{k}</span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-400">
          Missing tools simply disable the related feature — the portal degrades gracefully.
        </p>
      </Card>
    </div>
  );
}
