import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs } from '../../api';
import type { CrmRecord, ListResult } from '../../types';
import { dayKey, downloadCsv, loadAll } from './common';

/* ───────── dati e utilità comuni ───────── */
export type Data = {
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
function textOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#04121c';
  const n = parseInt(m[1], 16);
  const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
  return L > 0.3 ? '#04121c' : '#ffffff';
}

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
          <button key={o.id} type="button" className={active.has(code) ? 'on' : ''} style={{ background: TILE_COLORS[i % TILE_COLORS.length], color: textOn(TILE_COLORS[i % TILE_COLORS.length]) }} onClick={() => onToggle(code)} title={o.label} aria-pressed={active.has(code)}>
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
      <h1>{kind === 'lead-pdf' ? 'Genera report Lead PDF' : meta ? `Report ${meta.title.toLowerCase()}` : 'Report'}</h1>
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
const VIEWS = ['Web: Tutti', 'Web: Contattati', 'Web: Multipli', 'Web: Fuori zona', 'Web: Non importabili', 'Web: Non contattati', 'Excel'];
const IDONEI = ['AT', 'ATN', 'AV', 'AVN', 'AW', 'AWN', 'FA', 'FAN', 'NIN', 'SE', 'SEN'];
const SRC_COLORS = ['#a6e3ea', '#ff0066', '#00ff80', '#9b5de5', '#4b0082', '#ffa500', '#2a9d8f', '#e76f51', '#3b82f6', '#84cc16'];
const ACQ_COLORS = ['#00ff80', '#e67e22', '#ff0066', '#d6249f', '#cc0000', '#e6c200', '#0057d9', '#9e9e9e'];
const pct1 = (n: number, tot: number) => (n && tot ? `${((n / tot) * 100).toFixed(1)}%` : '0%');
const dkey = (label: string) => label.split('/').reverse().join('');

/** Selezione multipla a tendina con spunte (come i campi "Seleziona qualcosa" di TNC). */
function Multi({ value, options, onChange, label }: { value: string[]; options: string[]; onChange: (v: string[]) => void; label: string }) {
  const toggle = (o: string) => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  return (
    <details className="tc-ms">
      <summary aria-label={label}>{value.length ? value.join(', ') : <span className="muted">Seleziona qualcosa</span>}</summary>
      <div className="tc-ms-list">
        {options.length === 0 && <span className="muted small">Nessuna voce</span>}
        {options.map((o) => (
          <label key={o}><input type="checkbox" checked={value.includes(o)} onChange={() => toggle(o)} /> {o}</label>
        ))}
      </div>
    </details>
  );
}

