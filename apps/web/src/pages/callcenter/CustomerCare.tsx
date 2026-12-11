import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { useSession } from '../../session';
import type { CrmRecord } from '../../types';
import { dayKey, downloadCsv, loadAll, type Users } from './common';

const s = (v: unknown) => String(v ?? '');
const digits = (v: string) => v.replace(/\D/g, '');
const dmyhms = (d: Date) => `${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${d.toLocaleTimeString('it-IT')}`;

/** Valori dei menu a tendina: li legge dal modulo, così restano uguali a quelli configurati. */
function useOptions(field: string) {
  const { module } = useSession();
  return module('CustomerCareCalls')?.fields.find((x) => x.name === field)?.options.values ?? [];
}

const EMPTY = { from: dayKey(new Date()), to: dayKey(new Date()), operator: '', q: '', party: '', nature: '', ticket: '', s1: '', s2: '', view: 'Web' };
type Filters = typeof EMPTY;

/** Riepilogo delle chiamate Customer Care ricevute: filtri nelle intestazioni come in TNC. */
export function CustomerCareSummary() {
  const [items, setItems] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<Users>([]);
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [f, setF] = useState<Filters>(EMPTY);
  const [error, setError] = useState('');
  const natures = useOptions('nature');
  const tickets = useOptions('ticket');
  const sentiments = useOptions('sentiment_start');

  const load = () =>
    Promise.all([loadAll('CustomerCareCalls'), api<Users>('/users').catch(() => [])])
      .then(([c, u]) => {
        setItems(c);
        setUsers(u);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  useEffect(() => void load(), []);

  const when = (c: CrmRecord) => new Date(s(c.data.call_at ?? c.createdAt));
  const operator = (c: CrmRecord) => users.find((u) => u.id === c.ownerId)?.name ?? c.refs?.users[c.ownerId] ?? '';
  const contact = (c: CrmRecord) => c.refs?.records[s(c.data.contact_id)]?.label ?? c.refs?.records[s(c.data.lead_id)]?.label ?? '';
  const rows = useMemo(
    () =>
      items
        .filter((c) => {
          const day = dayKey(when(c));
          if (f.from && day < f.from) return false;
          if (f.to && day > f.to) return false;
          if (f.operator && c.ownerId !== f.operator) return false;
          if (f.q && !`${contact(c)} ${c.data.phone}`.toLowerCase().includes(f.q.toLowerCase())) return false;
          if (f.party && c.data.party_type !== f.party) return false;
          if (f.nature && c.data.nature !== f.nature) return false;
          if (f.ticket && c.data.ticket !== f.ticket) return false;
          if (f.s1 && c.data.sentiment_start !== f.s1) return false;
          if (f.s2 && c.data.sentiment_end !== f.s2) return false;
          return true;
        })
        .sort((a, b) => when(b).getTime() - when(a).getTime()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, f],
  );

  useEffect(() => {
    if (f.view !== 'Excel') return;
    downloadCsv('chiamate-customer-care.csv', [
      ['Data', 'Operatore', 'Numero', 'Contatto', 'Tipo utenza', 'Natura chiamata', 'Ticket', 'Sentiment iniziale', 'Sentiment finale'],
      ...rows.map((c) => [dmyhms(when(c)), operator(c), s(c.data.phone), contact(c), s(c.data.party_type), s(c.data.nature), s(c.data.ticket), s(c.data.sentiment_start), s(c.data.sentiment_end)]),
    ]);
    setDraft((p) => ({ ...p, view: 'Web' }));
    setF((p) => ({ ...p, view: 'Web' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f]);

  const setD = (k: keyof Filters) => (e: { target: { value: string } }) => setDraft((p) => ({ ...p, [k]: e.target.value }));
  const search = () => setF(draft);
  const remove = async (c: CrmRecord) => {
    if (!window.confirm(`Eliminare la chiamata del ${dmyhms(when(c))}?`)) return;
    try {
      await api(`/records/CustomerCareCalls/${c.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Errore imprevisto');
    }
  };
  const pick = (k: keyof Filters, values: string[]) => (
    <select aria-label={k} value={draft[k] as string} onChange={setD(k)}>
      <option value="">Seleziona..</option>
      {values.map((v) => <option key={v}>{v}</option>)}
    </select>
  );

  return (
    <div className="cc">
      {error && <div className="error">{error}</div>}
      <section className="cc-box" aria-label="Riepilogo delle chiamate Customer Care">
        <div className="cc-box-head">
          <h2>
            Riepilogo delle chiamate Customer Care{' '}
            <Link to="/callcenter/customer-care/nuova" title="Nuova chiamata customer care" aria-label="Nuova chiamata customer care">⊕</Link>
          </h2>
          <span>Risultati totali: {rows.length}</span>
        </div>
        <div className="cc-scroll">
          <table className="table cc-table">
            <thead>
              <tr>
                <th>Data</th><th>Operatore</th><th>Contatto</th><th>Tipo utenza</th><th>Natura chiamata</th><th>Ticket</th><th>Sentiment iniziale</th><th>Sentiment finale</th><th>Azioni</th>
              </tr>
              <tr className="cc-filter-row" onKeyDown={(e) => e.key === 'Enter' && search()}>
                <td>
                  <input aria-label="Da data" type="date" value={draft.from} onChange={setD('from')} />
                  <input aria-label="A data" type="date" value={draft.to} onChange={setD('to')} />
                </td>
                <td>
                  <select aria-label="Operatore" value={draft.operator} onChange={setD('operator')}>
                    <option value="">Tutti</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </td>
                <td><input aria-label="Contatto" placeholder="Contatto.." value={draft.q} onChange={setD('q')} /></td>
                <td>{pick('party', ['Cliente', 'Fornitore'])}</td>
                <td>{pick('nature', natures)}</td>
                <td>{pick('ticket', tickets)}</td>
                <td>{pick('s1', sentiments)}</td>
                <td>{pick('s2', sentiments)}</td>
                <td>
                  <select aria-label="Visualizzazione" value={draft.view} onChange={setD('view')}>
                    <option>Web</option>
                    <option value="Excel">Esporta in excel</option>
                  </select>
                  <button type="button" className="primary" onClick={search}>Cerca</button>{' '}
                  <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
                </td>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={9} className="muted">Nessuna chiamata ricevuta nel periodo</td></tr>
              )}
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>{dmyhms(when(c))}</td>
                  <td>{operator(c)}</td>
                  <td>{contact(c) || s(c.data.phone)}{contact(c) && <><br /><span className="muted small">{s(c.data.phone)}</span></>}</td>
                  <td>{s(c.data.party_type)}</td>
                  <td>{s(c.data.nature)}</td>
                  <td>{s(c.data.ticket)}</td>
                  <td>{s(c.data.sentiment_start)}</td>
                  <td>{s(c.data.sentiment_end)}</td>
                  <td>
                    <button type="button" className="cc-reset" title="Elimina" aria-label="Elimina chiamata" onClick={() => void remove(c)}>🗑</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** Nuova chiamata customer care: stesso modulo di TNC (numero, tipo, natura, ticket, sentiment). */
export function CustomerCareNew() {
  const nav = useNavigate();
  const [f, setF] = useState<Record<string, string>>({ party_type: 'Cliente' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const natures = useOptions('nature');
  const tickets = useOptions('ticket');
  const sentiments = useOptions('sentiment_start');
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);

  async function submit() {
    setError('');
    setErrors({});
    try {
      // il numero viene collegato al contatto o al lead che lo ha, se esiste
      const phone = digits(f.phone ?? '');
      let link: Record<string, string> = {};
      if (phone.length >= 6) {
        for (const mod of ['Contacts', 'Leads'] as const) {
          const found = (await loadAll(mod)).find((r) => [r.data.phone, r.data.mobile].some((x) => digits(s(x)) === phone));
          if (found) {
            link = mod === 'Contacts' ? { contact_id: found.id } : { lead_id: found.id };
            break;
          }
        }
      }
      const data: Record<string, unknown> = {
        phone: f.phone?.trim(),
        party_type: f.party_type,
        nature: f.nature || undefined,
        ticket: f.ticket || undefined,
        sentiment_start: f.sentiment_start || undefined,
        sentiment_end: f.sentiment_end || undefined,
        call_at: new Date().toISOString(),
        ...link,
      };
      for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
      await api('/records/CustomerCareCalls', { method: 'POST', body: { data } });
      nav('/callcenter/riepilogo-customer-care');
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }

  const sel = (k: string, values: string[]) => (
    <div>
      <select value={f[k] ?? ''} onChange={set(k)}>
        <option value="">Seleziona..</option>
        {values.map((v) => <option key={v}>{v}</option>)}
      </select>
      {err(k)}
    </div>
  );
  const row = (label: string, el: JSX.Element) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{el}</td>
    </tr>
  );
  return (
    <div className="cc">
      <h2>Nuova chiamata customer care</h2>
      <table className="cc-form">
        <tbody>
          {row('Numero', <div><input placeholder="Inserisci numero.." value={f.phone ?? ''} onChange={set('phone')} inputMode="tel" />{err('phone')}</div>)}
          {row(
            'Tipo',
            <span>
              <label><input type="radio" name="party" checked={f.party_type === 'Cliente'} onChange={() => setF((p) => ({ ...p, party_type: 'Cliente' }))} /> Cliente</label>
              {' - '}
              <label><input type="radio" name="party" checked={f.party_type === 'Fornitore'} onChange={() => setF((p) => ({ ...p, party_type: 'Fornitore' }))} /> Fornitore</label>
            </span>,
          )}
          {row('Natura chiamata', sel('nature', natures))}
          {row('Ticket', sel('ticket', tickets))}
          {row('Sentiment iniziale cliente', sel('sentiment_start', sentiments))}
          {row('Sentiment finale cliente', sel('sentiment_end', sentiments))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>
              {error && <div className="error">{error}</div>}
              <button className="primary" type="button" onClick={submit}>Inserisci</button>{' '}
              <Link to="/callcenter/riepilogo-customer-care">Annulla</Link>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
