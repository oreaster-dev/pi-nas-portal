import { useEffect, useState } from "react";
import { FolderSearch, Plus, Search, Trash2 } from "lucide-react";
import { api, ApiError } from "../api/client";
import { useToast } from "../store/toast";
import { AdminDisabledBanner, AdminOnly } from "../components/AdminGate";
import {
  Badge, Button, Card, Field, Input, Select, Switch,
} from "../components/ui";

interface PermInfo {
  root: string; path: string; owner: string; group: string; uid: number; gid: number;
  mode: string; filemode: string; is_dir: boolean;
  acl: { scope: string; subject: string; perms: string }[];
  acl_available: boolean;
}
interface RootInfo { name: string; label: string; exists: boolean; }

function toTriple(mode: string): boolean[][] {
  const m = parseInt(mode.slice(-3), 8);
  return [6, 3, 0].map((shift) => {
    const v = (m >> shift) & 7;
    return [!!(v & 4), !!(v & 2), !!(v & 1)];
  });
}
function fromTriple(t: boolean[][]): string {
  let m = 0;
  t.forEach((bits, i) => {
    const v = (bits[0] ? 4 : 0) | (bits[1] ? 2 : 0) | (bits[2] ? 1 : 0);
    m |= v << ((2 - i) * 3);
  });
  return `0${m.toString(8).padStart(3, "0")}`;
}

export default function Permissions() {
  return (
    <AdminOnly>
      <PermissionsInner />
    </AdminOnly>
  );
}

