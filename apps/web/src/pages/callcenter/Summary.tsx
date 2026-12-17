import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import type { CrmRecord } from '../../types';
import { dayKey, downloadCsv, loadAll, type Users } from './common';

const s = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
const lc = (v: unknown) => s(v).toLowerCase();
const dmyhms = (v: unknown) => {
  if (!v) return '';
  const d = new Date(String(v));
  return `${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${d.toLocaleTimeString('it-IT')}`;
};
const hms = (sec: number) => new Date(Math.max(0, Math.round(sec)) * 1000).toISOString().slice(11, 19);
const nextAt = (v: unknown) => {
  if (!v) return '';
  const d = new Date(String(v));
  return `${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })} ore ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
};

type Line = {
  call: CrmRecord;
  at: Date;
  operator: string;
  minutes: string;
  name: string;
  b2b: boolean;
  arrived: string;
  idMkt: string;
  city: string;
  province: string;
  zip: string;
  region: string;
  product: string;
  campaign: string;
  source: string;
  outcome: string;
  outcomeId: string;
  next: string;
  note: string;
  phone: string;
  path: string;
};

/** Settimana di lavoro: da lunedì a sabato (di domenica vale quella appena finita). */
function workWeek(now = new Date()) {
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const sat = new Date(mon);
  sat.setDate(mon.getDate() + 5);
  return { from: dayKey(mon), to: dayKey(sat) };
}
const week = workWeek();
const EMPTY = { from: week.from, to: week.to, operators: [] as string[], q: '', type: '', idMkt: '', city: '', province: '', region: '', product: '', campaign: '', source: '', outcome: '', last: false, whatsapp: false, view: 'Web' };
type Filters = typeof EMPTY;

/** Riepilogo delle chiamate effettuate: stessa tabella e stessi filtri (nelle intestazioni) di TNC. */
export function CallSummary() {
  const [calls, setCalls] = useState<CrmRecord[]>([]);
  const [leads, setLeads] = useState<CrmRecord[]>([]);
  const [contacts, setContacts] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<Users>([]);
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [f, setF] = useState<Filters>(EMPTY);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([loadAll('Calls'), loadAll('Leads'), loadAll('Contacts'), loadAll('CallOutcomes'), api<Users>('/users').catch(() => [])])
      .then(([c, l, p, o, u]) => {
        setCalls(c);
        setLeads(l);
        setContacts(p);
        setOutcomes(o);
        setUsers(u);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, []);

  const lines = useMemo<Line[]>(() => {
    const leadBy = new Map(leads.map((x) => [x.id, x]));
    const contactBy = new Map(contacts.map((x) => [x.id, x]));
    const outBy = new Map(outcomes.map((x) => [x.id, x]));
    return calls.map((c) => {
      const lead = leadBy.get(s(c.data.lead_id));
      const person = lead ?? contactBy.get(s(c.data.contact_id));
      const d = person?.data ?? {};
      const out = outBy.get(s(c.data.outcome_id));
      const marketing = lead && !['Call center', 'Agente'].includes(s(d.lead_source));
      return {
        call: c,
        at: new Date(s(c.data.call_start ?? c.createdAt)),
        operator: users.find((u) => u.id === c.ownerId)?.name ?? c.refs?.users[c.ownerId] ?? '',
        minutes: hms(Number(c.data.duration_sec ?? 0)),
        name: person?.label ?? c.label,
        b2b: (s(c.data.contact_type) || s(d.customer_type)) === 'B2B',
        arrived: lead ? dmyhms(d.arrived_at ?? lead.createdAt) : '',
        idMkt: marketing ? s(d.lead_number) : '',
        city: s(lead ? d.lead_city : d.mailing_city),
        province: s(lead ? d.lead_province : d.mailing_province),
        zip: s(lead ? d.lead_zip : d.mailing_zip),
        region: s(d.lead_region),
        product: s(d.product_interest ?? c.data.product),
        campaign: s(d.campaign),
        source: s(d.lead_source),
        outcome: out?.label ?? c.refs?.records[s(c.data.outcome_id)]?.label ?? '',
        outcomeId: s(c.data.outcome_id),
        next: nextAt(c.data.appointment_at || c.data.callback_at),
        note: s(c.data.notes),
        phone: s(d.mobile || d.phone),
        path: lead ? `/callcenter/lead/${lead.id}` : person ? `/callcenter/chiamata/${person.id}` : '/callcenter',
      };
    });
  }, [calls, leads, contacts, outcomes, users]);

  const rows = useMemo(() => {
    let list = lines.filter((l) => {
      const day = dayKey(l.at);
      if (f.from && day < f.from) return false;
      if (f.to && day > f.to) return false;
      if (f.operators.length && !f.operators.includes(l.call.ownerId)) return false;
      if (f.type && (l.b2b ? 'B2B' : 'B2C') !== f.type) return false;
      if (f.q && !`${l.name} ${l.phone}`.toLowerCase().includes(f.q.toLowerCase())) return false;
      if (f.idMkt && !lc(l.idMkt).includes(f.idMkt.toLowerCase())) return false;
      if (f.city && !`${l.city} ${l.zip}`.toLowerCase().includes(f.city.toLowerCase())) return false;
      if (f.province && !lc(l.province).includes(f.province.toLowerCase())) return false;
      if (f.region && l.region !== f.region) return false;
      if (f.product && !lc(l.product).includes(f.product.toLowerCase())) return false;
      if (f.campaign && !lc(l.campaign).includes(f.campaign.toLowerCase())) return false;
      if (f.source && !lc(l.source).includes(f.source.toLowerCase())) return false;
      if (f.outcome && l.outcomeId !== f.outcome) return false;
      if (f.whatsapp && !lc(l.source).includes('whatsapp')) return false;
      return true;
    });
    list = list.sort((a, b) => b.at.getTime() - a.at.getTime());
    if (f.last) {
      const seen = new Set<string>();
      list = list.filter((l) => {
        const key = s(l.call.data.lead_id ?? l.call.data.contact_id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    return list;
  }, [lines, f]);

  const regions = Array.from(new Set(lines.map((l) => l.region).filter(Boolean))).sort();
  const operators = Array.from(new Map(calls.map((c) => [c.ownerId, users.find((u) => u.id === c.ownerId)?.name ?? c.refs?.users[c.ownerId] ?? c.ownerId])).entries());
  const setD = (k: keyof Filters) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setDraft((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));
  const exportCsv = (list: Line[]) =>
    downloadCsv('riepilogo-chiamate.csv', [
      ['Data', 'Operatore', 'Minuti', 'Nominativo', 'Data inserimento lead', 'ID MKT', 'Città', 'Provincia', 'Regione', 'Prodotto di interesse', 'Campagna', 'Fonte', 'Esito', 'Data prossima attività', 'Note'],
      ...list.map((l) => [dmyhms(l.at.toISOString()), l.operator, l.minutes, l.name, l.arrived, l.idMkt, l.city, l.province, l.region, l.product, l.campaign, l.source, l.outcome, l.next, l.note]),
    ]);
  const search = () => setF(draft); // con "Esporta in excel" il file parte dopo l'applicazione dei filtri
  useEffect(() => {
    if (f.view === 'Excel') {
      exportCsv(rows);
      setDraft((p) => ({ ...p, view: 'Web' }));
      setF((p) => ({ ...p, view: 'Web' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') search();
  };

  return (
    <div className="cc">
      {error && <div className="error">{error}</div>}
      <section className="cc-box" aria-label="Riepilogo delle chiamate effettuate">
        <div className="cc-box-head">
          <h2>Riepilogo delle chiamate effettuate</h2>
          <span>Risultati totali: {rows.length}</span>
        </div>
        <div className="cc-scroll">
          <table className="table cc-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Operatore<br />(Minuti)</th>
                <th>Nominativo<br />(Data inserimento lead)</th>
                <th>ID MKT</th>
                <th>Città<br />(Provincia)</th>
                <th>Regione</th>
                <th>Prodotto di interesse</th>
                <th>Campagna</th>
                <th>Fonte</th>
                <th>Esito<br />(Data prossima attività)</th>
                <th>Note</th>
                <th>Azioni</th>
              </tr>
              <tr className="cc-filter-row" onKeyDown={onKey}>
                <td>
                  <input aria-label="Da data" type="date" value={draft.from} onChange={setD('from')} />
                  <input aria-label="A data" type="date" value={draft.to} onChange={setD('to')} />
                </td>
                <td>
                  <select aria-label="Operatore" multiple size={Math.min(4, Math.max(2, operators.length))} value={draft.operators} onChange={(e) => setDraft((p) => ({ ...p, operators: Array.from(e.target.selectedOptions).map((o) => o.value) }))}>
                    {operators.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
                  </select>
                  <div className="muted small">Vuoto = tutti</div>
                </td>
                <td>
                  <input aria-label="Nominativo o cellulare" placeholder="Nominativo o cellulare.." value={draft.q} onChange={setD('q')} />
                  <select aria-label="Contatto" value={draft.type} onChange={setD('type')}>
                    <option value="">Contatto: tutti</option>
                    <option>B2C</option>
                    <option>B2B</option>
                  </select>
                </td>
                <td><input aria-label="ID MKT" placeholder="ID MKT.." value={draft.idMkt} onChange={setD('idMkt')} /></td>
                <td>
                  <input aria-label="Città o CAP" placeholder="Città o cap.." value={draft.city} onChange={setD('city')} />
                  <input aria-label="Provincia" placeholder="Provincia.." value={draft.province} onChange={setD('province')} />
                </td>
                <td>
                  <select aria-label="Regione" value={draft.region} onChange={setD('region')}>
                    <option value="">Tutte</option>
                    {regions.map((r) => <option key={r}>{r}</option>)}
                  </select>
                </td>
                <td><input aria-label="Prodotto" placeholder="Prodotto.." value={draft.product} onChange={setD('product')} /></td>
                <td><input aria-label="Campagna" placeholder="Campagna.." value={draft.campaign} onChange={setD('campaign')} /></td>
                <td><input aria-label="Fonte" placeholder="Fonte.." value={draft.source} onChange={setD('source')} /></td>
                <td>
                  <select aria-label="Esito" value={draft.outcome} onChange={setD('outcome')}>
                    <option value="">Tutti i casi</option>
                    {outcomes.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <label className="cc-wa"><input type="checkbox" checked={draft.last} onChange={setD('last')} /> Solo ultima chiamata</label>
                </td>
                <td>
                  <select aria-label="Visualizzazione" value={draft.view} onChange={setD('view')}>
                    <option>Web</option>
                    <option value="Excel">Esporta in excel</option>
                  </select>
                  <label className="cc-wa"><input type="checkbox" checked={draft.whatsapp} onChange={setD('whatsapp')} /> Provenienza Whatsapp</label>
                </td>
                <td>
                  <button type="button" className="primary" onClick={search}>Cerca</button>{' '}
                  <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
                </td>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={12} className="muted">Nessuna chiamata effettuata nel periodo</td>
                </tr>
              )}
              {rows.map((l) => (
                <tr key={l.call.id}>
                  <td>{dmyhms(l.at.toISOString())}</td>
                  <td>{l.operator}<br />({l.minutes})</td>
                  <td>
                    <span aria-label={l.b2b ? 'B2B' : 'B2C'} title={l.b2b ? 'B2B' : 'B2C'}>{l.b2b ? '🏢' : '👤'}</span> {l.name}
                    {l.arrived && <><br />({l.arrived})</>}
                  </td>
                  <td>{l.idMkt}</td>
                  <td>{l.city}{l.province ? ` (${l.province})` : ''}</td>
                  <td>{l.region}</td>
                  <td>{l.product}</td>
                  <td>{l.campaign}</td>
                  <td>{l.source}</td>
                  <td>{l.outcome}{l.next && <><br />({l.next})</>}</td>
                  <td>{l.note}</td>
                  <td>
                    <Link className="cc-eye" to={`/callcenter/storico/${l.call.id}`} title="Dettaglio chiamata" aria-label="Dettaglio chiamata">👁</Link>{' '}
                    <Link to={l.path} title="Apri la scheda" aria-label="Apri la scheda">📞</Link>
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
