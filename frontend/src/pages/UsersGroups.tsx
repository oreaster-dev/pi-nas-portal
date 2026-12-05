import { useEffect, useState } from "react";
import {
  KeyRound, Pencil, Plus, Power, RefreshCw, ShieldCheck, Trash2, UserPlus, Users as UsersIcon,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useToast } from "../store/toast";
import { AdminDisabledBanner, AdminOnly } from "../components/AdminGate";
import {
  Badge, Button, Card, ConfirmDialog, Field, Input, Modal, Skeleton, Switch, Tabs,
} from "../components/ui";

interface AppUser {
  username: string; display_name: string; is_admin: number; disabled: number;
  auth_source: string; created_at: number;
}
interface SambaUser { username: string; full_name: string; enabled: boolean; }
interface LinuxUser {
  username: string; uid: number; full_name: string; home: string; shell: string;
  primary_group: string; groups: string[]; system: boolean;
}
interface LinuxGroup { name: string; gid: number; members: string[]; }

export default function UsersGroups() {
  const [tab, setTab] = useState("app");
  return (
    <AdminOnly>
      <div className="space-y-4 p-4">
        <div>
          <h1 className="text-xl font-semibold">Users & Groups</h1>
          <p className="text-sm text-slate-400">
            Portal accounts, Samba accounts, and Linux system accounts are distinct and managed separately.
          </p>
        </div>
        <Tabs active={tab} onChange={setTab} tabs={[
          { id: "app", label: "Portal accounts", icon: <ShieldCheck size={15} /> },
          { id: "samba", label: "Samba users", icon: <KeyRound size={15} /> },
          { id: "linux", label: "Linux users", icon: <UsersIcon size={15} /> },
          { id: "groups", label: "Groups", icon: <UsersIcon size={15} /> },
        ]} />
        {tab === "app" && <AppUsers />}
        {tab === "samba" && <SambaUsers />}
        {tab === "linux" && <LinuxUsers />}
        {tab === "groups" && <Groups />}
      </div>
    </AdminOnly>
  );
}

// ---------------------------------------------------------------- portal accounts
function AppUsers() {
  const toast = useToast();
  const { user: me } = useAuth();
  const [users, setUsers] = useState<AppUser[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AppUser | null>(null);
  const [deleting, setDeleting] = useState<AppUser | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ users: AppUser[] }>("/api/admin/users")
      .then((r) => setUsers(r.users))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  return (
    <>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw size={14} /></Button>
        <Button size="sm" onClick={() => setCreating(true)}><UserPlus size={14} /> New account</Button>
      </div>
      {users === null ? <Skeleton className="h-40" /> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800">
                <th className="th">Username</th><th className="th">Display name</th>
                <th className="th">Role</th><th className="th">Auth</th>
                <th className="th">Status</th><th className="th w-32 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.username} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                  <td className="td font-medium">{u.username}</td>
                  <td className="td text-slate-500">{u.display_name || "—"}</td>
                  <td className="td">{u.is_admin ? <Badge tone="blue">admin</Badge> : <Badge>user</Badge>}</td>
                  <td className="td"><Badge>{u.auth_source}</Badge></td>
                  <td className="td">{u.disabled
                    ? <Badge tone="red">disabled</Badge> : <Badge tone="green">active</Badge>}</td>
                  <td className="td">
                    <div className="flex justify-end gap-1">
                      <Button size="xs" variant="ghost" onClick={() => setEditing(u)}>
                        <Pencil size={13} /> Edit
                      </Button>
                      {u.username !== me?.username && (
                        <Button size="xs" variant="ghost" className="text-rose-500"
                          onClick={() => setDeleting(u)}><Trash2 size={13} /></Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {creating && (
        <AppUserDialog title="New portal account" busy={busy}
          onClose={() => setCreating(false)}
          onSubmit={async (v) => {
            setBusy(true);
            try {
              await api.post("/api/admin/users", v);
              toast.push("success", `Account "${v.username}" created`);
              setCreating(false); void load();
            } catch (e) { toast.push("error", (e as ApiError).message); }
            setBusy(false);
          }} />
      )}
      {editing && (
        <AppUserDialog title={`Edit ${editing.username}`} busy={busy} existing={editing}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            setBusy(true);
            try {
              await api.patch(`/api/admin/users/${encodeURIComponent(editing.username)}`, {
                display_name: v.display_name, is_admin: v.is_admin, disabled: v.disabled,
                password: v.password || undefined,
              });
              toast.push("success", "Account updated");
              setEditing(null); void load();
            } catch (e) { toast.push("error", (e as ApiError).message); }
            setBusy(false);
          }} />
      )}
      <ConfirmDialog open={!!deleting} danger loading={busy}
        title={`Delete account "${deleting?.username}"?`}
        body="This only removes the portal account. Linux and Samba accounts are untouched."
        confirmText="Delete account"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          setBusy(true);
          try {
            await api.del(`/api/admin/users/${encodeURIComponent(deleting!.username)}?confirm=true`);
            toast.push("success", "Account deleted");
            setDeleting(null); void load();
          } catch (e) { toast.push("error", (e as ApiError).message); }
          setBusy(false);
        }} />
    </>
  );
}