function PermissionsInner() {
  const toast = useToast();
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState("");
  const [path, setPath] = useState("");
  const [info, setInfo] = useState<PermInfo | null>(null);
  const [triple, setTriple] = useState<boolean[][]>(
    () => Array.from({ length: 3 }, () => [false, false, false]));
  const [owner, setOwner] = useState("");
  const [group, setGroup] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [confirmRecursive, setConfirmRecursive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aclEntry, setAclEntry] = useState("u::rwx");

  useEffect(() => {
    api.get<{ roots: RootInfo[] }>("/api/files/roots?all=1").then((r) => {
      setRoots(r.roots);
      const first = r.roots.find((x) => x.exists);
      if (first) setRoot(first.name);
    }).catch(() => {});
  }, []);

  const inspect = async () => {
    try {
      const p = await api.get<PermInfo>(
        `/api/permissions?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`);
      setInfo(p);
      setTriple(toTriple(p.mode));
      setOwner(p.owner);
      setGroup(p.group);
      setRecursive(false);
      setConfirmRecursive(false);
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  const apply = async () => {
    if (!info) return;
    setBusy(true);
    try {
      const modeChanged = fromTriple(triple) !== `0${info.mode.slice(-3)}`;
      const r = await api.post<{ changed: number; errors: string[]; message: string }>(
        "/api/permissions/set", {
          root, path,
          owner: owner !== info.owner ? owner : undefined,
          group: group !== info.group ? group : undefined,
          mode: modeChanged ? fromTriple(triple) : undefined,
          recursive, confirm: confirmRecursive,
        });
      toast.push("success", `${r.message}${r.errors.length ? ` — ${r.errors.length} error(s)` : ""}`);
      if (r.errors.length) toast.push("error", r.errors[0]);
      void inspect();
    } catch (e) { toast.push("error", (e as ApiError).message); }
    setBusy(false);
  };

  const aclAction = async (entry: string, remove: boolean) => {
    try {
      await api.post("/api/permissions/acl", { root, path, entry, remove });
      toast.push("success", remove ? "ACL entry removed" : "ACL entry added");
      void inspect();
    } catch (e) { toast.push("error", (e as ApiError).message); }
  };

  const scopes = ["Owner", "Group", "Others"];
  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Permissions</h1>
        <p className="text-sm text-slate-400">
          Inspect and modify POSIX ownership, modes and ACLs. Ownership changes may require
          the privileged helper (see docs).
        </p>
      </div>
      <AdminDisabledBanner />

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Storage root">
            <Select value={root} onChange={(e) => setRoot(e.target.value)} className="w-44">
              {roots.map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
            </Select>
          </Field>
          <Field label="Path (empty = root)">
            <Input value={path} onChange={(e) => setPath(e.target.value)}
              placeholder="docs/report.pdf" className="w-72 font-mono" />
          </Field>
          <Button onClick={() => void inspect()}><Search size={14} /> Inspect</Button>
        </div>
      </Card>

      {info && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Ownership & mode">
            <div className="mb-4 flex items-center gap-3 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
              <FolderSearch size={18} className="text-slate-400" />
              <div>
                <div className="font-mono text-sm">{info.root}:{info.path || "/"}</div>
                <div className="font-mono text-xs text-slate-400">
                  {info.filemode} ({info.mode}) · uid {info.uid} · gid {info.gid}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Owner">
                <Input value={owner} onChange={(e) => setOwner(e.target.value)} className="font-mono" />
              </Field>
              <Field label="Group">
                <Input value={group} onChange={(e) => setGroup(e.target.value)} className="font-mono" />
              </Field>
            </div>
            <div className="mt-4">
              <label className="label">Permissions ({fromTriple(triple)})</label>
              <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 text-xs text-slate-400 dark:bg-slate-800/60">
                      <th className="px-3 py-1.5 text-left"></th>
                      <th className="px-3 py-1.5">Read</th>
                      <th className="px-3 py-1.5">Write</th>
                      <th className="px-3 py-1.5">Execute</th>
                    </tr>
                  </thead>
                  <tbody>
                    {triple.map((bits, i) => (
                      <tr key={i} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="px-3 py-2 font-medium">{scopes[i]}</td>
                        {bits.map((b, j) => (
                          <td key={j} className="px-3 py-2 text-center">
                            <input type="checkbox" checked={b}
                              onChange={() => setTriple((t) => t.map((row, ri) =>
                                ri === i ? row.map((c, cj) => (cj === j ? !c : c)) : row) as boolean[][])}
                              className="h-4 w-4 accent-accent-600" />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="mt-4 space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
                <div>
                  <div className="text-sm font-medium">Apply recursively</div>
                  <div className="text-xs text-slate-400">
                    Modifies every file and folder beneath {info.path || "/"}
                  </div>
                </div>
                <Switch checked={recursive} onChange={setRecursive} disabled={!info.is_dir} />
              </div>
              {recursive && (
                <label className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  <input type="checkbox" className="mt-0.5" checked={confirmRecursive}
                    onChange={(e) => setConfirmRecursive(e.target.checked)} />
                  I understand this changes permissions on the entire tree below{" "}
                  <b>{info.path || "/"}</b> and cannot be undone automatically.
                </label>
              )}
              <Button onClick={() => void apply()} loading={busy}
                disabled={recursive && !confirmRecursive}>
                Apply changes
              </Button>
            </div>
          </Card>

          <Card title="Access control list (ACL)">
            {!info.acl_available ? (
              <p className="text-sm text-slate-400">
                getfacl/setfacl are not installed on this server.
              </p>
            ) : (
              <>
                {info.acl.length === 0 ? (
                  <p className="text-sm text-slate-400">No extended ACL entries.</p>
                ) : (
                  <ul className="mb-3 divide-y divide-slate-100 dark:divide-slate-800">
                    {info.acl.map((a, i) => (
                      <li key={i} className="flex items-center gap-2 py-2 text-sm">
                        <Badge tone={a.scope === "user" ? "blue" : a.scope === "group" ? "green" : "slate"}>
                          {a.scope}
                        </Badge>
                        <span className="font-mono text-xs">{a.subject || "(base)"}</span>
                        <span className="ml-auto font-mono text-xs">{a.perms}</span>
                        {a.subject && (
                          <button className="text-rose-400 hover:text-rose-600"
                            onClick={() => void aclAction(
                              `${a.scope[0]}:${a.subject}:${a.perms}`, true)}
                            aria-label="Remove ACL entry">
                            <Trash2 size={13} />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex gap-2">
                  <Input value={aclEntry} onChange={(e) => setAclEntry(e.target.value)}
                    className="font-mono" placeholder="u:alice:rwx" />
                  <Button variant="outline" onClick={() => void aclAction(aclEntry, false)}>
                    <Plus size={14} /> Add
                  </Button>
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  Format: u:name:rwx, g:name:rx, d:u:name:rwx (default ACL on folders).
                </p>
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
