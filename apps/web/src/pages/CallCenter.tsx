import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, qs } from '../api';
import { formatDate } from '../components/format';
import { useSession } from '../session';
import type { CrmRecord, ListResult } from '../types';

async function loadAll(module: string, extra: Record<string, unknown> = {}) {
  const items: CrmRecord[] = [];
  for (let page = 1; ; page++) {
    const r = await api<ListResult>(`/records/${module}${qs({ pageSize: 200, page, ...extra })}`);
    items.push(...r.items);
    if (items.length >= r.total || r.items.length === 0) break;
  }
  return items;
}

const when = (v: unknown) => (v ? new Date(String(v)).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '');

function Table({ title, rows }: { title: string; rows: { id: string; cells: (string | JSX.Element)[] }[] }) {
  return (
    <section className="cc-box" aria-label={title}>
      <div className="cc-box-head">
        <h2>{title}</h2>
        <span>Risultati totali: {rows.length}</span>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Nominativo</th>
            <th>Telefono</th>
            <th>Città</th>
            <th>Quando</th>
            <th>Note</th>
            <th>Azioni</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                Nessun risultato.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.id}>
              {r.cells.map((c, i) => (
                <td key={i}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Dashboard operatore: stesse sezioni di TNC (statistiche di oggi, da richiamare, da effettuare, non rispondono). */
export function CallCenter() {
  const { me } = useSession();
  const [contacts, setContacts] = useState<CrmRecord[]>([]);
  const [calls, setCalls] = useState<CrmRecord[]>([]);
  const [planned, setPlanned] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [c, k, a, o] = await Promise.all([
      loadAll('Contacts'),
      loadAll('Calls'),
      loadAll('Activities'),
      loadAll('CallOutcomes'),
    ]);
    setContacts(c);
    setCalls(k);
    setPlanned(a.filter((x) => x.data.activity_type === 'Chiamata' && x.data.status === 'Pianificata'));
    setOutcomes(o);
  }, []);

  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [load]);

  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const effectOf = useMemo(() => new Map(outcomes.map((o) => [o.id, String(o.data.effect)])), [outcomes]);
  const today = new Date().toDateString();
  const todays = calls.filter((c) => c.data.call_start && new Date(String(c.data.call_start)).toDateString() === today);
  const appointments = todays.filter((c) => effectOf.get(String(c.data.outcome_id)) === 'Appuntamento').length;
  const avg = todays.length ? Math.round(todays.reduce((s, c) => s + Number(c.data.duration_sec ?? 0), 0) / todays.length) : 0;
  const hhmmss = new Date(avg * 1000).toISOString().slice(11, 19);

  const phoneOf = (c?: CrmRecord) => String(c?.data.mobile || c?.data.phone || '');
  const callLink = (id: string) => (
    <Link className="cc-call" to={`/callcenter/chiamata/${id}`}>
      Chiama
    </Link>
  );
  const rowFor = (act: CrmRecord) => {
    const c = byId.get(String(act.data.contact_id));
    return {
      id: act.id,
      cells: [c?.label ?? '—', phoneOf(c), String(c?.data.mailing_city ?? ''), when(act.data.start), String(act.data.description ?? ''), c ? callLink(c.id) : ''],
    };
  };
  const recall = planned.filter((a) => !String(a.data.subject).startsWith('Non risponde')).map(rowFor);
  const noAnswer = planned.filter((a) => String(a.data.subject).startsWith('Non risponde')).map(rowFor);
  const called = new Set(calls.map((c) => String(c.data.contact_id)));
  const toCall = contacts
    .filter((c) => phoneOf(c) && c.data.do_not_call !== true && c.data.phone_invalid !== true && !called.has(c.id))
    .map((c) => ({
      id: c.id,
      cells: [c.label, phoneOf(c), String(c.data.mailing_city ?? ''), formatDate(c.createdAt), '', callLink(c.id)],
    }));

  return (
    <div className="cc">
      <h1>Dashboard operatore</h1>
      {error && <div className="error">{error}</div>}
      <div className="cc-stats" aria-label="Statistiche chiamate di oggi">
        <div>
          <span>Chiamate effettuate</span>
          <b>{todays.length}</b>
        </div>
        <div>
          <span>App. presi</span>
          <b>{appointments}</b>
        </div>
        <div>
          <span>Da richiamare</span>
          <b>{recall.length}</b>
        </div>
        <div>
          <span>Tempo medio</span>
          <b>{hhmmss}</b>
        </div>
      </div>
      <p className="muted">
        Operatore: {me?.firstName} {me?.lastName}. I contatti in blacklist o con numero errato non compaiono nelle liste.
      </p>
      <Table title="In evidenza da richiamare" rows={recall} />
      <Table title="Chiamate da effettuare" rows={toCall} />
      <Table title="In evidenza non rispondono" rows={noAnswer} />
    </div>
  );
}

/** Scheda di chiamata: i campi cambiano con l'esito come in TNC. */
export function CallPage() {
  const nav = useNavigate();
  const id = location.pathname.split('/').pop() as string;
  const { module } = useSession();
  const [contact, setContact] = useState<CrmRecord | null>(null);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<CrmRecord[]>([]);
  const [settings, setSettings] = useState<CrmRecord | null>(null);
  const [startedAt] = useState(() => new Date());
  const [f, setF] = useState<Record<string, string>>({ contact_type: 'B2C' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    (async () => {
      const [c, o, k, s] = await Promise.all([
        api<CrmRecord>(`/records/Contacts/${id}`),
        loadAll('CallOutcomes'),
        loadAll('Calls'),
        api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`),
      ]);
      setContact(c);
      setOutcomes(o);
      setHistory(k.filter((x) => x.data.contact_id === id));
      setSettings(s.items[0] ?? null);
      setUsers(await api<{ id: string; name: string }[]>('/users').catch(() => []));
    })().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [id, module]);

  const outcome = outcomes.find((o) => o.id === f.outcome_id);
  const effect = String(outcome?.data.effect ?? '');
  const reasons = module('Calls')?.fields.find((x) => x.name === 'reason')?.options.values ?? [];
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);
  const iso = (v?: string) => (v ? new Date(v).toISOString() : undefined);

  async function submit() {
    setError('');
    setErrors({});
    const data: Record<string, unknown> = {
      subject: `Chiamata a ${contact?.label}`,
      contact_id: id,
      ...(contact?.data.account_id ? { account_id: contact.data.account_id } : {}),
      contact_type: f.contact_type,
      outcome_id: f.outcome_id,
      direction: 'Uscita',
      call_start: startedAt.toISOString(),
      duration_sec: Math.round((Date.now() - startedAt.getTime()) / 1000),
      reason: f.reason || undefined,
      callback_at: iso(f.callback_at),
      agent_id: f.agent_id || undefined,
      appointment_at: iso(f.appointment_at),
      product: f.product || undefined,
      call_agent_first: f.call_agent_first === 'Si' ? true : undefined,
      backoffice_notes: f.backoffice_notes || undefined,
      notes: f.notes || undefined,
    };
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    try {
      await api('/records/Calls', { method: 'POST', body: { data } });
      nav('/callcenter');
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }

  if (!contact) return error ? <div className="error">{error}</div> : <div className="muted">Caricamento…</div>;
  const phone = String(contact.data.mobile || contact.data.phone || '');
  const row = (label: string, el: JSX.Element) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{el}</td>
    </tr>
  );

  return (
    <div className="cc">
      <div className="cc-call-grid">
        <table className="cc-form">
          <thead>
            <tr>
              <th colSpan={2}>Chiamata</th>
            </tr>
          </thead>
          <tbody>
            {row(
              'Tipo contatto',
              <select value={f.contact_type} onChange={set('contact_type')}>
                <option>B2C</option>
                <option>B2B</option>
              </select>,
            )}
            {row('Numero di telefono', <b>{phone} - {contact.label}{contact.data.mailing_city ? ` - ${contact.data.mailing_city}` : ''}</b>)}
            {row('Chiamata iniziata il', <span>{startedAt.toLocaleString('it-IT')}</span>)}
            {row(
              'Esito della chiamata',
              <div>
                <select value={f.outcome_id ?? ''} onChange={set('outcome_id')}>
                  <option value="">Esito..</option>
                  {outcomes.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {err('outcome_id')}
                {err('contact_id')}
              </div>,
            )}
            {outcome?.label === 'Non idoneo' &&
              row(
                'Motivazione',
                <div>
                  <select value={f.reason ?? ''} onChange={set('reason')}>
                    <option value="" />
                    {reasons.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                  {err('reason')}
                </div>,
              )}
            {effect === 'Appuntamento' && (
              <>
                {row('Agente', <div>
                  <select value={f.agent_id ?? ''} onChange={set('agent_id')}>
                    <option value="">Seleziona..</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                  {err('agent_id')}
                </div>)}
                {row('Prodotto di interesse', <input value={f.product ?? ''} onChange={set('product')} />)}
                {row('Chiamare prima agente', <select value={f.call_agent_first ?? 'No'} onChange={set('call_agent_first')}><option>No</option><option>Si</option></select>)}
                {row('Appuntamento fissato il', <div><input type="datetime-local" value={f.appointment_at ?? ''} onChange={set('appointment_at')} />{err('appointment_at')}</div>)}
              </>
            )}
            {effect === 'Richiamare' &&
              row('Da richiamare il', <div><input type="datetime-local" value={f.callback_at ?? ''} onChange={set('callback_at')} />{err('callback_at')}</div>)}
            {(effect === 'Appuntamento' || effect === 'Richiamare') &&
              row('Note backoffice', <input value={f.backoffice_notes ?? ''} onChange={set('backoffice_notes')} />)}
            {row('Note chiamata', <textarea rows={4} value={f.notes ?? ''} onChange={set('notes')} />)}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                {error && <div className="error">{error}</div>}
                <button className="primary" type="button" onClick={submit}>
                  Inserisci dati e termina chiamata
                </button>{' '}
                <Link to="/callcenter">Annulla</Link>
              </td>
            </tr>
          </tfoot>
        </table>
        <aside className="cc-script">
          <h2>Script chiamata</h2>
          <p>{String(settings?.data.script ?? '')}</p>
        </aside>
      </div>
      <h2>Cronistoria Lead</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Entrata/Uscita</th>
            <th>Data chiamata</th>
            <th>Minuti</th>
            <th>Operatore</th>
            <th>Esito</th>
            <th>Data prossima attività</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {history.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                Nessuna cronistoria da mostrare
              </td>
            </tr>
          )}
          {history.map((h) => (
            <tr key={h.id}>
              <td>{String(h.data.direction ?? '')}</td>
              <td>{when(h.data.call_start)}</td>
              <td>{Math.round(Number(h.data.duration_sec ?? 0) / 60)}</td>
              <td>{h.refs?.users[h.ownerId] ?? ''}</td>
              <td>{h.refs?.records[String(h.data.outcome_id)]?.label ?? ''}</td>
              <td>{when(h.data.appointment_at || h.data.callback_at)}</td>
              <td>{String(h.data.notes ?? '')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
