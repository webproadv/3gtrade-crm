import { FormEvent, useState } from 'react';
import { useSession } from '../session';

/** Azienda unica: non si chiede all'accesso (per altri ambienti si imposta VITE_TENANT in fase di build). */
const TENANT = import.meta.env.VITE_TENANT || '3gtrade';

export function Login() {
  const { login } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(TENANT, email, password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="card login" onSubmit={submit}>
        <div className="login-logo">
          <img src="/logo.svg" alt="3G Trade" />
        </div>
        <h1>3Gtrade CRM</h1>
        <p className="muted login-sub">Accedi con la tua email aziendale</p>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus autoComplete="username" />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>
          {busy ? 'Accesso…' : 'Accedi'}
        </button>
      </form>
    </div>
  );
}
