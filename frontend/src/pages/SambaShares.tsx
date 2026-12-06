import { useEffect, useState } from "react";
import {
  Eye, FolderOpen, Pencil, Plus, RefreshCw, Share2, Trash2, Users,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { AdminDisabledBanner, AdminOnly } from "../components/AdminGate";
import { FolderPicker } from "../components/FileBrowser";
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, Select,
  Skeleton, Switch, Textarea,
} from "../components/ui";

export interface Share {
  name: string; path: string; comment: string; read_only: boolean;
  browseable: boolean; guest_ok: boolean; valid_users: string[]; write_list: string[];
  max_connections: number; create_mask: string; directory_mask: string;
  extra: Record<string, string>;
}

const EMPTY: Share = {
  name: "", path: "", comment: "", read_only: true, browseable: true,
  guest_ok: false, valid_users: [], write_list: [], max_connections: 0,
  create_mask: "0664", directory_mask: "0775", extra: {},
};

export default function SambaShares() {
  const { sambaAdminEnabled } = useAuth();
  const toast = useToast();
  const [shares, setShares] = useState<Share[] | null>(null);
  const [wizard, setWizard] = useState<Share | null>(null);
  const [editing, setEditing] = useState<Share | null>(null);
  const [deleting, setDeleting] = useState<Share | null>(null);
  const [viewing, setViewing] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ shares: Share[] }>("/api/samba/shares")
      .then((r) => setShares(r.shares))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  const save = async (share: Share, isNew: boolean) => {
    setBusy(true);
    try {
      if (isNew) await api.post("/api/samba/shares", share);
      else await api.put(`/api/samba/shares/${encodeURIComponent(share.name)}`, share);
      toast.push("success", `Share "${share.name}" ${isNew ? "created" : "updated"}`);
      setWizard(null); setEditing(null);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.del(`/api/samba/shares/${encodeURIComponent(deleting.name)}?confirm=true`);
      toast.push("success", `Share "${deleting.name}" deleted (files on disk are untouched)`);
      setDeleting(null);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  return (
    <AdminOnly>
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-xl font-semibold">Samba Shares</h1>
            <p className="text-sm text-slate-400">
              Manage shares in smb.conf. Changes are validated with testparm, backed up, and rolled back on failure.
            </p>
          </div>
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" onClick={() => void load()}>
              <RefreshCw size={14} /> Refresh
            </Button>
            <Button size="sm" disabled={!sambaAdminEnabled} onClick={() => setWizard({ ...EMPTY })}>
              <Plus size={14} /> New share
            </Button>
          </div>
        </div>

        <AdminDisabledBanner />

        {shares === null ? (
          <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
        ) : shares.length === 0 ? (
          <Card><EmptyState icon={<Share2 size={40} strokeWidth={1.2} />}
            title="No shares defined"
            hint="Create your first share, or inspect smb.conf under Samba Configuration." /></Card>
        ) : (
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[720px]">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800">
                  <th className="th">Share</th><th className="th">Path</th>
                  <th className="th">Access</th><th className="th">Users</th>
                  <th className="th w-40 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shares.map((s) => (
                  <tr key={s.name} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                    <td className="td">
                      <div className="font-medium">{s.name}</div>
                      {s.comment && <div className="text-xs text-slate-400">{s.comment}</div>}
                    </td>
                    <td className="td font-mono text-xs text-slate-500">{s.path || "—"}</td>
                    <td className="td">
                      <div className="flex flex-wrap gap-1">
                        {s.read_only ? <Badge>read-only</Badge> : <Badge tone="green">writable</Badge>}
                        {s.guest_ok && <Badge tone="amber">guest</Badge>}
                        {!s.browseable && <Badge>hidden</Badge>}
                      </div>
                    </td>
                    <td className="td text-xs text-slate-500">
                      {s.valid_users.length ? (
                        <span className="flex items-center gap-1"><Users size={12} /> {s.valid_users.join(", ")}</span>
                      ) : <span className="text-slate-400">all users</span>}
                    </td>
                    <td className="td">
                      <div className="flex justify-end gap-1">
                        <Button size="xs" variant="ghost" onClick={() => setViewing(s)}>
                          <Eye size={13} /> View
                        </Button>
                        <Button size="xs" variant="ghost" disabled={!sambaAdminEnabled}
                          onClick={() => setEditing({ ...s })}>
                          <Pencil size={13} /> Edit
                        </Button>
                        <Button size="xs" variant="ghost" className="text-rose-500"
                          disabled={!sambaAdminEnabled} onClick={() => setDeleting(s)}>
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {(wizard || editing) && (
          <ShareEditor share={(wizard ?? editing)!} isNew={!!wizard} busy={busy}
            onClose={() => { setWizard(null); setEditing(null); }} onSave={save} />
        )}

        <ConfirmDialog open={!!deleting} danger loading={busy}
          title={`Delete share "${deleting?.name}"?`}
          confirmText="Delete share"
          body={<>
            <p>This removes the share definition from smb.conf.</p>
            <p className="mt-2 text-xs"><b>Files at {deleting?.path} are NOT deleted.</b>{" "}
              A configuration backup is created automatically.</p>
          </>}
          onClose={() => setDeleting(null)} onConfirm={() => void remove()} />

        {viewing && (
          <Modal open onClose={() => setViewing(null)} title={`Share: ${viewing.name}`} wide>
            <pre className="overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs leading-relaxed text-slate-200">
              {renderShareSection(viewing)}
            </pre>
            <ShareAccess shareName={viewing.name} />
          </Modal>
        )}
      </div>
    </AdminOnly>
  );
}

/** Shows which portal users can browse this share (driven by valid users/groups). */
function ShareAccess({ shareName }: { shareName: string }) {
  const [data, setData] = useState<{ valid_users: string[]; users: { username: string; is_admin: boolean; allowed: boolean; reason: string }[] } | null>(null);
  const toast = useToast();
  useEffect(() => {
    api.get<{ valid_users: string[]; users: { username: string; is_admin: boolean; allowed: boolean; reason: string }[] }>(
      `/api/samba/shares/${encodeURIComponent(shareName)}/access`)
      .then(setData)
      .catch((e) => toast.push("error", (e as ApiError).message));
  }, [shareName]);
  if (!data) return <Skeleton className="mt-3 h-20" />;
  return (
    <div className="mt-4">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
        Who can browse this share in the portal
      </div>
      {data.valid_users.length === 0 && (
        <p className="mb-2 text-xs text-slate-400">
          No "valid users" set — open to every portal user. Add users/groups in Edit → Access to restrict it.
        </p>
      )}
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {data.users.map((u) => (
          <li key={u.username} className="flex items-center gap-2 py-2 text-sm">
            <span className="font-medium">{u.username}</span>
            {u.is_admin && <Badge tone="blue">admin</Badge>}
            <span className="ml-auto">
              {u.allowed
                ? <Badge tone="green">can browse</Badge>
                : <Badge tone="red">no access</Badge>}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-slate-400">
        Access is decided by the share's "valid users" / groups. Admins always see everything.
        Edit the share to change who can access it.
      </p>
    </div>
  );
}

function renderShareSection(s: Share): string {
  const lines = [`[${s.name}]`];
  if (s.path) lines.push(`   path = ${s.path}`);
  if (s.comment) lines.push(`   comment = ${s.comment}`);
  lines.push(`   read only = ${s.read_only ? "yes" : "no"}`);
  lines.push(`   browseable = ${s.browseable ? "yes" : "no"}`);
  if (s.guest_ok) lines.push("   guest ok = yes");
  if (s.valid_users.length) lines.push(`   valid users = ${s.valid_users.join(" ")}`);
  if (s.write_list.length) lines.push(`   write list = ${s.write_list.join(" ")}`);
  if (s.max_connections) lines.push(`   max connections = ${s.max_connections}`);
  lines.push(`   create mask = ${s.create_mask}`, `   directory mask = ${s.directory_mask}`);
  for (const [k, v] of Object.entries(s.extra ?? {})) lines.push(`   ${k} = ${v}`);
  return lines.join("\n");
}

function ShareEditor({ share, isNew, busy, onClose, onSave }: {
  share: Share; isNew: boolean; busy: boolean;
  onClose: () => void; onSave: (s: Share, isNew: boolean) => void;
}) {
  const [s, setS] = useState<Share>(share);
  const [step, setStep] = useState(0);
  const [picking, setPicking] = useState(false);
  const [roots, setRoots] = useState<string[]>([]);
  const [extraText, setExtraText] = useState(
    Object.entries(share.extra ?? {}).map(([k, v]) => `${k} = ${v}`).join("\n"));

  useEffect(() => {
    api.get<{ roots: { name: string }[] }>("/api/files/roots?all=1")
      .then((r) => setRoots(r.roots.map((x) => x.name))).catch(() => {});
  }, []);

  const set = <K extends keyof Share>(k: K, v: Share[K]) => setS((p) => ({ ...p, [k]: v }));
  const valid = s.name.trim().length > 0 && (!isNew || true) && (step !== 0 || s.path);

  const finish = () => {
    const extra: Record<string, string> = {};
    for (const line of extraText.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) extra[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    onSave({ ...s, extra }, isNew);
  };

  const steps = ["Basics", "Access", "Advanced", "Review"];
  return (
    <Modal open onClose={onClose} wide
      title={isNew ? "New share wizard" : `Edit share: ${share.name}`}
      footer={
        <>
          {step > 0 && <Button variant="secondary" onClick={() => setStep(step - 1)}>Back</Button>}
          {step < steps.length - 1
            ? <Button onClick={() => setStep(step + 1)} disabled={step === 0 && (!s.name.trim() || !s.path)}>Next</Button>
            : <Button onClick={finish} loading={busy} disabled={!s.name.trim()}>
                {isNew ? "Create share" : "Apply changes"}
              </Button>}
        </>
      }>
      <div className="mb-4 flex gap-1">
        {steps.map((t, i) => (
          <button key={t} onClick={() => setStep(i)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium ${i === step
              ? "bg-accent-600/10 text-accent-600 dark:text-accent-300"
              : "text-slate-400 hover:text-slate-600"}`}>
            {i + 1}. {t}
          </button>
        ))}
      </div>

      {step === 0 && (
        <div className="space-y-4">
          <Field label="Share name" hint="Letters, digits, spaces, _ . -">
            <Input value={s.name} disabled={!isNew}
              onChange={(e) => set("name", e.target.value)} placeholder="media" />
          </Field>
          <Field label="Folder to share">
            <div className="flex gap-2">
              <Input value={s.path} onChange={(e) => set("path", e.target.value)}
                placeholder="/srv/nas/media" className="font-mono" />
              {roots.length > 0 && (
                <Button variant="outline" onClick={() => setPicking(true)}>
                  <FolderOpen size={14} /> Browse
                </Button>
              )}
            </div>
          </Field>
          <Field label="Description">
            <Input value={s.comment} onChange={(e) => set("comment", e.target.value)}
              placeholder="Family media library" />
          </Field>
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
            <div>
              <div className="text-sm font-medium">Visible in network browsing</div>
              <div className="text-xs text-slate-400">Controls the browseable flag</div>
            </div>
            <Switch checked={s.browseable} onChange={(v) => set("browseable", v)} />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
            <div>
              <div className="text-sm font-medium">Read-only</div>
              <div className="text-xs text-slate-400">Prevent modifications through SMB</div>
            </div>
            <Switch checked={s.read_only} onChange={(v) => set("read_only", v)} />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
            <div>
              <div className="text-sm font-medium">Guest access</div>
              <div className="text-xs text-slate-400">Allow unauthenticated access (not recommended)</div>
            </div>
            <Switch checked={s.guest_ok} onChange={(v) => set("guest_ok", v)} />
          </div>
          <Field label="Valid users / groups"
            hint="Space separated. @name grants a Linux group. Empty = any authenticated user.">
            <Input value={s.valid_users.join(" ")} placeholder="alice bob @family"
              onChange={(e) => set("valid_users", e.target.value.split(/\s+/).filter(Boolean))} />
          </Field>
          <Field label="Write list" hint="Users/groups allowed to write even on a read-only share.">
            <Input value={s.write_list.join(" ")}
              onChange={(e) => set("write_list", e.target.value.split(/\s+/).filter(Boolean))} />
          </Field>
          <Field label="Max connections" hint="0 = unlimited">
            <Input type="number" min={0} value={s.max_connections}
              onChange={(e) => set("max_connections", Number(e.target.value) || 0)} />
          </Field>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Create mask">
              <Input value={s.create_mask} onChange={(e) => set("create_mask", e.target.value)}
                className="font-mono" />
            </Field>
            <Field label="Directory mask">
              <Input value={s.directory_mask} onChange={(e) => set("directory_mask", e.target.value)}
                className="font-mono" />
            </Field>
          </div>
          <Field label="Additional Samba directives"
            hint="One per line: key = value. Unknown directives are preserved verbatim.">
            <Textarea rows={5} value={extraText} onChange={(e) => setExtraText(e.target.value)}
              placeholder={"vfs objects = recycle\nrecycle:repository = .trash"} />
          </Field>
        </div>
      )}

      {step === 3 && (
        <div>
          <p className="mb-2 text-xs text-slate-400">
            Review the resulting configuration section. Unknown directives from the existing
            share are preserved automatically.
          </p>
          <pre className="overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs leading-relaxed text-slate-200">
            {renderShareSection({ ...s, extra: Object.fromEntries(
              extraText.split("\n").map((l) => {
                const i = l.indexOf("=");
                return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : null;
              }).filter(Boolean) as [string, string][])})}
          </pre>
        </div>
      )}

      {picking && roots.length > 0 && (
        <PathPickerModal rootNames={roots} onClose={() => setPicking(false)}
          onPick={(abs) => { set("path", abs); setPicking(false); }} />
      )}
    </Modal>
  );
}

/** Browse a storage root and return the ABSOLUTE filesystem path for smb.conf. */
function PathPickerModal({ rootNames, onClose, onPick }: {
  rootNames: string[]; onClose: () => void; onPick: (absPath: string) => void;
}) {
  const [rootInfo, setRootInfo] = useState<{ name: string; path: string }[]>([]);
  const [selRoot, setSelRoot] = useState(rootNames[0]);
  const [current, setCurrent] = useState("");
  const [dirs, setDirs] = useState<{ name: string; path: string }[]>([]);
  const toast = useToast();

  useEffect(() => {
    api.get<{ roots: { name: string; path: string }[] }>("/api/files/roots?all=1")
      .then((r) => setRootInfo(r.roots)).catch(() => {});
  }, []);

  useEffect(() => {
    api.get<{ entries: { name: string; path: string; is_dir: boolean }[] }>(
      `/api/files/list?root=${encodeURIComponent(selRoot)}&path=${encodeURIComponent(current)}&limit=500`)
      .then((l) => setDirs(l.entries.filter((e) => e.is_dir)))
      .catch((e) => toast.push("error", (e as ApiError).message));
  }, [selRoot, current]);

  const rootAbs = rootInfo.find((r) => r.name === selRoot)?.path ?? "";
  const abs = current ? `${rootAbs}/${current}` : rootAbs;

  return (
    <Modal open onClose={onClose} title="Choose folder"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onPick(abs)}>Use {abs}</Button>
        </>
      }>
      <Field label="Storage root">
        <Select value={selRoot} onChange={(e) => { setSelRoot(e.target.value); setCurrent(""); }}>
          {rootNames.map((r) => <option key={r} value={r}>{r}</option>)}
        </Select>
      </Field>
      <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700">
        {current && (
          <button className="w-full px-3 py-2 text-left text-sm text-slate-400 row-hover"
            onClick={() => setCurrent(current.split("/").slice(0, -1).join("/"))}>
            ..
          </button>
        )}
        {dirs.map((d) => (
          <button key={d.path}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm row-hover"
            onClick={() => setCurrent(d.path)}>
            <FolderOpen size={14} className="text-amber-400" /> {d.name}
          </button>
        ))}
        {dirs.length === 0 && <div className="p-3 text-xs text-slate-400">No subfolders</div>}
      </div>
      <p className="mt-2 break-all font-mono text-xs text-slate-400">{abs}</p>
    </Modal>
  );
}