function AppUserDialog({ title, busy, onClose, onSubmit, existing }: {
  title: string; busy: boolean; onClose: () => void;
  onSubmit: (v: { username: string; password: string; display_name: string;
    is_admin: boolean; disabled: boolean }) => void;
  existing?: AppUser;
}) {
  const [username, setUsername] = useState(existing?.username ?? "");
  const [displayName, setDisplayName] = useState(existing?.display_name ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [isAdmin, setIsAdmin] = useState(!!existing?.is_admin);
  const [disabled, setDisabled] = useState(!!existing?.disabled);
  const mismatch = password !== confirm;

  return (
    <Modal open onClose={onClose} title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy}
            disabled={!username.trim() || (!existing && password.length < 8) || mismatch}
            onClick={() => onSubmit({
              username: username.trim(), password, display_name: displayName,
              is_admin: isAdmin, disabled,
            })}>
            {existing ? "Save" : "Create"}
          </Button>
        </>
      }>
      <div className="space-y-4">
        {!existing && (
          <Field label="Username">
            <Input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
          </Field>
        )}
        <Field label="Display name">
          <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label={existing ? "New password (leave empty to keep)" : "Password"}
          hint="Minimum 8 characters">
          <Input type="password" value={password} autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {(password || !existing) && (
          <Field label="Confirm password">
            <Input type="password" value={confirm} autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)} />
            {mismatch && <p className="mt-1 text-xs text-rose-500">Passwords do not match</p>}
          </Field>
        )}
        <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
          <div>
            <div className="text-sm font-medium">Administrator</div>
            <div className="text-xs text-slate-400">Can manage shares, users and services</div>
          </div>
          <Switch checked={isAdmin} onChange={setIsAdmin} />
        </div>
        {existing && (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
            <div>
              <div className="text-sm font-medium">Disabled</div>
              <div className="text-xs text-slate-400">Blocks sign-in and revokes sessions</div>
            </div>
            <Switch checked={disabled} onChange={setDisabled} />
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- samba users
function SambaUsers() {
  const toast = useToast();
  const { sambaAdminEnabled } = useAuth();
  const [users, setUsers] = useState<SambaUser[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [pwTarget, setPwTarget] = useState<SambaUser | null>(null);
  const [deleting, setDeleting] = useState<SambaUser | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ users: SambaUser[] }>("/api/samba/users")
      .then((r) => setUsers(r.users))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  const action = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.push("success", ok);
      setCreating(false); setPwTarget(null); setDeleting(null);
      void load();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  return (
    <>
      <AdminDisabledBanner />
      <p className="text-xs text-slate-400">
        Samba accounts authenticate SMB clients (passwords stored by Samba, never shown here).
        A Samba account requires a matching Linux account.
      </p>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw size={14} /></Button>
        <Button size="sm" disabled={!sambaAdminEnabled} onClick={() => setCreating(true)}>
          <UserPlus size={14} /> Add Samba user
        </Button>
      </div>
      {users === null ? <Skeleton className="h-40" /> : users.length === 0 ? (
        <Card><div className="p-6 text-center text-sm text-slate-400">
          No Samba users found (pdbedit unavailable or empty database).
        </div></Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800">
                <th className="th">Username</th><th className="th">Full name</th>
                <th className="th">Status</th><th className="th w-64 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.username} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                  <td className="td font-medium">{u.username}</td>
                  <td className="td text-slate-500">{u.full_name || "—"}</td>
                  <td className="td">{u.enabled
                    ? <Badge tone="green">enabled</Badge> : <Badge tone="red">disabled</Badge>}</td>
                  <td className="td">
                    <div className="flex flex-wrap justify-end gap-1">
                      <Button size="xs" variant="ghost" disabled={!sambaAdminEnabled}
                        onClick={() => action(
                          () => api.post(`/api/samba/users/${encodeURIComponent(u.username)}/enabled`,
                            { enabled: !u.enabled }),
                          u.enabled ? "Account disabled" : "Account enabled")}>
                        <Power size={13} /> {u.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button size="xs" variant="ghost" disabled={!sambaAdminEnabled}
                        onClick={() => setPwTarget(u)}>
                        <KeyRound size={13} /> Password
                      </Button>
                      <Button size="xs" variant="ghost" className="text-rose-500"
                        disabled={!sambaAdminEnabled} onClick={() => setDeleting(u)}>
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

      {creating && (
        <PasswordDialog title="Add Samba user" includeUsername busy={busy}
          onClose={() => setCreating(false)}
          onSubmit={(u, p) => action(
            () => api.post("/api/samba/users", { username: u, password: p }),
            `Samba user "${u}" created`)} />
      )}
      {pwTarget && (
        <PasswordDialog title={`New Samba password for ${pwTarget.username}`} busy={busy}
          onClose={() => setPwTarget(null)}
          onSubmit={(_, p) => action(
            () => api.post(`/api/samba/users/${encodeURIComponent(pwTarget.username)}/password`,
              { username: pwTarget.username, new_password: p }),
            "Password updated")} />
      )}
      <ConfirmDialog open={!!deleting} danger loading={busy}
        title={`Delete Samba account "${deleting?.username}"?`}
        body="Removes the SMB password entry only. The Linux account and home directory are kept."
        confirmText="Delete Samba account"
        onClose={() => setDeleting(null)}
        onConfirm={() => action(
          () => api.del(`/api/samba/users/${encodeURIComponent(deleting!.username)}?confirm=true`),
          "Samba account deleted")} />
    </>
  );
}

function PasswordDialog({ title, includeUsername, busy, onClose, onSubmit }: {
  title: string; includeUsername?: boolean; busy: boolean;
  onClose: () => void; onSubmit: (username: string, password: string) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const mismatch = password !== confirm;
  return (
    <Modal open onClose={onClose} title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy}
            disabled={!password || mismatch || (includeUsername && !username.trim())}
            onClick={() => onSubmit(username.trim(), password)}>
            Save
          </Button>
        </>
      }>
      <div className="space-y-4">
        {includeUsername && (
          <Field label="Linux username" hint="The Linux account must already exist">
            <Input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
          </Field>
        )}
        <Field label="Password">
          <Input type="password" autoComplete="new-password" value={password}
            onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm password">
          <Input type="password" autoComplete="new-password" value={confirm}
            onChange={(e) => setConfirm(e.target.value)} />
          {mismatch && <p className="mt-1 text-xs text-rose-500">Passwords do not match</p>}
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- linux users
function LinuxUsers() {
  const toast = useToast();
  const { sambaAdminEnabled } = useAuth();
  const [users, setUsers] = useState<LinuxUser[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<LinuxUser | null>(null);
  const [removeHome, setRemoveHome] = useState(false);
  const [groupsFor, setGroupsFor] = useState<LinuxUser | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ users: LinuxUser[] }>("/api/admin/linux-users")
      .then((r) => setUsers(r.users))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  return (
    <>
      <AdminDisabledBanner />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw size={14} /></Button>
        <Button size="sm" disabled={!sambaAdminEnabled} onClick={() => setCreating(true)}>
          <UserPlus size={14} /> New Linux user
        </Button>
      </div>
      {users === null ? <Skeleton className="h-40" /> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800">
                <th className="th">User</th><th className="th">UID</th>
                <th className="th">Home</th><th className="th">Groups</th>
                <th className="th w-52 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.username} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                  <td className="td">
                    <span className="font-medium">{u.username}</span>
                    {u.system && <Badge>system</Badge>}
                    {u.full_name && <span className="ml-2 text-xs text-slate-400">{u.full_name}</span>}
                  </td>
                  <td className="td font-mono text-xs text-slate-500">{u.uid}</td>
                  <td className="td font-mono text-xs text-slate-500">{u.home}</td>
                  <td className="td text-xs text-slate-500">
                    {u.primary_group}{u.groups.length ? ` + ${u.groups.join(", ")}` : ""}
                  </td>
                  <td className="td">
                    <div className="flex justify-end gap-1">
                      <Button size="xs" variant="ghost" disabled={!sambaAdminEnabled}
                        onClick={() => setGroupsFor(u)}>
                        <UsersIcon size={13} /> Groups
                      </Button>
                      {!u.system && (
                        <Button size="xs" variant="ghost" className="text-rose-500"
                          disabled={!sambaAdminEnabled} onClick={() => setDeleting(u)}>
                          <Trash2 size={13} />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {creating && (
        <Modal open onClose={() => setCreating(false)} title="New Linux user"
          footer={
            <>
              <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
              <Button loading={busy} onClick={() => {
                const input = document.getElementById("linux-username") as HTMLInputElement;
                const username = input.value.trim();
                if (!username) return;
                setBusy(true);
                api.post("/api/admin/linux-users", { username })
                  .then(() => {
                    toast.push("success", `Linux user "${username}" created`);
                    setCreating(false); void load();
                  })
                  .catch((e) => toast.push("error", (e as ApiError).message))
                  .finally(() => setBusy(false));
              }}>Create</Button>
            </>
          }>
          <Field label="Username" hint="Lowercase letters, digits, _ and -. Created with a home directory, no password.">
            <Input id="linux-username" autoFocus placeholder="alice" />
          </Field>
        </Modal>
      )}

      <ConfirmDialog open={!!deleting} danger loading={busy}
        title={`Delete Linux user "${deleting?.username}"?`}
        confirmText="Delete user"
        body={
          <div className="space-y-3">
            <p>This removes the system account. Any matching Samba account should be deleted first.</p>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={removeHome}
                onChange={(e) => setRemoveHome(e.target.checked)} />
              Also delete the home directory {deleting?.home}
            </label>
          </div>
        }
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          setBusy(true);
          api.del(`/api/admin/linux-users/${encodeURIComponent(deleting!.username)}` +
            `?confirm=true&remove_home=${removeHome}`)
            .then(() => {
              toast.push("success", "User deleted");
              setDeleting(null); void load();
            })
            .catch((e) => toast.push("error", (e as ApiError).message))
            .finally(() => setBusy(false));
        }} />

      {groupsFor && (
        <GroupMembershipModal user={groupsFor} onClose={() => setGroupsFor(null)}
          onChanged={() => void load()} />
      )}
    </>
  );
}

function GroupMembershipModal({ user, onClose, onChanged }: {
  user: LinuxUser; onClose: () => void; onChanged: () => void;
}) {
  const [groups, setGroups] = useState<LinuxGroup[]>([]);
  const toast = useToast();
  useEffect(() => {
    api.get<{ groups: LinuxGroup[] }>("/api/admin/linux-groups")
      .then((r) => setGroups(r.groups.filter((g) => g.gid >= 1000 || g.name === "sudo")))
      .catch(() => {});
  }, []);

  const toggle = async (g: string, member: boolean) => {
    try {
      await api.post("/api/admin/linux-groups/membership",
        { username: user.username, group: g, member });
      toast.push("success", `${user.username} ${member ? "added to" : "removed from"} ${g}`);
      onChanged();
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  return (
    <Modal open onClose={onClose} title={`Group membership: ${user.username}`}>
      <p className="mb-3 text-xs text-slate-400">
        Primary group: <b>{user.primary_group}</b> (changed via usermod on the server if needed)
      </p>
      <div className="max-h-72 space-y-1 overflow-y-auto">
        {groups.map((g) => {
          const member = g.members.includes(user.username);
          return (
            <div key={g.name}
              className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 dark:border-slate-800">
              <span className="text-sm">{g.name} <span className="text-xs text-slate-400">({g.gid})</span></span>
              <Switch checked={member} onChange={(v) => void toggle(g.name, v)} />
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- groups
function Groups() {
  const toast = useToast();
  const { sambaAdminEnabled } = useAuth();
  const [groups, setGroups] = useState<LinuxGroup[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.get<{ groups: LinuxGroup[] }>("/api/admin/linux-groups")
      .then((r) => setGroups(r.groups))
      .catch((e) => toast.push("error", (e as ApiError).message));
  useEffect(() => { void load(); }, []);

  return (
    <>
      <AdminDisabledBanner />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw size={14} /></Button>
        <Button size="sm" disabled={!sambaAdminEnabled} onClick={() => setCreating(true)}>
          <Plus size={14} /> New group
        </Button>
      </div>
      {groups === null ? <Skeleton className="h-40" /> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[480px]">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800">
                <th className="th">Group</th><th className="th">GID</th><th className="th">Members</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.name} className="row-hover border-b border-slate-50 dark:border-slate-800/50">
                  <td className="td font-medium">{g.name}</td>
                  <td className="td font-mono text-xs text-slate-500">{g.gid}</td>
                  <td className="td text-xs text-slate-500">{g.members.join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New group"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
            <Button loading={busy} disabled={!name.trim()} onClick={() => {
              setBusy(true);
              api.post("/api/admin/linux-groups", { name: name.trim() })
                .then(() => {
                  toast.push("success", `Group "${name.trim()}" created`);
                  setCreating(false); setName(""); void load();
                })
                .catch((e) => toast.push("error", (e as ApiError).message))
                .finally(() => setBusy(false));
            }}>Create</Button>
          </>
        }>
        <Field label="Group name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)}
            placeholder="family" />
        </Field>
      </Modal>
    </>
  );
}