type Bar = { label: string; value: number; color: string };
/** Grafico a barre orizzontali con barre colorate e percentuale davanti all'etichetta, come in TNC. */
function ColorBars({ title, bars, total, note, action }: { title: string; bars: Bar[]; total: number; note?: string; action?: React.ReactNode }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <section className="rp-chart tc-bars" aria-label={title}>
      <h3>{title} {action}</h3>
      {note && <p className="muted small">{note}</p>}
      {bars.length === 0 ? (
        <p className="muted">Nessun dato.</p>
      ) : (
        <ul>
          {bars.map((b) => (
            <li key={b.label}>
              <span className="rp-l" title={b.label}>({pct1(b.value, total)}) {b.label}</span>
              <span className="tc-track"><i style={{ width: `${(b.value / max) * 100}%`, background: b.color }}><em>{b.value}</em></i></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Grafico a colonne (lead acquisiti per giorno). */
function ColChart({ title, data, withCount }: { title: string; data: [string, number][]; withCount?: boolean }) {
  const max = Math.max(1, ...data.map((x) => x[1]));
  const tot = data.reduce((t, x) => t + x[1], 0);
  return (
    <section className="rp-chart tc-cols" aria-label={title}>
      <h3>{title}</h3>
      {data.length === 0 ? (
        <p className="muted">Nessun dato.</p>
      ) : (
        <div className="tc-cols-in">
          {data.map(([l, v], i) => (
            <div key={l} className="tc-col">
              <div className="tc-col-bar" style={{ height: `${(v / max) * 100}%`, background: SRC_COLORS[i % SRC_COLORS.length] }}><b>{v}</b></div>
              <span>{l} ({withCount ? `${v}, ` : ''}{pct1(v, tot)})</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type LF = { from: string; to: string; origin: string; type: string; city: string; province: string; provinces: string[]; region: string[]; source: string[]; product: string[]; campaign: string[]; code: string[]; detail: boolean; view: string };

function LeadReport({ d, mode }: { d: Data; mode: 'lead' | 'regioni' }) {
  const today = new Date();
  const uniq = (get: (l: CrmRecord) => string) => Array.from(new Set(d.leads.map(get).filter(Boolean))).sort();
  const regions = uniq((l) => s(l.data.lead_region));
  const sources = uniq((l) => s(l.data.lead_source));
  const products = uniq((l) => s(l.data.product_interest));
  const campaigns = uniq((l) => s(l.data.campaign));
  const topRegion = count(d.leads, (l) => s(l.data.lead_region))[0]?.[0] ?? '';
  const EMPTY: LF = { from: dayKey(addDay(today, -30)), to: dayKey(today), origin: '', type: '', city: '', province: '', provinces: [], region: mode === 'regioni' && topRegion && topRegion !== 'Non indicato' ? [topRegion] : [], source: [], product: [], campaign: [], code: [], detail: false, view: VIEWS[0] };
  const [draft, setDraft] = useState<LF>(EMPTY);
  const [f, setF] = useState<LF>(EMPTY);
  const ORDER = ['AGP', 'AT', 'AV', 'AW', 'BL', 'FA', 'DR', 'NLR', 'NID', 'NIN', 'NR', 'SE', 'RIF', 'ATN', 'AVN', 'AWN', 'FAN', 'NL', 'SEN'];
  const rank = (o: CrmRecord) => { const i = ORDER.indexOf(s(o.data.code)); return i < 0 ? 99 : i; };
  const outcomes = d.outcomes.filter((o) => s(o.data.code)).sort((a, b) => rank(a) - rank(b));
  const colorOf = (code: string) => TILE_COLORS[Math.max(0, outcomes.findIndex((o) => s(o.data.code) === code)) % TILE_COLORS.length];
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
  const set = <K extends keyof LF>(k: K, v: LF[K]) => setDraft((p) => ({ ...p, [k]: v }));
  const text = (k: 'from' | 'to' | 'city' | 'province') => (e: { target: { value: string } }) => set(k, e.target.value);
  const arrival = (l: CrmRecord) => new Date(s(l.data.arrived_at ?? l.createdAt));
  const codeOf = (l: CrmRecord) => s(outById.get(s(lastCall.get(l.id)?.data.outcome_id))?.data.code);
  const manual = (l: CrmRecord) => ['Call center', 'Agente'].includes(s(l.data.lead_source));
  const has = (sel: string[], v: unknown) => !sel.length || sel.includes(s(v));

  const ls = d.leads.filter((l) => {
    const day = dayKey(arrival(l));
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.origin === 'mkt' && manual(l)) return false;
    if (f.origin === 'manual' && !manual(l)) return false;
    if (f.type && l.data.customer_type !== f.type) return false;
    if (f.city && !lc(l.data.lead_city).includes(f.city.toLowerCase())) return false;
    if (f.province && !lc(l.data.lead_province).includes(f.province.toLowerCase())) return false;
    if (!has(f.provinces, l.data.lead_province) || !has(f.region, l.data.lead_region) || !has(f.source, l.data.lead_source) || !has(f.product, l.data.product_interest) || !has(f.campaign, l.data.campaign)) return false;
    if (f.code.length && !f.code.includes(codeOf(l))) return false;
    return true;
  });
  const contacted = ls.filter((l) => callsOf.has(l.id));
  const phoneOf = (l: CrmRecord) => s(l.data.mobile || l.data.phone).replace(/\D/g, '');
  const phoneCount = new Map<string, number>();
  for (const l of d.leads) if (phoneOf(l)) phoneCount.set(phoneOf(l), (phoneCount.get(phoneOf(l)) ?? 0) + 1);
  const covered = new Set(d.agents.flatMap((a) => (a.data.regions as string[]) ?? []));
  const effectOf = (l: CrmRecord) => s(outById.get(s(lastCall.get(l.id)?.data.outcome_id))?.data.effect);
  const isMulti = (l: CrmRecord) => !!phoneOf(l) && (phoneCount.get(phoneOf(l)) ?? 0) > 1;
  const isOut = (l: CrmRecord) => !!covered.size && !!l.data.lead_region && !covered.has(s(l.data.lead_region));
  const isBad = (l: CrmRecord) => !phoneOf(l) || l.data.phone_invalid === true;
  const acquired: [string, number][] = [
    ['Contattati', contacted.length],
    ['Ric. multiple', ls.filter(isMulti).length],
    ['Fuori zona', ls.filter(isOut).length],
    ['Attuali RPO', ls.filter((l) => l.data.do_not_call === true).length],
    ['Non importabili', ls.filter(isBad).length],
    ['In stato N.R.', ls.filter((l) => effectOf(l) === 'Non risponde').length],
    ['In stato D.R.', ls.filter((l) => effectOf(l) === 'Richiamare').length],
    ['Non contattati', ls.length - contacted.length],
  ];
  const idonei = contacted.filter((l) => IDONEI.includes(codeOf(l)));
  const nonIdonei = ls.filter((l) => l.data.lead_status === 'Non qualificato' || codeOf(l) === 'NID');
  const outBars = (list: CrmRecord[], only?: string[]): Bar[] =>
    outcomes.filter((o) => !only || only.includes(s(o.data.code))).map((o) => ({ label: s(o.data.code), value: list.filter((l) => codeOf(l) === s(o.data.code)).length, color: colorOf(s(o.data.code)) }));
  const catBars = (list: CrmRecord[], key: (l: CrmRecord) => string, all: string[]): Bar[] =>
    all.map((k, i) => ({ label: k, value: list.filter((l) => key(l) === k).length, color: SRC_COLORS[i % SRC_COLORS.length] }));

  /* sottoinsieme mostrato in tabella / Excel secondo "Visualizzazione" */
  const viewList = ls.filter((l) => {
    switch (f.view) {
      case 'Web: Contattati': return callsOf.has(l.id);
      case 'Web: Multipli': return isMulti(l);
      case 'Web: Fuori zona': return isOut(l);
      case 'Web: Non importabili': return isBad(l);
      case 'Web: Non contattati': return !callsOf.has(l.id);
      default: return true;
    }
  });
  const days = f.from && f.to ? Math.max(1, Math.round((new Date(f.to).getTime() - new Date(f.from).getTime()) / 86400000) + 1) : 0;
  const mkRow = (label: string, list: CrmRecord[], onClick?: () => void) => {
    const counts = new Map<string, number>();
    const called = list.filter((l) => callsOf.has(l.id));
    for (const l of called) counts.set(codeOf(l), (counts.get(codeOf(l)) ?? 0) + 1);
    const calls = called.flatMap((l) => callsOf.get(l.id) ?? []);
    const secs = calls.reduce((t, c) => t + Number(c.data.duration_sec ?? 0), 0);
    return { label, onClick, total: called.length, counts, avg: calls.length ? hms(secs / calls.length) : '00:00:00' };
  };
  const byDay = new Map<string, CrmRecord[]>();
  for (const l of viewList) byDay.set(dmy(arrival(l)), [...(byDay.get(dmy(arrival(l))) ?? []), l]);
  const tableRows = [
    mkRow(`Tot gg: ${days}`, viewList),
    ...(f.detail ? [...byDay.entries()].sort((a, b) => dkey(a[0]).localeCompare(dkey(b[0]))).map(([k, list]) => mkRow(k, list)) : []),
    ...[...new Set(viewList.map((l) => s(l.data.lead_source) || 'Non indicato'))].sort().map((src) =>
      mkRow(`Fonte: ${src.toUpperCase()}`, viewList.filter((l) => (s(l.data.lead_source) || 'Non indicato') === src), () => { const nf = { ...f, source: [src] }; setDraft(nf); setF(nf); }),
    ),
  ];
  const normal = outcomes.filter((o) => !/nuovo lead/i.test(o.label));
  const fromNew = outcomes.filter((o) => /nuovo lead/i.test(o.label));
  const csv = () =>
    downloadCsv(`report-${mode}.csv`, [['Lead', 'Regione', 'Provincia', 'Fonte', 'Campagna', 'Prodotto', 'Ultimo esito'], ...viewList.map((l) => [l.label, s(l.data.lead_region), s(l.data.lead_province), s(l.data.lead_source), s(l.data.campaign), s(l.data.product_interest), codeOf(l)])]);
  const [dl, setDl] = useState(0);
  useEffect(() => {
    if (dl > 0) csv();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dl]);
  const search = () => {
    setF(draft);
    if (draft.view === 'Excel') setDl((n) => n + 1);
  };
  const reset = () => { setDraft(EMPTY); setF(EMPTY); };
  const toggleCode = (code: string) => {
    const nf = { ...f, code: f.code.includes(code) ? f.code.filter((c) => c !== code) : [...f.code, code] };
    setDraft(nf);
    setF(nf);
  };
  const dayData = count(ls, (l) => dmy(arrival(l))).sort((a, b) => dkey(a[0]).localeCompare(dkey(b[0])));
  return (
    <>
      <div className="cc-scroll no-print">
        <table className="table tc-lf" onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'SUMMARY' && search()}>
          <thead>
            <tr><th>Data</th><th>Tipo lead</th>{mode === 'lead' ? <th>Località</th> : null}<th>Regione</th>{mode === 'regioni' ? <th>Provincia</th> : null}<th>Fonte</th><th>Prodotto di interesse</th><th>Campagna</th><th>Esito delle chiamate</th><th>Visualizzazione</th><th>Azioni</th></tr>
          </thead>
          <tbody>
            <tr>
              <td><label>Da data<input type="date" value={draft.from} onChange={text('from')} /></label><label>A data<input type="date" value={draft.to} onChange={text('to')} /></label></td>
              <td>
                <label>Provenienza<select value={draft.origin} onChange={(e) => set('origin', e.target.value)}><option value="">Tutti</option><option value="mkt">Acquisiti da MKT</option><option value="manual">Inseriti manualmente</option></select></label>
                <label>Contatto<select value={draft.type} onChange={(e) => set('type', e.target.value)}><option value="">Tutti</option><option>B2C</option><option>B2B</option></select></label>
              </td>
              {mode === 'lead' && <td><label>Comune<input placeholder="Città.." value={draft.city} onChange={text('city')} /></label><label>Provincia<input placeholder="Provincia.." value={draft.province} onChange={text('province')} /></label></td>}
              <td><Multi label="Regione" value={draft.region} options={regions} onChange={(v) => setDraft((p) => ({ ...p, region: v, provinces: [] }))} /></td>
              {mode === 'regioni' && <td><Multi label="Provincia" value={draft.provinces} options={Array.from(new Set(d.leads.filter((l) => has(draft.region, l.data.lead_region)).map((l) => s(l.data.lead_province)).filter(Boolean))).sort()} onChange={(v) => set('provinces', v)} /></td>}
              <td><Multi label="Fonte" value={draft.source} options={sources} onChange={(v) => set('source', v)} /></td>
              <td><Multi label="Prodotto di interesse" value={draft.product} options={products} onChange={(v) => set('product', v)} /></td>
              <td><Multi label="Campagna" value={draft.campaign} options={campaigns} onChange={(v) => set('campaign', v)} /></td>
              <td><Multi label="Esito delle chiamate" value={draft.code} options={outcomes.map((o) => s(o.data.code))} onChange={(v) => set('code', v)} /></td>
              <td>
                <label className="inline"><input type="checkbox" checked={draft.detail} onChange={(e) => set('detail', e.target.checked)} /> Dett. giornaliero</label>
                <select aria-label="Visualizzazione" value={draft.view} onChange={(e) => set('view', e.target.value)}>{VIEWS.map((v) => <option key={v}>{v}</option>)}</select>
              </td>
              <td className="tc-lf-act">
                <button type="button" className="primary" onClick={search}>Filtra</button>
                <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={reset}>🗑</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {mode === 'lead' ? (
        <div className="rp-charts">
          <ColorBars title={`Lead acquisiti (${ls.length})`} total={ls.length} bars={acquired.map(([label, value], i) => ({ label, value, color: ACQ_COLORS[i] }))} />
          <ColorBars title={`Lead contattati (${contacted.length})`} total={contacted.length} bars={outBars(contacted)} />
          <ColorBars title={`Lead idonei (${idonei.length})`} total={idonei.length} bars={outBars(idonei, IDONEI)} />
          <ColorBars title="Lead per regione" total={ls.length} bars={catBars(ls, (l) => s(l.data.lead_region), regions).filter((b) => b.value > 0)} action={<Link className="tc-pill" to="/callcenter/report/regioni">Vai a report regione</Link>} />
          <ColorBars title="Fonte del lead" total={ls.length} bars={catBars(ls, (l) => s(l.data.lead_source), sources)} />
          <ColorBars title="Fonte del lead (non idonei)" total={nonIdonei.length} bars={catBars(nonIdonei, (l) => s(l.data.lead_source), sources)} />
          <ColorBars title="Campagne per lead acquisiti" total={ls.length} bars={catBars(ls, (l) => s(l.data.campaign), campaigns)} />
          <ColorBars title="Prodotti di interesse per lead acquisiti" total={ls.length} bars={catBars(ls, (l) => s(l.data.product_interest), products)} />
        </div>
      ) : (
        <>
          <div className="tc-reg-top">
            <ColorBars title={`Lead acquisiti (${ls.length})`} total={ls.length} bars={acquired.map(([label, value], i) => ({ label, value, color: ACQ_COLORS[i] }))} />
            <ColChart title="Lead contattati per provincia" withCount data={count(contacted, (l) => s(l.data.lead_province)).map(([k, v]): [string, number] => [k, v])} />
          </div>
          <div className="tc-reg-3">
            <ColorBars title="Fonte del lead" total={ls.length} bars={catBars(ls, (l) => s(l.data.lead_source), sources)} />
            <ColorBars title="Campagne per lead acquisiti" total={ls.length} bars={catBars(ls, (l) => s(l.data.campaign), campaigns)} />
            <ColorBars title="Prodotti di interesse per lead acquisiti" total={ls.length} bars={catBars(ls, (l) => s(l.data.product_interest), products)} />
          </div>
        </>
      )}
      <ColChart title="Lead acquisiti per giorno" data={dayData} />
      <Tiles outcomes={outcomes} active={new Set(f.code)} onToggle={toggleCode} />
      <section className="cc-box">
        <div className="cc-box-head">
          <h2>{mode === 'lead' ? 'Lead' : 'Lead per regione'}</h2>
          <button type="button" onClick={csv}>Excel (CSV)</button>
        </div>
        <div className="cc-scroll">
          <table className="table rp-matrix tc-mx">
            <thead>
              <tr>
                <th colSpan={3}>Info chiamata</th>
                <th colSpan={normal.length}>Esito chiamata</th>
                <th colSpan={fromNew.length}>Esito chiamata da inserimento lead</th>
              </tr>
              <tr>
                <th />
                <th>Durata media</th>
                <th>Tot. Chiamati</th>
                {[...normal, ...fromNew].map((o) => <th key={o.id} title={o.label} style={{ background: colorOf(s(o.data.code)), color: textOn(colorOf(s(o.data.code))) }}>{s(o.data.code)}</th>)}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r) => (
                <tr key={r.label}>
                  <td className="tc-mx-l">{r.onClick ? <button type="button" className="link" onClick={r.onClick}>{r.label}</button> : r.label}</td>
                  <td>{r.avg}</td>
                  <td>{r.total}</td>
                  {[...normal, ...fromNew].map((o) => {
                    const n = r.counts.get(s(o.data.code)) ?? 0;
                    return <td key={o.id} style={{ background: `${colorOf(s(o.data.code))}${r.onClick ? '26' : '55'}` }}>{n}<div className="muted small">({pct1(n, r.total)})</div></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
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
  const [from, setFrom] = useState(dayKey(addDay(today, -7)));
  const [to, setTo] = useState(dayKey(today));
  const [prov, setProv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function generate() {
    setErr('');
    if (!from || !to || from > to) return setErr('Intervallo di date non valido');
    setBusy(true);
    try {
      const { buildLeadPdf } = await import('./leadPdf');
      const blob = await buildLeadPdf(d, { from, to, provinces: prov });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `report_callcenter_${from.split('-').reverse().join('')}_${to.split('-').reverse().join('')}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Errore nella generazione del PDF');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {err && <div className="error">{err}</div>}
      <table className="table cc-rep">
        <thead><tr><th>Da data</th><th>A data</th><th style={{ textAlign: 'center' }}>Includi dettaglio province</th><th style={{ textAlign: 'center' }}>Azioni</th></tr></thead>
        <tbody>
          <tr>
            <td><input type="date" aria-label="Da data" value={from} onChange={(e) => setFrom(e.target.value)} /></td>
            <td><input type="date" aria-label="A data" value={to} onChange={(e) => setTo(e.target.value)} /></td>
            <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label="Includi dettaglio province" checked={prov} onChange={(e) => setProv(e.target.checked)} /></td>
            <td style={{ textAlign: 'center' }}><button type="button" className="primary" disabled={busy} onClick={generate}>{busy ? 'Generazione…' : 'Genera PDF'}</button></td>
          </tr>
        </tbody>
      </table>
    </>
  );
}
