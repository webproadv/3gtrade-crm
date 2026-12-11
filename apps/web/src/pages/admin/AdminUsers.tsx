import { FormEvent, useEffect, useState } from 'react';
import { api, ApiError } from '../../api';

interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  managerId: string | null;
  active: boolean;
}
interface Role {
  id: string;
  name: string;
  depth: number;
}

export function AdminUsers() {
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState('');
  const [samplePwd, setSamplePwd] = useState('');
  const [sampleMsg, setSampleMsg] = useState('');
  const [cleanup, setCleanup] = useState<null | { keepUsers: string[]; removeUsers: string[]; records: Record<string, number>; totalRecords: number }>(null);
  const [confirmText, setConfirmText] = useState('');
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '', roleId: '', isAdmin: false });

  const load = async () => {
    const [u, r] = await Promise.all([api<User[]>('/admin/users'), api<Role[]>('/admin/roles')]);
    setUsers(u);
    setRoles(r);
  };
  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      const err = e as ApiError;
      setError([err.message, ...Object.entries(err.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join(' — '));
      return false;
    }
  };
  const patch = (id: string, body: object) => run(() => api(`/admin/users/${id}`, { method: 'PATCH', body }));

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api('/admin/users', { method: 'POST', body: form }))) {
      setForm({ firstName: '', lastName: '', email: '', password: '', roleId: '', isAdmin: false });
    }
  };

  return (
    <div>
      <h1>Utenti</h1>
      {error && <div className="error">{error}</div>}
      <section className="card">
        <table className="table">
          <thead>
            <tr>
              <th>Nome</th>
              <th>Email</th>
              <th>Ruolo</th>
              <th>Responsabile</th>
              <th>Amministratore</th>
              <th>Attivo</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'inactive'}>
                <td>
                  <input
                    key={`f${u.id}${u.firstName}`}
                    defaultValue={u.firstName}
                    placeholder="Nome"
                    style={{ width: 110 }}
                    onBlur={(e) => e.target.value !== u.firstName && patch(u.id, { firstName: e.target.value })}
                  />{' '}
                  <input
                    key={`l${u.id}${u.lastName}`}
                    defaultValue={u.lastName}
                    placeholder="Cognome"
                    style={{ width: 120 }}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== u.lastName && patch(u.id, { lastName: e.target.value })}
                  />
                </td>
                <td>{u.email}</td>
                <td>
                  <select value={u.roleId} onChange={(e) => patch(u.id, { roleId: e.target.value })}>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {'— '.repeat(r.depth)}
                        {r.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={u.managerId ?? ''} onChange={(e) => patch(u.id, { managerId: e.target.value || null })}>
                    <option value="">—</option>
                    {users
                      .filter((m) => m.id !== u.id && m.active)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.firstName} {m.lastName}
                        </option>
                      ))}
                  </select>
                </td>
                <td>
                  <input type="checkbox" checked={u.isAdmin} onChange={(e) => patch(u.id, { isAdmin: e.target.checked })} />
                </td>
                <td>
                  <input type="checkbox" checked={u.active} onChange={(e) => patch(u.id, { active: e.target.checked })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <form className="card" onSubmit={create}>
        <h2>Nuovo utente</h2>
        <div className="form-grid">
          <label>
            <span>Nome</span>
            <input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
          </label>
          <label>
            <span>Cognome</span>
            <input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} required />
          </label>
          <label>
            <span>Email</span>
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          </label>
          <label>
            <span>Password iniziale</span>
            <input
              type="password"
              minLength={8}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              required
            />
          </label>
          <label>
            <span>Ruolo</span>
            <select value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })} required>
              <option value="">—</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {'— '.repeat(r.depth)}
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={form.isAdmin} onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })} />{' '}
            Amministratore
          </label>
        </div>
        <button className="primary">Crea utente</button>
      </form>
      <section className="card">
        <h2>Dati di esempio</h2>
        <p className="muted">
          Porta ogni modulo (clienti, lead, agenti con agenda, chiamate, zone…) ad almeno 10 record di esempio, senza duplicare quelli già presenti.
          Crea anche utenti consulente di prova (consulente01@3gtrade.local…), uno per agente, con la password indicata.
        </p>
        {sampleMsg && <div className="notice">{sampleMsg}</div>}
        <div className="form-grid">
          <label>
            Password dei consulenti di prova
            <input type="password" value={samplePwd} minLength={8} onChange={(e) => setSamplePwd(e.target.value)} />
          </label>
        </div>
        <button
          className="primary"
          disabled={samplePwd.length < 8}
          onClick={() =>
            run(async () => {
              const r = await api<{ added: Record<string, number> }>('/admin/sample-data', { method: 'POST', body: { password: samplePwd } });
              const n = Object.values(r.added).reduce((a, b) => a + b, 0);
              setSampleMsg(n ? `Aggiunti ${n} record di esempio in ${Object.keys(r.added).length} moduli.` : 'Ogni modulo ha già almeno 10 record.');
            })
          }
        >
          Carica dati di esempio
        </button>{' '}
        <button
          className="danger"
          onClick={() => {
            if (!window.confirm('Eliminare tutti i dati di esempio? I record inseriti da te non vengono toccati.')) return;
            void run(async () => {
              const r = await api<{ records: number; users: number }>('/admin/sample-data', { method: 'DELETE' });
              setSampleMsg(`Eliminati ${r.records} record di esempio e disattivati ${r.users} consulenti di prova.`);
            });
          }}
        >
          Elimina dati di esempio
        </button>
      </section>
      <section className="card">
        <h2>Pulizia completa</h2>
        <p className="muted">
          Tiene solo gli utenti con email @3gtrade.it ed elimina tutti gli altri utenti e <strong>tutti i record di tutti i moduli</strong>. Ruoli, profili,
          moduli, campi e workflow restano. L’operazione è definitiva.
        </p>
        <button onClick={() => run(async () => setCleanup(await api('/admin/cleanup')))}>Mostra cosa verrà eliminato</button>
        {cleanup && (
          <div style={{ marginTop: 12 }}>
            <p>
              <strong>Utenti che restano ({cleanup.keepUsers.length}):</strong> {cleanup.keepUsers.join(', ') || '—'}
            </p>
            <p>
              <strong>Utenti eliminati ({cleanup.removeUsers.length}):</strong> {cleanup.removeUsers.join(', ') || '—'}
            </p>
            <p>
              <strong>Record eliminati ({cleanup.totalRecords}):</strong>{' '}
              {Object.entries(cleanup.records).map(([m, n]) => `${m} ${n}`).join(' · ') || '—'}
            </p>
            <label>
              Per confermare scrivi ELIMINA{' '}
              <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
            </label>{' '}
            <button
              className="danger"
              disabled={confirmText !== 'ELIMINA'}
              onClick={() =>
                run(async () => {
                  const r = await api<{ records: number; users: number }>('/admin/cleanup', { method: 'POST', body: { confirm: 'ELIMINA' } });
                  setSampleMsg(`Pulizia eseguita: eliminati ${r.records} record e ${r.users} utenti.`);
                  setCleanup(null);
                  setConfirmText('');
                })
              }
            >
              Elimina definitivamente
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
