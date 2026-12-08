import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs } from '../../api';
import type { CrmRecord, ListResult } from '../../types';
import { dayKey, downloadCsv, loadAll } from './common';

/* ───────── dati e utilità comuni ───────── */
type Data = {
  calls: CrmRecord[];
  leads: CrmRecord[];
  outcomes: CrmRecord[];
  agents: CrmRecord[];
  slots: CrmRecord[];
  zones: CrmRecord[];
  hotDays: number;
};

const s = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
const lc = (v: unknown) => s(v).toLowerCase();
const dmy = (d: Date) => d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const hms = (sec: number) => new Date(Math.max(0, Math.round(sec)) * 1000).toISOString().slice(11, 19);
const pct = (n: number, tot: number) => (tot ? `${Math.round((n / tot) * 100)}%` : '0%');
const addDay = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const TILE_COLORS = ['#c026d3', '#a16207', '#7c7ca8', '#e879f9', '#7f1d1d', '#9333ea', '#a5b4fc', '#4338ca', '#14b8a6', '#22c55e', '#ca8a04', '#ea580c', '#ec4899', '#ef4444', '#475569', '#db2777', '#7e22ce', '#6366f1', '#dc2626'];

const count = <T,>(list: T[], key: (x: T) => string): [string, number][] => {
  const m = new Map<string, number>();
  for (const x of list) {
    const k = key(x) || 'Non indicato';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

function useData() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([
      loadAll('Calls'),
      loadAll('Leads'),
      loadAll('CallOutcomes'),
      loadAll('Agents').catch(() => []),
      loadAll('AgentSlots').catch(() => []),
      loadAll('Zones').catch(() => []),
      api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`).catch(() => ({ items: [] }) as unknown as ListResult),
    ])
      .then(([calls, leads, outcomes, agents, slots, zones, st]) =>
        setD({ calls, leads, outcomes, agents, slots, zones, hotDays: Number(st.items[0]?.data.hot_lead_days ?? 3) }),
      )
      .catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, []);
  return { d, error };
}

function BarChart({ title, data, note }: { title: string; data: [string, number][]; note?: string }) {
  const max = Math.max(1, ...data.map((x) => x[1]));
  return (
    <section className="rp-chart" aria-label={title}>
      <h3>{title}</h3>
      {note && <p className="muted small">{note}</p>}
      {data.length === 0 ? (
        <p className="muted">Nessun dato.</p>
      ) : (
        <ul>
          {data.map(([l, v]) => (
            <li key={l}>
              <span className="rp-l" title={l}>{l}</span>
              <span className="rp-bar"><i style={{ width: `${(v / max) * 100}%` }} /></span>
              <b>{v}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Tessere con le sigle degli esiti (come in TNC): cliccando si filtra per esito. */
function Tiles({ outcomes, active, onToggle }: { outcomes: CrmRecord[]; active: Set<string>; onToggle: (code: string) => void }) {
  return (
    <div className="rp-tiles">
      {outcomes.map((o, i) => {
        const code = s(o.data.code);
        return (
          <button key={o.id} type="button" className={active.has(code) ? 'on' : ''} style={{ background: TILE_COLORS[i % TILE_COLORS.length] }} onClick={() => onToggle(code)} title={o.label} aria-pressed={active.has(code)}>
            <b>{code}</b>
            <span>{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

type MRow = { label: string; info: (string | number)[]; counts: Map<string, number>; total: number };

/** Tabella a matrice: colonne info + esiti (sigla) con conteggio e percentuale, divisi tra esiti normali e da inserimento lead. */
function Matrix({ title, infoHead, rows, outcomes }: { title: string; infoHead: string[]; rows: MRow[]; outcomes: CrmRecord[] }) {
  const isNew = (o: CrmRecord) => /nuovo lead/i.test(o.label);
  const normal = outcomes.filter((o) => !isNew(o));
  const fromNew = outcomes.filter(isNew);
  const head = ['Data', ...infoHead, ...outcomes.map((o) => s(o.data.code))];
  const exportRows = () => downloadCsv(`${title.toLowerCase().replace(/\W+/g, '-')}.csv`, [head, ...rows.map((r) => [r.label, ...r.info, ...outcomes.map((o) => r.counts.get(s(o.data.code)) ?? 0)])]);
  return (
    <section className="cc-box">
      <div className="cc-box-head">
        <h2>{title}</h2>
        <button type="button" onClick={exportRows}>Excel (CSV)</button>
      </div>
      <div className="cc-scroll">
        <table className="table rp-matrix">
          <thead>
            <tr>
              <th rowSpan={2}>Data</th>
              <th colSpan={infoHead.length}>Info chiamata</th>
              <th colSpan={normal.length}>Esito chiamata</th>
              <th colSpan={fromNew.length}>Esito chiamata da inserimento lead</th>
            </tr>
            <tr>
              {infoHead.map((h) => <th key={h}>{h}</th>)}
              {outcomes.map((o) => <th key={o.id} title={o.label}>{s(o.data.code)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={head.length} className="muted">Nessun dato.</td></tr>}
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                {r.info.map((c, i) => <td key={i}>{c}</td>)}
                {outcomes.map((o) => {
                  const n = r.counts.get(s(o.data.code)) ?? 0;
                  return <td key={o.id}>{n}<div className="muted small">({pct(n, r.total)})</div></td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ───────── menu dei report ───────── */
const REPORTS: { key: string; title: string; icon: string; desc: string }[] = [
  { key: 'agenti', title: 'Agenti', icon: '🧑‍💼', desc: 'Appuntamenti, efficienza e distribuzione per agente e zona' },
  { key: 'chiamate', title: 'Chiamate', icon: '📞', desc: 'Statistiche sulle chiamate in uscita per operatore, esito e regione' },
  { key: 'lead', title: 'Lead', icon: '👥', desc: 'Lead acquisiti, contattati e idonei, per fonte, campagna e prodotto' },
  { key: 'regioni', title: 'Lead per regione', icon: '📍', desc: 'Lead di una regione con dettaglio per provincia' },
  { key: 'lead-pdf', title: 'Lead PDF', icon: '📄', desc: 'Riepilogo lead da stampare o salvare come PDF' },
];

export function CallReports() {
  return (
    <div className="cc">
      <h1>Report</h1>
      <div className="rp-menu">
        {REPORTS.map((r) => (
          <section key={r.key} className="rp-card">
            <h2>{r.title}</h2>
            <div className="rp-icon" aria-hidden="true">{r.icon}</div>
            <p className="muted small">{r.desc}</p>
            <Link className="primary-link" to={`/callcenter/report/${r.key}`}>Vai alla pagina</Link>
          </section>
        ))}
        <section className="rp-card rp-off" aria-disabled="true">
          <h2>Customer Care</h2>
          <div className="rp-icon" aria-hidden="true">📶</div>
          <p className="muted small">Richiede il modulo customer care (non ancora attivo).</p>
        </section>
      </div>
    </div>
  );
}

export function ReportPage() {
  const { kind } = useParams();
  const { d, error } = useData();
  const meta = REPORTS.find((r) => r.key === kind);
  return (
    <div className="cc">
      <p className="no-print"><Link to="/callcenter/report">← Tutti i report</Link></p>
      <h1>{meta ? `Report ${meta.title.toLowerCase()}` : 'Report'}</h1>
      {error && <div className="error">{error}</div>}
      {!d && !error && <p className="muted">Caricamento…</p>}
      {d && kind === 'chiamate' && <CallsReport d={d} />}
      {d && (kind === 'lead' || kind === 'regioni') && <LeadReport d={d} mode={kind} />}
      {d && kind === 'agenti' && <AgentsReport d={d} />}
      {d && kind === 'lead-pdf' && <LeadPdf d={d} />}
      {!meta && <p className="muted">Report non trovato.</p>}
    </div>
  );
}

/* ───────── Chiamate ───────── */
function CallsReport({ d }: { d: Data }) {
  const today = new Date();
  const EMPTY = { from: dayKey(addDay(today, -30)), to: dayKey(today), operator: '', city: '', province: '', region: '', type: '', source: '', detail: false, view: 'Web', codes: new Set<string>() };
  const [draft, setDraft] = useState(EMPTY);
  const [f, setF] = useState(EMPTY);
  const leadById = useMemo(() => new Map(d.leads.map((l) => [l.id, l])), [d.leads]);
  const outById = useMemo(() => new Map(d.outcomes.map((o) => [o.id, o])), [d.outcomes]);
  const outcomes = d.outcomes.filter((o) => s(o.data.code));
  const regions = Array.from(new Set(d.leads.map((l) => s(l.data.lead_region)).filter(Boolean))).sort();
  const operators = Array.from(new Map(d.calls.map((c) => [c.ownerId, c.refs?.users[c.ownerId] ?? c.ownerId])).entries());
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setDraft((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));
  const toggle = (code: string) =>
    setDraft((p) => {
      const n = new Set(p.codes);
      n.has(code) ? n.delete(code) : n.add(code);
      return { ...p, codes: n };
    });

  const cs = d.calls.filter((c) => {
    const at = new Date(s(c.data.call_start ?? c.createdAt));
    const day = dayKey(at);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.operator && c.ownerId !== f.operator) return false;
    if (f.type && c.data.contact_type !== f.type) return false;
    const l = leadById.get(s(c.data.lead_id));
    if (f.city && !lc(l?.data.lead_city).includes(f.city.toLowerCase())) return false;
    if (f.province && !lc(l?.data.lead_province).includes(f.province.toLowerCase())) return false;
    if (f.region && l?.data.lead_region !== f.region) return false;
    if (f.source && !lc(l?.data.lead_source).includes(f.source.toLowerCase())) return false;
    if (f.codes.size && !f.codes.has(s(outById.get(s(c.data.outcome_id))?.data.code))) return false;
    return true;
  });
  const isHot = (c: CrmRecord) => {
    const l = leadById.get(s(c.data.lead_id));
    if (!l) return false;
    const arr = new Date(s(l.data.arrived_at ?? l.createdAt)).getTime();
    return new Date(s(c.data.call_start ?? c.createdAt)).getTime() - arr <= d.hotDays * 86400000;
  };
  const groups = new Map<string, CrmRecord[]>();
  for (const c of cs) {
    const k = f.detail ? dmy(new Date(s(c.data.call_start ?? c.createdAt))) : 'Totale periodo';
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const rows: MRow[] = [...groups.entries()]
    .sort((a, b) => a[0].split('/').reverse().join('').localeCompare(b[0].split('/').reverse().join('')))
    .map(([label, list]) => {
      const counts = new Map<string, number>();
      for (const c of list) {
        const code = s(outById.get(s(c.data.outcome_id))?.data.code);
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
      const secs = list.reduce((t, c) => t + Number(c.data.duration_sec ?? 0), 0);
      const hot = list.filter(isHot).length;
      return { label, total: list.length, counts, info: [new Set(list.map((c) => c.ownerId)).size, list.length, hms(secs), hms(secs / list.length), list.length - hot, hot] };
    });
  const byRegion = count(cs, (c) => s(leadById.get(s(c.data.lead_id))?.data.lead_region));
  const opName = (c: CrmRecord) => c.refs?.users[c.ownerId] ?? '—';
  const search = () => {
    setF(draft);
    if (draft.view === 'Excel')
      downloadCsv('report-chiamate.csv', [['Data', 'Operatore', 'Esito', 'Durata (s)'], ...cs.map((c) => [dmy(new Date(s(c.data.call_start ?? c.createdAt))), opName(c), s(c.refs?.records[s(c.data.outcome_id)]?.label), s(c.data.duration_sec)])]);
  };
  return (
    <>
      <fieldset className="cc-filters rp-filters" onKeyDown={(e) => e.key === 'Enter' && search()}>
        <legend>Filtri</legend>
        <label>Da data<input type="date" value={draft.from} onChange={set('from')} /></label>
        <label>A data<input type="date" value={draft.to} onChange={set('to')} /></label>
        <label>Operatore<select value={draft.operator} onChange={set('operator')}><option value="">Tutti</option>{operators.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>
        <label>Comune<input value={draft.city} onChange={set('city')} /></label>
        <label>Provincia<input value={draft.province} onChange={set('province')} /></label>
        <label>Regione<select value={draft.region} onChange={set('region')}><option value="">Tutte</option>{regions.map((r) => <option key={r}>{r}</option>)}</select></label>
        <label>Contatto<select value={draft.type} onChange={set('type')}><option value="">Tutti</option><option>B2C</option><option>B2B</option></select></label>
        <label>Fonte<input value={draft.source} onChange={set('source')} /></label>
        <label className="inline"><input type="checkbox" checked={draft.detail} onChange={set('detail')} /> Dettaglio</label>
        <label>Visualizzazione<select value={draft.view} onChange={set('view')}><option>Web</option><option>Excel</option></select></label>
        <button type="button" className="primary" onClick={search}>Filtra</button>
        <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
      </fieldset>
      <Tiles outcomes={outcomes} active={draft.codes} onToggle={toggle} />
      <p className="muted small">Seleziona una o più sigle e premi Filtra per limitare il report a quegli esiti.</p>
      <div className="rp-charts">
        <BarChart title="Totale chiamate per operatore" data={count(cs, opName)} />
        <BarChart title="Totale chiamate per fascia oraria" data={count(cs, (c) => `${String(new Date(s(c.data.call_start ?? c.createdAt)).getHours()).padStart(2, '0')}:00`).sort((a, b) => a[0].localeCompare(b[0]))} />
      </div>
      <Matrix title="Chiamate" infoHead={['N. Ope.', 'Tot. Chi.', 'Min glob.', 'T. medio', 'Freddi', 'Caldi']} rows={rows} outcomes={outcomes} />
      <section className="cc-box">
        <div className="cc-box-head"><h2>Chiamate per regione</h2><span>Totale: {cs.length}</span></div>
        <div className="cc-scroll">
          <table className="table">
            <thead><tr><th>Tot. Regioni</th>{byRegion.map(([r]) => <th key={r}>{r}</th>)}</tr></thead>
            <tbody><tr><td>{cs.length}</td>{byRegion.map(([r, n]) => <td key={r}>{n}</td>)}</tr></tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/* ───────── Lead e Lead per regione ───────── */
function LeadReport({ d, mode }: { d: Data; mode: 'lead' | 'regioni' }) {
  const today = new Date();
  const regions = Array.from(new Set(d.leads.map((l) => s(l.data.lead_region)).filter(Boolean))).sort();
  const topRegion = count(d.leads, (l) => s(l.data.lead_region))[0]?.[0] ?? '';
  const EMPTY = { from: dayKey(addDay(today, -30)), to: dayKey(today), origin: '', type: '', city: '', province: '', region: mode === 'regioni' && topRegion !== 'Non indicato' ? topRegion : '', source: '', product: '', campaign: '', code: '', detail: false, view: 'Web' };
  const [draft, setDraft] = useState(EMPTY);
  const [f, setF] = useState(EMPTY);
  const outcomes = d.outcomes.filter((o) => s(o.data.code));
  const outById = useMemo(() => new Map(d.outcomes.map((o) => [o.id, o])), [d.outcomes]);
  const lastCall = useMemo(() => {
    const m = new Map<string, CrmRecord>();
    for (const c of [...d.calls].sort((a, b) => s(a.data.call_start).localeCompare(s(b.data.call_start)))) m.set(s(c.data.lead_id), c);
    return m;
  }, [d.calls]);
  const callsOf = useMemo(() => {
    const m = new Map<string, CrmRecord[]>();
    for (const c of d.calls) m.set(s(c.data.lead_id), [...(m.get(s(c.data.lead_id)) ?? []), c]);
    return m;
  }, [d.calls]);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setDraft((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));
  const arrival = (l: CrmRecord) => new Date(s(l.data.arrived_at ?? l.createdAt));
  const codeOf = (l: CrmRecord) => s(outById.get(s(lastCall.get(l.id)?.data.outcome_id))?.data.code);
  const manual = (l: CrmRecord) => ['Call center', 'Agente'].includes(s(l.data.lead_source));

  const ls = d.leads.filter((l) => {
    const day = dayKey(arrival(l));
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.origin === 'mkt' && manual(l)) return false;
    if (f.origin === 'manual' && !manual(l)) return false;
    if (f.type && l.data.customer_type !== f.type) return false;
    if (f.city && !lc(l.data.lead_city).includes(f.city.toLowerCase())) return false;
    if (f.province && !lc(l.data.lead_province).includes(f.province.toLowerCase())) return false;
    if (f.region && l.data.lead_region !== f.region) return false;
    if (f.source && !lc(l.data.lead_source).includes(f.source.toLowerCase())) return false;
    if (f.product && !lc(l.data.product_interest).includes(f.product.toLowerCase())) return false;
    if (f.campaign && !lc(l.data.campaign).includes(f.campaign.toLowerCase())) return false;
    if (f.code && codeOf(l) !== f.code) return false;
    return true;
  });
  const contacted = ls.filter((l) => callsOf.has(l.id));
  const phoneOf = (l: CrmRecord) => s(l.data.mobile || l.data.phone).replace(/\D/g, '');
  const phoneCount = new Map<string, number>();
  for (const l of d.leads) if (phoneOf(l)) phoneCount.set(phoneOf(l), (phoneCount.get(phoneOf(l)) ?? 0) + 1);
  const covered = new Set(d.agents.flatMap((a) => (a.data.regions as string[]) ?? []));
  const effectOf = (l: CrmRecord) => s(outById.get(s(lastCall.get(l.id)?.data.outcome_id))?.data.effect);
  const acquired: [string, number][] = [
    ['Contattati', contacted.length],
    ['Ric. multiple', ls.filter((l) => phoneOf(l) && (phoneCount.get(phoneOf(l)) ?? 0) > 1).length],
    ['Fuori zona', covered.size ? ls.filter((l) => l.data.lead_region && !covered.has(s(l.data.lead_region))).length : 0],
    ['Attuali RPO', ls.filter((l) => l.data.do_not_call === true).length],
    ['Non importabili', ls.filter((l) => !phoneOf(l) || l.data.phone_invalid === true).length],
    ['In stato N.R.', ls.filter((l) => effectOf(l) === 'Non risponde').length],
    ['In stato D.R.', ls.filter((l) => effectOf(l) === 'Richiamare').length],
    ['Non contattati', ls.length - contacted.length],
  ];
  const byCode = (list: CrmRecord[]) => count(list, codeOf).filter(([k]) => k !== 'Non indicato');
  const idonei = contacted.filter((l) => !['NID', 'BL'].includes(codeOf(l)));
  const nonIdonei = ls.filter((l) => l.data.lead_status === 'Non qualificato' || codeOf(l) === 'NID');

  const groups = new Map<string, CrmRecord[]>();
  for (const l of ls) {
    const k = f.detail ? dmy(arrival(l)) : 'Totale periodo';
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const rows: MRow[] = [...groups.entries()]
    .sort((a, b) => a[0].split('/').reverse().join('').localeCompare(b[0].split('/').reverse().join('')))
    .map(([label, list]) => {
      const counts = new Map<string, number>();
      for (const l of list) if (callsOf.has(l.id)) counts.set(codeOf(l), (counts.get(codeOf(l)) ?? 0) + 1);
      const called = list.filter((l) => callsOf.has(l.id));
      const calls = called.flatMap((l) => callsOf.get(l.id) ?? []);
      const secs = calls.reduce((t, c) => t + Number(c.data.duration_sec ?? 0), 0);
      return { label, total: called.length, counts, info: [calls.length ? hms(secs / calls.length) : '00:00:00', called.length] };
    });
  const search = () => {
    setF(draft);
    if (draft.view === 'Excel')
      downloadCsv(`report-${mode}.csv`, [['Lead', 'Regione', 'Provincia', 'Fonte', 'Campagna', 'Prodotto', 'Ultimo esito'], ...ls.map((l) => [l.label, s(l.data.lead_region), s(l.data.lead_province), s(l.data.lead_source), s(l.data.campaign), s(l.data.product_interest), codeOf(l)])]);
  };
  return (
    <>
      <fieldset className="cc-filters rp-filters" onKeyDown={(e) => e.key === 'Enter' && search()}>
        <legend>Filtri</legend>
        <label>Da data<input type="date" value={draft.from} onChange={set('from')} /></label>
        <label>A data<input type="date" value={draft.to} onChange={set('to')} /></label>
        <label>Provenienza<select value={draft.origin} onChange={set('origin')}><option value="">Tutti</option><option value="mkt">Acquisiti da MKT</option><option value="manual">Inseriti manualmente</option></select></label>
        <label>Contatto<select value={draft.type} onChange={set('type')}><option value="">Tutti</option><option>B2C</option><option>B2B</option></select></label>
        <label>Comune<input value={draft.city} onChange={set('city')} /></label>
        <label>Provincia<input value={draft.province} onChange={set('province')} /></label>
        <label>Regione<select value={draft.region} onChange={set('region')}><option value="">Tutte</option>{regions.map((r) => <option key={r}>{r}</option>)}</select></label>
        <label>Fonte<input value={draft.source} onChange={set('source')} /></label>
        <label>Prodotto di interesse<input value={draft.product} onChange={set('product')} /></label>
        <label>Campagna<input value={draft.campaign} onChange={set('campaign')} /></label>
        <label>Esito delle chiamate<select value={draft.code} onChange={set('code')}><option value="">Tutti</option>{outcomes.map((o) => <option key={o.id} value={s(o.data.code)}>{s(o.data.code)} · {o.label}</option>)}</select></label>
        <label className="inline"><input type="checkbox" checked={draft.detail} onChange={set('detail')} /> Dett. giornaliero</label>
        <label>Visualizzazione<select value={draft.view} onChange={set('view')}><option>Web</option><option>Excel</option></select></label>
        <button type="button" className="primary" onClick={search}>Filtra</button>
        <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
      </fieldset>
      <div className="rp-charts">
        <BarChart title={`Lead acquisiti (${ls.length})`} data={acquired.map(([l, n]) => [`${l} (${pct(n, ls.length)})`, n])} />
        <BarChart title={`Lead contattati (${contacted.length})`} data={byCode(contacted)} note="Per ultimo esito" />
        <BarChart title={`Lead idonei (${idonei.length})`} data={byCode(idonei)} />
        {mode === 'lead' ? (
          <BarChart title="Lead per regione" data={count(ls, (l) => s(l.data.lead_region))} note="Dettaglio per provincia nel report Lead per regione" />
        ) : (
          <BarChart title="Lead contattati per provincia" data={count(contacted, (l) => s(l.data.lead_province))} />
        )}
        <BarChart title="Fonte del lead" data={count(ls, (l) => s(l.data.lead_source))} />
        {mode === 'lead' && <BarChart title="Fonte del lead (non idonei)" data={count(nonIdonei, (l) => s(l.data.lead_source))} />}
        <BarChart title="Campagne per lead acquisiti" data={count(ls, (l) => s(l.data.campaign))} />
        <BarChart title="Prodotti di interesse per lead acquisiti" data={count(ls, (l) => s(l.data.product_interest))} />
        <BarChart title="Lead acquisiti per giorno" data={count(ls, (l) => dmy(arrival(l))).sort((a, b) => a[0].split('/').reverse().join('').localeCompare(b[0].split('/').reverse().join('')))} />
      </div>
      <Matrix title={mode === 'lead' ? 'Lead' : 'Lead per regione'} infoHead={['Durata media', 'Tot. Chiamati']} rows={rows} outcomes={outcomes} />
    </>
  );
}

/* ───────── Agenti ───────── */
function AgentsReport({ d }: { d: Data }) {
  const today = new Date();
  const EMPTY = { from: dayKey(addDay(today, -30)), to: dayKey(addDay(today, 14)), agent: '', zone: '', extra: '30' };
  const [draft, setDraft] = useState(EMPTY);
  const [f, setF] = useState(EMPTY);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setDraft((p) => ({ ...p, [k]: e.target.value }));
  const zoneName = (a: CrmRecord) => d.zones.find((z) => z.id === a.data.zone_id)?.label ?? 'Senza zona';
  const agents = d.agents.filter((a) => a.data.active !== false && (!f.agent || a.id === f.agent) && (!f.zone || a.data.zone_id === f.zone));
  const slots = d.slots.filter((x) => {
    const day = dayKey(new Date(s(x.data.start)));
    return day >= f.from && day <= f.to && agents.some((a) => a.id === x.data.agent_id);
  });
  const apps = slots.filter((x) => x.data.slot_type === 'Appuntamento');
  const extra = Number(f.extra) || 0;
  const minutes = (x: CrmRecord) => (new Date(s(x.data.end)).getTime() - new Date(s(x.data.start)).getTime()) / 60000;
  const days = Math.max(1, Math.round((new Date(`${f.to}T00:00:00`).getTime() - new Date(`${f.from}T00:00:00`).getTime()) / 86400000) + 1);
  const workMinutes = (a: CrmRecord) => {
    const [h1, m1] = s(a.data.work_start ?? '09:00').split(':').map(Number);
    const [h2, m2] = s(a.data.work_end ?? '18:00').split(':').map(Number);
    return Math.max(0, h2 * 60 + m2 - (h1 * 60 + m1));
  };
  let workDays = 0;
  for (let i = 0; i < days; i++) if (addDay(new Date(`${f.from}T00:00:00`), i).getDay() % 6 !== 0) workDays++;
  const perAgent = agents.map((a) => {
    const mine = apps.filter((x) => x.data.agent_id === a.id);
    const perDay = new Map<string, number>();
    for (const x of mine) perDay.set(dayKey(new Date(s(x.data.start))), (perDay.get(dayKey(new Date(s(x.data.start)))) ?? 0) + 1);
    const vals = [...perDay.values()];
    const busy = mine.reduce((t, x) => t + minutes(x) + extra, 0);
    const avail = workMinutes(a) * workDays;
    const conv = mine.filter((x) => d.leads.find((l) => l.id === x.data.lead_id)?.data.lead_status === 'Convertito').length;
    return { a, n: mine.length, avg: vals.length ? vals.reduce((t, v) => t + v, 0) / vals.length : 0, max: Math.max(0, ...vals), min: vals.length ? Math.min(...vals) : 0, busy, avail, conv };
  });
  const fixed = (n: number) => (Math.round(n * 100) / 100).toString();
  const perZone = count(apps, (x) => zoneName(agents.find((a) => a.id === x.data.agent_id) ?? agents[0]));
  const nums = perAgent.map((p) => p.n);
  const mean = nums.length ? nums.reduce((t, v) => t + v, 0) / nums.length : 0;
  const variance = nums.length ? nums.reduce((t, v) => t + (v - mean) ** 2, 0) / nums.length : 0;
  const week = (dt: Date) => {
    const x = new Date(dt);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return dmy(x);
  };
  const weeks = new Set<string>();
  for (let i = 0; i < days; i++) weeks.add(week(addDay(new Date(`${f.from}T00:00:00`), i)));
  return (
    <>
      <fieldset className="cc-filters rp-filters" onKeyDown={(e) => e.key === 'Enter' && setF(draft)}>
        <legend>Filtri</legend>
        <label>Da data<input type="date" value={draft.from} onChange={set('from')} /></label>
        <label>A data<input type="date" value={draft.to} onChange={set('to')} /></label>
        <label>Agente<select value={draft.agent} onChange={set('agent')}><option value="">Tutti</option>{d.agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
        <label>Zona operativa<select value={draft.zone} onChange={set('zone')}><option value="">Tutte</option>{d.zones.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}</select></label>
        <label>Aggiungi minuti ad ogni appuntamento<input type="number" min={0} value={draft.extra} onChange={set('extra')} /></label>
        <button type="button" className="primary" onClick={() => setF(draft)}>Cerca</button>
        <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
      </fieldset>
      <div className="rp-charts">
        <BarChart title="Numero appuntamenti lead nell'agenda di ciascun agente" data={perAgent.map((p) => [`${p.a.label} (media ${fixed(p.avg)}/giorno, max ${p.max}, min ${p.min})`, p.n])} />
        <BarChart title="Numero appuntamenti fissati nell'agenda per zona operativa" data={perZone} />
        <BarChart title="Numero agenti disponibili settimanali" data={[...weeks].map((w) => [`Settimana del ${w}`, agents.filter((a) => a.data.agenda_read_only !== true).length])} />
        <BarChart title="Distribuzione del tempo degli agenti (ore)" data={perAgent.map((p) => [p.a.label, Math.round((p.busy / 60) * 10) / 10])} note={`Durata appuntamenti + ${extra} min ciascuno (spostamenti)`} />
        <BarChart title="% Percentuale tasso conversione appuntamenti" data={perAgent.map((p) => [p.a.label, p.n ? Math.round((p.conv / p.n) * 100) : 0])} note="Lead convertiti sul totale degli appuntamenti" />
        <BarChart title="% Percentuale efficienza agente" data={perAgent.map((p) => [p.a.label, p.avail ? Math.min(100, Math.round((p.busy / p.avail) * 100)) : 0])} note="Tempo occupato sul tempo di lavoro del periodo" />
      </div>
      <section className="cc-box">
        <h2>Distribuzione appuntamenti per zona di competenza - Varianza complessiva: {fixed(variance)}</h2>
        <p className="muted small">Una varianza bassa indica che gli appuntamenti sono distribuiti equamente tra gli agenti. Una varianza alta indica una distribuzione ineguale: conviene rivedere come vengono assegnati.</p>
      </section>
    </>
  );
}

/* ───────── Lead PDF ───────── */
function LeadPdf({ d }: { d: Data }) {
  const today = new Date();
  const [from, setFrom] = useState(dayKey(addDay(today, -30)));
  const [to, setTo] = useState(dayKey(today));
  const [prov, setProv] = useState(false);
  const [gen, setGen] = useState(false);
  const ls = d.leads.filter((l) => {
    const day = dayKey(new Date(s(l.data.arrived_at ?? l.createdAt)));
    return day >= from && day <= to;
  });
  const called = new Set(d.calls.map((c) => s(c.data.lead_id)));
  const regions = count(ls, (l) => s(l.data.lead_region));
  return (
    <>
      <fieldset className="cc-filters no-print">
        <legend>Genera report Lead PDF</legend>
        <label>Da data<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>A data<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="inline"><input type="checkbox" checked={prov} onChange={(e) => setProv(e.target.checked)} /> Includi dettaglio province</label>
        <button type="button" className="primary" onClick={() => setGen(true)}>Genera</button>
        {gen && <button type="button" onClick={() => window.print()}>Stampa / salva PDF</button>}
      </fieldset>
      {gen && (
        <section className="cc-box">
          <h2>Report Lead dal {dmy(new Date(`${from}T00:00:00`))} al {dmy(new Date(`${to}T00:00:00`))}</h2>
          <p>Lead acquisiti: <b>{ls.length}</b> · contattati: <b>{ls.filter((l) => called.has(l.id)).length}</b> · non contattati: <b>{ls.filter((l) => !called.has(l.id)).length}</b></p>
          <table className="table">
            <thead><tr><th>Regione</th>{prov && <th>Provincia</th>}<th>Lead</th><th>Contattati</th></tr></thead>
            <tbody>
              {regions.length === 0 && <tr><td colSpan={4} className="muted">Nessun lead nel periodo.</td></tr>}
              {regions.map(([r]) => {
                const inR = ls.filter((l) => (s(l.data.lead_region) || 'Non indicato') === r);
                const provs = prov ? count(inR, (l) => s(l.data.lead_province)) : [['', inR.length] as [string, number]];
                return provs.map(([p]) => {
                  const list = prov ? inR.filter((l) => (s(l.data.lead_province) || 'Non indicato') === p) : inR;
                  return (
                    <tr key={`${r}|${p}`}>
                      <td>{r}</td>
                      {prov && <td>{p}</td>}
                      <td>{list.length}</td>
                      <td>{list.filter((l) => called.has(l.id)).length}</td>
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
