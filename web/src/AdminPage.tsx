import { useEffect, useState } from "react";
import { api, post, put, del, type AuthUser } from "./api";
import { Busy, SkeletonList } from "./Skeleton";

interface ManagedUser {
  id: number; email: string; name: string | null; avatarUrl: string | null;
  provider: string; role: string; status: string; created_at: string; approved_at: string | null;
}
interface Flags { include_quotations: boolean; hide_pricing: boolean }

export default function AdminPage({ user }: { user: AuthUser }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [flags, setFlags] = useState<Flags>({ include_quotations: false, hide_pricing: false });
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState("viewer");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const isBoss = user.role === "super_admin";

  async function load() {
    try {
      if (isBoss) {
        setUsers(await api<ManagedUser[]>("/auth/admin/users"));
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
  async function changeRole(id: number, role: string) {
    try { await post(`/auth/admin/users/${id}/role`, { role }); load(); }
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
                    <select value={u.role} onChange={(e) => changeRole(u.id, e.target.value)}>
                      <option value="viewer">Viewer</option>
                      <option value="admin">Admin</option>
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
