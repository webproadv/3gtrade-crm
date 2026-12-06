import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import type { CrmRecord } from '../../types';
import { downloadCsv, loadAll, type Users } from './common';

type Tab = 'agenti' | 'chiamate' | 'lead' | 'regione' | 'pdf';
const TABS: [Tab, string][] = [
  ['agenti', 'Agenti'],
  ['chiamate', 'Chiamate'],
  ['lead', 'Lead'],
  ['regione', 'Lead per regione'],
  ['pdf', 'Lead PDF'],
];

const count = <T,>(list: T[], key: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of list) m.set(key(x) || '—', (m.get(key(x) || '—') ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

function Grid({ title, head, rows }: { title: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <section className="cc-box">
      <div className="cc-box-head">
        <h2>{title}</h2>
        <button type="button" onClick={() => downloadCsv(`${title.toLowerCase().replace(/\W+/g, '-')}.csv`, [head, ...rows])}>
          Excel (CSV)
        </button>
      </div>
      <table className="table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={head.length} className="muted">Nessun dato.</td></tr>}
          {rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}
        </tbody>
      </table>
    </section>
  );
}

/** Report del call center: Agenti, Chiamate, Lead, Lead per regione, Lead PDF (stampa). */
export function CallReports() {
  const [tab, setTab] = useState<Tab>('chiamate');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [calls, setCalls] = useState<CrmRecord[]>([]);
  const [leads, setLeads] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<Users>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([loadAll('Calls'), loadAll('Leads'), loadAll('CallOutcomes'), api<Users>('/users').catch(() => [])])
      .then(([c, l, o, u]) => {
        setCalls(c);
        setLeads(l);
        setOutcomes(o);
        setUsers(u);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, []);

  const inRange = (iso: string) => (!from || iso >= from) && (!to || iso <= `${to}T23:59:59`);
  const cs = useMemo(() => calls.filter((c) => inRange(String(c.data.call_start ?? c.createdAt))), [calls, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const ls = useMemo(() => leads.filter((l) => inRange(String(l.data.arrived_at ?? l.createdAt))), [leads, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const outcome = (c: CrmRecord) => outcomes.find((o) => o.id === c.data.outcome_id);
  const name = (id: string) => users.find((u) => u.id === id)?.name ?? id;
  const isApp = (c: CrmRecord) => outcome(c)?.data.effect === 'Appuntamento';

  return (
    <div className="cc">
      <h1>Report call center</h1>
      {error && <div className="error">{error}</div>}
      <div className="ag-toolbar no-print">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'primary' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
        <label>Dal<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Al<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" onClick={() => window.print()}>Stampa / PDF</button>
      </div>

      {tab === 'agenti' && (
        <Grid
          title="Report agenti"
          head={['Agente', 'Appuntamenti assegnati', 'Chiamate con appuntamento']}
          rows={count(cs.filter(isApp), (c) => name(String(c.data.agent_id ?? ''))).map(([a, n]) => [a, n, n])}
        />
      )}
      {tab === 'chiamate' && (
        <>
          <Grid
            title="Chiamate per operatore"
            head={['Operatore', 'Chiamate', 'Appuntamenti', '% appuntamenti']}
            rows={count(cs, (c) => name(c.ownerId)).map(([o, n]) => {
              const a = cs.filter((c) => name(c.ownerId) === o && isApp(c)).length;
              return [o, n, a, `${Math.round((a / n) * 100)}%`];
            })}
          />
          <Grid
            title="Chiamate per fascia oraria"
            head={['Ora', 'Chiamate']}
            rows={count(cs, (c) => String(new Date(String(c.data.call_start ?? c.createdAt)).getHours()).padStart(2, '0') + ':00').sort((a, b) => a[0].localeCompare(b[0]))}
          />
          <Grid
            title="Chiamate per esito (sigla)"
            head={['Sigla', 'Esito', 'Chiamate']}
            rows={count(cs, (c) => outcome(c)?.label ?? '').map(([label, n]) => [outcomes.find((o) => o.label === label)?.data.code ?? '', label, n] as (string | number)[])}
          />
          <Grid
            title="Chiamate per regione"
            head={['Regione', 'Chiamate']}
            rows={count(cs, (c) => String(leads.find((l) => l.id === c.data.lead_id)?.data.lead_region ?? ''))}
          />
        </>
      )}
      {tab === 'lead' && (
        <>
          <Grid title="Lead per stato" head={['Stato', 'Lead']} rows={count(ls, (l) => String(l.data.lead_status ?? ''))} />
          <Grid title="Lead per fonte" head={['Fonte', 'Lead']} rows={count(ls, (l) => String(l.data.lead_source ?? ''))} />
          <Grid title="Lead per campagna" head={['Campagna', 'Lead']} rows={count(ls, (l) => String(l.data.campaign ?? ''))} />
        </>
      )}
      {tab === 'regione' && (
        <Grid
          title="Lead per regione"
          head={['Regione', 'Lead', 'Appuntamento fissato', 'Non qualificati']}
          rows={count(ls, (l) => String(l.data.lead_region ?? '')).map(([r, n]) => [
            r,
            n,
            ls.filter((l) => String(l.data.lead_region ?? '—') === r && l.data.lead_status === 'Appuntamento fissato').length,
            ls.filter((l) => String(l.data.lead_region ?? '—') === r && l.data.lead_status === 'Non qualificato').length,
          ])}
        />
      )}
      {tab === 'pdf' && (
        <section className="cc-box">
          <div className="cc-box-head"><h2>Elenco lead (stampa / salva come PDF dal browser)</h2><span>Totale: {ls.length}</span></div>
          <table className="table">
            <thead><tr><th>Lead</th><th>Telefono</th><th>Città</th><th>Prov.</th><th>Regione</th><th>Fonte</th><th>Campagna</th><th>Stato</th></tr></thead>
            <tbody>
              {ls.map((l) => (
                <tr key={l.id}>
                  <td>{l.label}</td><td>{String(l.data.mobile || l.data.phone || '')}</td><td>{String(l.data.lead_city ?? '')}</td>
                  <td>{String(l.data.lead_province ?? '')}</td><td>{String(l.data.lead_region ?? '')}</td><td>{String(l.data.lead_source ?? '')}</td>
                  <td>{String(l.data.campaign ?? '')}</td><td>{String(l.data.lead_status ?? '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
