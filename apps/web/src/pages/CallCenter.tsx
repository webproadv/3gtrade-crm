import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, qs } from '../api';
import type { CrmRecord, ListResult } from '../types';

const NEEDS_DATE = ['Richiamare', 'Appuntamento'];

/** Postazione dell'operatore: coda di contatti, scheda e registrazione dell'esito. Ogni chiamata parte da un clic dell'operatore. */
export function CallCenter() {
  const [queue, setQueue] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [current, setCurrent] = useState<CrmRecord | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [outcomeId, setOutcomeId] = useState('');
  const [callbackAt, setCallbackAt] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    const o = await api<ListResult>(`/records/CallOutcomes${qs({ pageSize: 200 })}`);
    const contacts: CrmRecord[] = [];
    for (let page = 1; ; page++) {
      const c = await api<ListResult>(`/records/Contacts${qs({ pageSize: 200, page })}`);
      contacts.push(...c.items);
      if (contacts.length >= c.total || c.items.length === 0) break;
    }
    setQueue(contacts.filter((r) => r.data.phone || r.data.mobile));
    setOutcomes(o.items);
  }, []);

  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [load]);

  const outcome = outcomes.find((o) => o.id === outcomeId);
  const needsDate = outcome ? NEEDS_DATE.includes(String(outcome.data.effect)) : false;

  function pick(r: CrmRecord) {
    setCurrent(r);
    setStartedAt(null);
    setOutcomeId('');
    setCallbackAt('');
    setNotes('');
    setErrors({});
    setError('');
    setDone('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!current) return;
    setError('');
    setErrors({});
    const started = startedAt ?? new Date().toISOString();
    try {
      await api('/records/Calls', {
        method: 'POST',
        body: {
          data: {
            subject: `Chiamata a ${current.label}`,
            contact_id: current.id,
            ...(current.data.account_id ? { account_id: current.data.account_id } : {}),
            ...(outcomeId ? { outcome_id: outcomeId } : {}),
            direction: 'Uscita',
            call_start: started,
            duration_sec: Math.max(0, Math.round((Date.now() - new Date(started).getTime()) / 1000)),
            ...(callbackAt ? { callback_at: new Date(callbackAt).toISOString() } : {}),
            ...(notes ? { notes } : {}),
          },
        },
      });
      setDone(`Esito registrato per ${current.label}`);
      setCurrent(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.errors);
        setError(err.message);
      } else setError('Errore imprevisto');
    }
  }

  const phone = current ? String(current.data.mobile || current.data.phone || '') : '';

  return (
    <div>
      <h1>Call center</h1>
      <p className="muted">
        Ogni chiamata parte da te. I contatti marcati “Non chiamare” o con numero errato restano in coda con un avviso.
      </p>
      {done && <div className="card">{done}</div>}
      {error && <div className="error">{error}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 2fr', gap: 16 }}>
        <section className="card" aria-label="Coda contatti">
          <h2>In coda ({queue.length})</h2>
          {queue.length === 0 && <p className="muted">Nessun contatto con telefono da chiamare.</p>}
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {queue.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => pick(r)} aria-pressed={current?.id === r.id} style={{ width: '100%', textAlign: 'left' }}>
                  {r.label}
                  <br />
                  <span className="muted small">{String(r.data.mobile || r.data.phone)}</span>
                  {(r.data.do_not_call === true || r.data.phone_invalid === true) && (
                    <span className="small"> ⚠ {r.data.do_not_call === true ? 'Non chiamare' : 'Numero errato'}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="card" aria-label="Scheda chiamata">
          {!current ? (
            <p className="muted">Scegli un contatto dalla coda.</p>
          ) : (
            <form onSubmit={submit}>
              <h2>
                <Link to={`/m/Contacts/${current.id}`}>{current.label}</Link>
              </h2>
              <p>
                <a className="primary" href={`tel:${phone.replace(/\s/g, '')}`} onClick={() => setStartedAt(new Date().toISOString())}>
                  Chiama {phone}
                </a>
              </p>
              <label>
                Esito
                <select value={outcomeId} onChange={(e) => setOutcomeId(e.target.value)}>
                  <option value="">Seleziona…</option>
                  {outcomes.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              {errors.outcome_id && <div className="error">{errors.outcome_id}</div>}
              {needsDate && (
                <label>
                  Quando
                  <input type="datetime-local" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} />
                </label>
              )}
              {errors.callback_at && <div className="error">{errors.callback_at}</div>}
              {errors.contact_id && <div className="error">{errors.contact_id}</div>}
              <label>
                Note
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} />
              </label>
              <button className="primary" type="submit">
                Registra esito
              </button>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
