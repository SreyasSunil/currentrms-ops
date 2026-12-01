import { useEffect, useState } from "react";
import { api, post, put, del, type AuthUser } from "./api";
import { type CustomRole, type ProductGroupSummary } from "./types";
import { Busy, SkeletonList } from "./Skeleton";

interface ManagedUser {
  id: number; email: string; name: string | null; avatarUrl: string | null;
  provider: string; role: string; customRoleId: number | null; status: string; created_at: string; approved_at: string | null;
}
interface Flags { include_quotations: boolean; hide_pricing: boolean }

interface RolePerms {
  valueVisibility: boolean; quotationVisibility: boolean;
  manageRules: boolean; productGroupIds: number[] | null;
}

const ALL_PERMS: RolePerms = { valueVisibility: true, quotationVisibility: true, manageRules: false, productGroupIds: null };

export default function AdminPage({ user }: { user: AuthUser }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<CustomRole[]>([]);
  const [groups, setGroups] = useState<ProductGroupSummary[]>([]);
  const [flags, setFlags] = useState<Flags>({ include_quotations: false, hide_pricing: false });
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState("viewer");
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleDescription, setNewRoleDescription] = useState("");
  const [newRolePerms, setNewRolePerms] = useState<RolePerms>(ALL_PERMS);
  const [newRoleGroups, setNewRoleGroups] = useState<number[]>([]);
  const [editingRoleId, setEditingRoleId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const isBoss = user.role === "super_admin";

  async function load() {
    try {
      if (isBoss) {
        setUsers(await api<ManagedUser[]>("/auth/admin/users"));
        setRoles(await api<CustomRole[]>("/auth/admin/roles"));
        setGroups(await api<ProductGroupSummary[]>("/product-groups"));
        const f = await api<Record<string, string>>("/settings");
        setFlags({
          include_quotations: f.include_quotations === "1" || f.include_quotations === "true",
          hide_pricing: f.hide_pricing === undefined || f.hide_pricing === "1" || f.hide_pricing === "true",
        });
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [isBoss]);

  async function addLocalUser(e: React.FormEvent) {
    e.preventDefault(); setError(null); setMessage(null); setBusy(true);
    try {
      await post("/auth/admin/users", { email: newEmail, password: newPassword, name: newName, role: newRole });
      setMessage(`Account created for ${newEmail}. They can sign in with email and password on any device.`);
      setNewEmail(""); setNewName(""); setNewPassword(""); load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function approve(id: number, role: string) {
    try { await post(`/auth/admin/users/${id}/approve`, { role }); setMessage("User approved."); load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function reject(id: number) {
    try { await post(`/auth/admin/users/${id}/reject`); load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function changeRole(id: number, value: string) {
    try {
      const customRoleId = value.startsWith("custom:") ? Number(value.slice(7)) : null;
      await post(`/auth/admin/users/${id}/role`, { role: customRoleId ? "viewer" : value, customRoleId });
      setMessage("User role updated.");
      load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  async function saveRole(e: React.FormEvent) {
    e.preventDefault(); setError(null); setMessage(null); setBusy(true);
    const body = {
      name: newRoleName,
      description: newRoleDescription,
      permissions: {
        valueVisibility: newRolePerms.valueVisibility,
        quotationVisibility: newRolePerms.quotationVisibility,
        manageRules: newRolePerms.manageRules,
        productGroupIds: newRolePerms.productGroupIds,
      },
    };
    try {
      if (editingRoleId == null) await post<CustomRole>("/auth/admin/roles", body);
      else await put(`/auth/admin/roles/${editingRoleId}`, body);
      setMessage(editingRoleId == null ? "Role created." : "Role updated.");
      setNewRoleName(""); setNewRoleDescription(""); setNewRolePerms(ALL_PERMS); setNewRoleGroups([]);
      setEditingRoleId(null);
      load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function deleteRole(id: number) {
    try { await del(`/auth/admin/roles/${id}`); setMessage("Role deleted."); load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function remove(id: number) {
    try { await del(`/auth/admin/users/${id}`); load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function toggle(key: keyof Flags, value: boolean) {
    try {
      await put("/auth/admin/settings", { [key]: value });
      setFlags((f) => ({ ...f, [key]: value }));
      setMessage("Setting saved. It applies to everyone immediately.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  if (!isBoss) return <div className="card"><div className="card-body"><p className="empty">Only the super admin can manage users.</p></div></div>;

  const pending = users.filter((u) => u.status === "pending");
  const active = users.filter((u) => u.status !== "pending");

  return (
    <div className="stack">
      {error && <p className="error-box">{error}</p>}
      {message && <p className="note">{message}</p>}

      <div className="card">
        <div className="card-head"><h2>Access control</h2><span className="muted">Approve requests and assign roles</span></div>
        <div className="card-body">
          <h3 className="section-title">Add a local sign-in (works on every device)</h3>
          <form className="form-grid" onSubmit={addLocalUser}>
            <label>Email<input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} required placeholder="name@company.com" /></label>
            <label>Name<input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Optional" /></label>
            <label>Password<input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} placeholder="At least 8 characters" /></label>
            <label>Role<select value={newRole} onChange={(e) => setNewRole(e.target.value)}>
              <option value="viewer">Viewer — read only</option><option value="admin">Admin — manage rules</option>
            </select></label>
            <button className="btn primary" type="submit" disabled={busy}>
              <Busy busy={busy} busyLabel="Creating…">Create account</Busy>
            </button>
          </form>
          <h3 className="section-title">Awaiting approval ({pending.length})</h3>
          {loading ? <SkeletonList rows={3} /> : (
            <>
              <div className="user-list">
                {users.filter((u) => u.status === "pending").map((u) => (
                <div className="user-row" key={u.id}>
                  <div className="user-info">
                    <strong>{u.name || u.email}</strong>
                    <span className="muted">{u.email} · signed in with {u.provider}</span>
                  </div>
                  <div className="row-actions">
                    <select defaultValue="viewer" id={`role-${u.id}`}>
                      <option value="viewer">Viewer — read only</option>
                      <option value="admin">Admin — manage rules</option>
                    </select>
                    <button className="btn small primary" onClick={() => approve(u.id, (document.getElementById(`role-${u.id}`) as HTMLSelectElement).value)}>Approve</button>
                    <button className="btn small danger" onClick={() => reject(u.id)}>Decline</button>
                  </div>
                </div>
              ))}
              </div>
              {pending.length === 0 && <p className="muted">Nobody is waiting for approval.</p>}
            </>
          )}

          <h3 className="section-title">Users ({active.length})</h3>
          {loading ? <SkeletonList rows={2} /> : (
            <div className="user-list">
              {active.map((u) => (
              <div className="user-row" key={u.id}>
                <div className="user-info">
                  <strong>{u.name || u.email}</strong>
                  <span className="muted">{u.email} · {u.provider}</span>
                </div>
                <span className={`chip ${u.status}`}>{u.status}</span>
                {u.role === "super_admin" ? <span className="chip">Super Admin</span> : (
                  <div className="row-actions">
                    <select value={u.customRoleId ? `custom:${u.customRoleId}` : u.role} onChange={(e) => changeRole(u.id, e.target.value)}>
                      <option value="viewer">Viewer</option>
                      <option value="admin">Admin</option>
                      {roles.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}
                    </select>
                    <button className="btn small danger" onClick={() => remove(u.id)}>Remove</button>
                  </div>
                )}
              </div>
            ))}
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Custom roles</h2><span className="muted">Admins can create roles and assign them to users</span></div>
        <div className="card-body">
          <form className="form-grid" onSubmit={saveRole}>
            <label>Role name<input value={newRoleName} onChange={(e) => setNewRoleName(e.target.value)} required placeholder="e.g. IT Support Lead" /></label>
            <label>Description<input value={newRoleDescription} onChange={(e) => setNewRoleDescription(e.target.value)} placeholder="Optional" /></label>
            <label className="switch-row">
              <input type="checkbox" checked={newRolePerms.manageRules} onChange={(e) => setNewRolePerms({ ...newRolePerms, manageRules: e.target.checked })} />
              <span><strong>Manage monitoring rules</strong></span>
            </label>
            <label className="switch-row">
              <input type="checkbox" checked={newRolePerms.valueVisibility} onChange={(e) => setNewRolePerms({ ...newRolePerms, valueVisibility: e.target.checked })} />
              <span><strong>See monetary values</strong></span>
            </label>
            <label className="switch-row">
              <input type="checkbox" checked={newRolePerms.quotationVisibility} onChange={(e) => setNewRolePerms({ ...newRolePerms, quotationVisibility: e.target.checked })} />
              <span><strong>See quotations</strong></span>
            </label>
            <div className="switch-row">
              <span><strong>Visible product groups</strong><small>Empty = all groups</small></span>
              <div className="chip-row">
                {groups.map((g) => {
                  const gid = g.productGroupId ?? -1;
                  const checked = newRolePerms.productGroupIds?.includes(gid) || newRoleGroups.includes(gid);
                  return (
                    <label key={gid} className="chip-check">
                      <input type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const current = newRolePerms.productGroupIds ?? [];
                          const next = e.target.checked ? Array.from(new Set([...current, gid])) : current.filter((x) => x !== gid);
                          setNewRolePerms({ ...newRolePerms, productGroupIds: next });
                          setNewRoleGroups(next);
                        }} />
                      {g.name}
                    </label>
                  );
                })}
              </div>
            </div>
            <button className="btn primary" type="submit" disabled={busy}>
              {editingRoleId == null ? "Create role" : "Save role"}
            </button>
          </form>
          <div className="user-list">
            {roles.map((r) => (
              <div className="user-row" key={r.id}>
                <div className="user-info">
                  <strong>{r.name}</strong>
                  <span className="muted">{r.description || "Custom role"}</span>
                </div>
                <span className="chip">custom</span>
                <div className="row-actions">
                  <button className="btn small" onClick={() => {
                    setEditingRoleId(r.id);
                    setNewRoleName(r.name);
                    setNewRoleDescription(r.description ?? "");
                    setNewRolePerms({ ...ALL_PERMS, ...r.permissions });
                    setNewRoleGroups(r.permissions.productGroupIds ?? []);
                  }}>Edit</button>
                  <button className="btn small danger" onClick={() => deleteRole(r.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Global data visibility</h2><span className="muted">Applies to all other users</span></div>
        <div className="card-body">
          <label className="switch-row">
            <input type="checkbox" checked={flags.include_quotations}
              onChange={(e) => toggle("include_quotations", e.target.checked)} />
            <span><strong>Include quotations as well</strong>
              <small>Off: other users see Work Orders (Order state) only. On: they also see Quotations.</small></span>
          </label>
          <label className="switch-row">
            <input type="checkbox" checked={flags.hide_pricing}
              onChange={(e) => toggle("hide_pricing", e.target.checked)} />
            <span><strong>Hide pricing values from other users</strong>
              <small>When on, charges and prices are blanked out for everyone except you.</small></span>
          </label>
          <p className="note">You always keep full visibility and can change either switch at any time.</p>
        </div>
      </div>
    </div>
  );
}
