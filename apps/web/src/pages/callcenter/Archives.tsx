import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api';
import { useSession } from '../../session';
import type { CrmRecord, ListResult } from '../../types';
import { loadAll } from './common';

const s = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Operazione non riuscita');

/** Prima riga dei parametri del call center. */
function useSettings() {
  const [rec, setRec] = useState<CrmRecord | null>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`)
      .then((r) => setRec(r.items[0] ?? null))
      .catch((e) => setError(errText(e)))
      .finally(() => setLoaded(true));
  }, []);
  const save = async (data: Record<string, unknown>) => {
    if (!rec) throw new Error('Parametri non trovati');
    const r = await api<CrmRecord>(`/records/CallSettings/${rec.id}`, { method: 'PATCH', body: { data } });
    setRec(r);
    return r;
  };
  return { rec, error, loaded, save };
}

/* ───────── Archivi di base (indice) ───────── */
const ARCHIVES: { title: string; icon: string; to?: string; module?: string; off?: string }[] = [
  { title: 'Calendario Agenti', icon: '📅', to: '/callcenter/archivi/calendario' },
  { title: 'Customer Care 3cx', icon: '📶', off: 'Richiede il modulo customer care (non ancora attivo).' },
  { title: 'Esclusione Zone', icon: '🚫', off: 'Non ancora disponibile.' },
  { title: 'Messaggistica', icon: '💬', to: '/m/MessageTemplates', module: 'MessageTemplates' },
  { title: 'Modelli Zone', icon: '🗺️', to: '/callcenter/archivi/modelli-zone', module: 'Zones' },
  { title: 'Operatori', icon: '👥', to: '/callcenter/archivi/operatori', module: 'CallOperators' },
  { title: 'Parametri', icon: '⚙️', to: '/callcenter/archivi/parametri', module: 'CallSettings' },
  { title: 'Script Chiamata', icon: '</>', to: '/m/CallScripts', module: 'CallScripts' },
  { title: 'MKT', icon: '➕', off: 'Non ancora disponibile.' },
];

export function ArchivesHub() {
  const { module } = useSession();
  return (
    <div className="cc">
      <h1>Archivi di base</h1>
      <div className="rp-menu">
        {ARCHIVES.map((a) => {
          const off = a.off || (a.module && !module(a.module));
          return off ? (
            <section key={a.title} className="rp-card rp-off" aria-disabled="true">
              <h2>{a.title}</h2>
              <div className="rp-icon" aria-hidden="true">{a.icon}</div>
              <p className="muted small">{a.off ?? 'Modulo non attivo.'}</p>
            </section>
          ) : (
            <section key={a.title} className="rp-card">
              <h2>{a.title}</h2>
              <div className="rp-icon" aria-hidden="true">{a.icon}</div>
              <Link className="primary-link" to={a.to!}>Vai alla pagina</Link>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/* ───────── Modelli zone (visualizzazone.php) ───────── */
export function ZoneModels() {
  const [zones, setZones] = useState<CrmRecord[] | null>(null);
  const [error, setError] = useState('');
  const load = () => loadAll('Zones').then(setZones).catch((e) => setError(errText(e)));
  useEffect(() => void load(), []);
  const remove = async (z: CrmRecord) => {
    if (!window.confirm(`Eliminare il modello zona "${z.label}"?`)) return;
    try {
      await api(`/records/Zones/${z.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <div className="cc">
      <p className="no-print"><Link to="/callcenter/archivi">← Archivi di base</Link></p>
      <div className="cc-box-head">
        <h1>Zone inserite</h1>
        <Link className="primary-link" to="/m/Zones/new">Inserisci un nuovo modello zona</Link>
      </div>
      {error && <div className="error">{error}</div>}
      {!zones && !error && <p className="muted">Caricamento…</p>}
      {zones && (
        <table className="table ar-table">
          <thead><tr><th>Num</th><th>Prefisso outbound</th><th>Descrizione</th><th>Azioni</th></tr></thead>
          <tbody>
            {zones.length === 0 && <tr><td colSpan={4} className="muted">Nessun modello zona.</td></tr>}
            {zones.map((z, i) => (
              <tr key={z.id}>
                <td>{i + 1}</td>
                <td>{s(z.data.outbound_prefix)}</td>
                <td title={s(z.data.description)}>
                  {z.label}
                  {(s(z.data.regions) || s(z.data.provinces)) && <div className="muted small">{[s(z.data.regions), s(z.data.provinces)].filter(Boolean).join(' · ')}</div>}
                </td>
                <td className="ar-act">
                  <Link className="ar-btn ar-edit" to={`/m/Zones/${z.id}/edit`} title="Modifica" aria-label={`Modifica ${z.label}`}>✎</Link>
                  <button type="button" className="ar-btn ar-del" title="Elimina" aria-label={`Elimina ${z.label}`} onClick={() => remove(z)}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ───────── Operatori (staff_report.php) ───────── */
const ASSIGN = ['Tutti i casi', 'Da assegnare', 'Assegnamento personalizzato', 'Zona assegnata'];
const incExc = (inc: unknown, exc: unknown, all: string, none: string) => (
  <>
    <div><u>Incluse:</u> {s(inc) || all}</div>
    <div><u>Escluse:</u> {s(exc) || none}</div>
  </>
);

export function OperatorsList() {
  const [ops, setOps] = useState<CrmRecord[] | null>(null);
  const [error, setError] = useState('');
  const empty = { badge: '', first: '', last: '', assign: ASSIGN[0], zone: '', enabled: '' };
  const [draft, setDraft] = useState(empty);
  const [f, setF] = useState(empty);
  const load = () => loadAll('CallOperators').then(setOps).catch((e) => setError(errText(e)));
  useEffect(() => void load(), []);
  const split = (o: CrmRecord) => {
    const parts = o.label.trim().split(/\s+/);
    return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
  };
  const hasCustom = (o: CrmRecord) => ['included_regions', 'excluded_regions', 'included_sources', 'excluded_sources', 'included_products', 'excluded_products', 'included_campaigns', 'excluded_campaigns'].some((k) => s(o.data[k]));
  const assignOf = (o: CrmRecord) => (o.data.zone_id ? 'Zona assegnata' : hasCustom(o) ? 'Assegnamento personalizzato' : 'Da assegnare');
  const zoneName = (o: CrmRecord) => o.refs?.records[s(o.data.zone_id)]?.label ?? '';
  const zoneOptions = useMemo(() => Array.from(new Set((ops ?? []).map(zoneName).filter(Boolean))).sort(), [ops]);
  const rows = (ops ?? []).filter((o) => {
    const n = split(o);
    if (f.badge && !s(o.data.badge).toLowerCase().includes(f.badge.toLowerCase())) return false;
    if (f.first && !n.first.toLowerCase().includes(f.first.toLowerCase())) return false;
    if (f.last && !n.last.toLowerCase().includes(f.last.toLowerCase())) return false;
    if (f.assign !== ASSIGN[0] && assignOf(o) !== f.assign) return false;
    if (f.zone && zoneName(o) !== f.zone) return false;
    if (f.enabled === 'si' && o.data.enabled === false) return false;
    if (f.enabled === 'no' && o.data.enabled !== false) return false;
    return true;
  });
  const toggle = async (o: CrmRecord) => {
    try {
      await api(`/records/CallOperators/${o.id}`, { method: 'PATCH', body: { data: { enabled: o.data.enabled === false } } });
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setDraft((p) => ({ ...p, [k]: e.target.value }));
  const search = () => setF(draft);
  return (
    <div className="cc">
      <p className="no-print"><Link to="/callcenter/archivi">← Archivi di base</Link></p>
      <h1>Lista degli operatori Call Center</h1>
      {error && <div className="error">{error}</div>}
      {!ops && !error && <p className="muted">Caricamento…</p>}
      {ops && (
        <div className="cc-scroll">
          <table className="table ar-table ar-ops" onKeyDown={(e) => e.key === 'Enter' && search()}>
            <thead>
              <tr><th>Codice badge</th><th>Nome</th><th>Cognome</th><th>Zona Call Center</th><th>Zone</th><th>Fonti</th><th>Prod. d’interesse</th><th>Campagne</th><th>Abilitato</th><th>Azioni</th></tr>
              <tr className="ar-filter">
                <th><input placeholder="Codice badge" value={draft.badge} onChange={set('badge')} aria-label="Codice badge" /></th>
                <th><input placeholder="Nome" value={draft.first} onChange={set('first')} aria-label="Nome" /></th>
                <th><input placeholder="Cognome" value={draft.last} onChange={set('last')} aria-label="Cognome" /></th>
                <th><select value={draft.assign} onChange={set('assign')} aria-label="Zona call center">{ASSIGN.map((a) => <option key={a}>{a}</option>)}</select></th>
                <th><select value={draft.zone} onChange={set('zone')} aria-label="Zone"><option value="">Tutte</option>{zoneOptions.map((z) => <option key={z}>{z}</option>)}</select></th>
                <th /><th /><th />
                <th><select value={draft.enabled} onChange={set('enabled')} aria-label="Abilitato"><option value="">Tutti i casi</option><option value="si">Abilitati</option><option value="no">Non abilitati</option></select></th>
                <th><button type="button" className="primary" onClick={search}>Cerca</button> <button type="button" className="cc-reset" aria-label="Azzera filtri" title="Azzera filtri" onClick={() => { setDraft(empty); setF(empty); }}>🗑</button></th>
              </tr>
            </thead>
            <tbody>
              <tr className="ar-group"><td colSpan={10}>Operatori call center</td></tr>
              {rows.length === 0 && <tr><td colSpan={10} className="muted">Nessun operatore.</td></tr>}
              {rows.map((o) => {
                const n = split(o);
                const a = assignOf(o);
                const on = o.data.enabled !== false;
                return (
                  <tr key={o.id}>
                    <td>{s(o.data.badge)}</td>
                    <td>{n.first}</td>
                    <td>{n.last}</td>
                    <td className={a === 'Zona assegnata' ? 'ar-ok' : 'muted'}>{a}</td>
                    <td>
                      {zoneName(o) || <span className="muted">—</span>}
                      {(s(o.data.included_regions) || s(o.data.excluded_regions)) && <div className="small">{incExc(o.data.included_regions, o.data.excluded_regions, 'Tutte', 'Nessuna')}</div>}
                    </td>
                    <td className="small">{incExc(o.data.included_sources, o.data.excluded_sources, 'Tutte', 'Nessuna')}</td>
                    <td className="small">{incExc(o.data.included_products, o.data.excluded_products, 'Tutti', 'Nessuno')}</td>
                    <td className="small">{incExc(o.data.included_campaigns, o.data.excluded_campaigns, 'Tutte', 'Nessuna')}</td>
                    <td>
                      <button type="button" className={`ar-flag ${on ? 'ok' : 'ko'}`} onClick={() => toggle(o)} title="Clic per cambiare" aria-label={`${o.label}: ${on ? 'abilitato' : 'non abilitato'}`}>
                        {on ? 'Abilitato' : 'Non abilitato'} <span aria-hidden>{on ? '✓' : '✗'}</span>
                      </button>
                    </td>
                    <td className="ar-act"><Link className="ar-btn" to={`/m/CallOperators/${o.id}/edit`} title="Modifica operatore" aria-label={`Modifica ${o.label}`}>👤</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ───────── Parametri (parametri.php) ───────── */
const WEEK = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
const SHORT = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
type Turn = [string, string];
type Grid = Turn[][]; // [giorno][turno]
const DEFAULT_GRID: Grid = WEEK.map((_, d) => (d < 5 ? [['09:00', '13:00'], ['14:00', '18:00']] : d === 5 ? [['09:00', '13:00'], ['', '']] : [['', ''], ['', '']]));
const parseGrid = (v: unknown): Grid => {
  try {
    const g = JSON.parse(String(v));
    if (Array.isArray(g) && g.length === 7) return g as Grid;
  } catch {
    /* default */
  }
  return DEFAULT_GRID;
};
const gridText = (g: Grid) =>
  g.map((turns, d) => {
    const t = turns.filter(([a, b]) => a && b).map(([a, b]) => `${a}-${b}`);
    return t.length ? `${SHORT[d]} ${t.join(' e ')}` : '';
  }).filter(Boolean).join('; ');

export function CallParams() {
  const { rec, error, loaded, save } = useSettings();
  const [grid, setGrid] = useState<Grid>(DEFAULT_GRID);
  const [f, setF] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!rec) return;
    setGrid(parseGrid(rec.data.shift_grid));
    const pick = (k: string, d = '') => s(rec.data[k] ?? d);
    setF({ outbound_prefix: pick('outbound_prefix'), hot_lead_days: pick('hot_lead_days', '3'), no_answer_days: pick('no_answer_days', '0'), no_answer_hours: pick('no_answer_hours', '1'), script: pick('script'), rpo_check_days: pick('rpo_check_days', '0'), rpo_lead_days: pick('rpo_lead_days', '0') });
  }, [rec]);
  const can = rec?.permissions?.edit !== false;
  const num = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const setTime = (d: number, t: number, i: 0 | 1, v: string) => setGrid((g) => g.map((turns, di) => (di === d ? turns.map((x, ti) => (ti === t ? (i === 0 ? [v, x[1]] : [x[0], v]) : x) as Turn) : turns)));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      await save({
        outbound_prefix: f.outbound_prefix,
        hot_lead_days: Number(f.hot_lead_days) || 0,
        no_answer_days: Number(f.no_answer_days) || 0,
        no_answer_hours: Number(f.no_answer_hours) || 0,
        script: f.script,
        rpo_check_days: Number(f.rpo_check_days) || 0,
        rpo_lead_days: Number(f.rpo_lead_days) || 0,
        shift_grid: JSON.stringify(grid),
        shifts: gridText(grid),
      });
      setMsg('Parametri salvati.');
    } catch (x) {
      setErr(errText(x));
    }
  };
  return (
    <div className="cc">
      <p className="no-print"><Link to="/callcenter/archivi">← Archivi di base</Link></p>
      <h1>Modifica parametri generali Call Center</h1>
      {(error || err) && <div className="error">{error || err}</div>}
      {loaded && !rec && !error && <p className="muted">Parametri non trovati.</p>}
      {rec && (
        <form onSubmit={submit}>
          <fieldset disabled={!can} className="ar-form">
            <table className="table ar-params">
              <tbody>
                <tr className="ar-sec"><th colSpan={8}>Impostazioni: orario call center</th></tr>
                <tr className="ar-days"><th>Turno</th>{WEEK.map((d) => <th key={d}>{d}</th>)}</tr>
                {[0, 1].map((t) => (
                  <tr key={t}>
                    <th>Turno {t + 1}</th>
                    {WEEK.map((_, d) => (
                      <td key={d}>
                        <label className="ar-time">Dalle:<input type="time" value={grid[d][t][0]} onChange={(e) => setTime(d, t, 0, e.target.value)} aria-label={`${WEEK[d]} turno ${t + 1} dalle`} /></label>
                        <label className="ar-time">Alle:<input type="time" value={grid[d][t][1]} onChange={(e) => setTime(d, t, 1, e.target.value)} aria-label={`${WEEK[d]} turno ${t + 1} alle`} /></label>
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="ar-sec"><th colSpan={8}>Chiamate</th></tr>
                <tr><th>Prefisso outbound</th><td colSpan={7}><input value={f.outbound_prefix ?? ''} onChange={num('outbound_prefix')} placeholder="Prefisso outbound.." /></td></tr>
                <tr className="ar-sec"><th colSpan={8}>Impostazioni: Lead</th></tr>
                <tr><th>Lead caldo</th><td colSpan={7}><span className="ar-unit"><input type="number" min={0} value={f.hot_lead_days ?? ''} onChange={num('hot_lead_days')} /><i>Giorni</i></span></td></tr>
                <tr className="ar-sec"><th colSpan={8}>Impostazioni: esiti</th></tr>
                <tr>
                  <th>Richiamare con esito “Non risponde” dopo</th>
                  <td colSpan={7}>
                    <span className="ar-unit"><input type="number" min={0} value={f.no_answer_days ?? ''} onChange={num('no_answer_days')} /><i>Giorni</i></span>
                    <span className="ar-unit"><input type="number" min={0} value={f.no_answer_hours ?? ''} onChange={num('no_answer_hours')} /><i>ore</i></span>
                  </td>
                </tr>
                <tr className="ar-sec"><th colSpan={8}>Script chiamata</th></tr>
                <tr><th>Testo base</th><td colSpan={7}><textarea rows={5} value={f.script ?? ''} onChange={num('script')} aria-label="Testo base dello script" /><div className="muted small">{(f.script ?? '').trim().split(/\s+/).filter(Boolean).length} parole</div></td></tr>
                <tr className="ar-sec"><th colSpan={8}>RPO - Registro pubblico delle opposizioni</th></tr>
                <tr>
                  <th>Controlla contatto ogni</th>
                  <td colSpan={7}><span className="ar-unit"><input type="number" min={0} value={f.rpo_check_days ?? ''} onChange={num('rpo_check_days')} /><i>giorni</i></span><div className="muted small">Indica dopo quanti giorni un contatto deve essere sottoposto al controllo RPO, imposta a 0 per non controllare mai.</div></td>
                </tr>
                <tr>
                  <th>Contattare lead entro</th>
                  <td colSpan={7}><span className="ar-unit"><input type="number" min={0} value={f.rpo_lead_days ?? ''} onChange={num('rpo_lead_days')} /><i>giorni</i></span><div className="muted small">Indica entro quanti giorni un lead può essere contattato dal giorno in cui fa richiesta nonostante sia iscritto al RPO.</div></td>
                </tr>
              </tbody>
            </table>
          </fieldset>
          <div className="ar-save">
            <button type="submit" className="primary" disabled={!can}>Salva</button>
            {!can && <span className="muted small"> Non hai il permesso di modificare i parametri.</span>}
            {msg && <span className="ar-ok" role="status"> {msg}</span>}
          </div>
        </form>
      )}
    </div>
  );
}

/* ───────── Impostazioni calendario (impostazioni_calendario.php) ───────── */
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
type Acl = { exclude: Record<string, string[]>; readonly: string[] };

export function CalendarSettings() {
  const { rec, error, loaded, save } = useSettings();
  const [agents, setAgents] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [minSlot, setMinSlot] = useState('60');
  const [bookFrom, setBookFrom] = useState('0');
  const [acl, setAcl] = useState<Acl>({ exclude: {}, readonly: [] });
  const [agentEdit, setAgentEdit] = useState<Record<string, { max: string; ro: boolean }>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    loadAll('Agents').then(setAgents).catch(() => setAgents([]));
    api<{ id: string; name: string }[]>('/users').then(setUsers).catch(() => setUsers([]));
  }, []);
  useEffect(() => {
    if (!rec) return;
    setHidden(new Set(s(rec.data.agenda_hidden_days ?? 'Dom').split(',').map((x) => x.trim().slice(0, 3).toLowerCase()).filter(Boolean)));
    setSel(new Set([Number(rec.data.agenda_start_hour ?? 8) * 60, Number(rec.data.agenda_end_hour ?? 20) * 60]));
    setMinSlot(s(rec.data.agenda_min_slot_minutes ?? 60));
    setBookFrom(s(rec.data.agenda_book_from_days ?? 0));
    try {
      const a = JSON.parse(s(rec.data.calendar_acl) || '{}');
      setAcl({ exclude: a.exclude ?? {}, readonly: a.readonly ?? [] });
    } catch {
      setAcl({ exclude: {}, readonly: [] });
    }
  }, [rec]);
  useEffect(() => {
    setAgentEdit(Object.fromEntries(agents.map((a) => [a.id, { max: s(a.data.max_daily_appointments ?? 0), ro: a.data.agenda_read_only === true }])));
  }, [agents]);
  const can = rec?.permissions?.edit !== false;
  const picked = [...sel].sort((a, b) => a - b);
  const first = picked[0];
  const last = picked[picked.length - 1];
  const toggleTime = (m: number) => setSel((p) => { const n = new Set(p); n.has(m) ? n.delete(m) : n.add(m); return n; });
  const toggleHidden = (d: string) => setHidden((p) => { const n = new Set(p); n.has(d) ? n.delete(d) : n.add(d); return n; });
  const toggleExclude = (u: string, a: string) =>
    setAcl((p) => {
      const cur = p.exclude[u] ?? [];
      return { ...p, exclude: { ...p.exclude, [u]: cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a] } };
    });
  const toggleRo = (u: string) => setAcl((p) => ({ ...p, readonly: p.readonly.includes(u) ? p.readonly.filter((x) => x !== u) : [...p.readonly, u] }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    if (picked.length < 2) return setErr('Seleziona almeno due orari: il primo è l’inizio e l’ultimo la fine della giornata.');
    const startH = Math.floor(first / 60);
    const endH = Math.ceil(last / 60);
    if (endH <= startH) return setErr('L’orario di fine deve essere successivo a quello di inizio.');
    try {
      await save({
        agenda_hidden_days: SHORT.filter((d) => hidden.has(d.toLowerCase())).join(', '),
        agenda_start_hour: startH,
        agenda_end_hour: endH,
        agenda_min_slot_minutes: Number(minSlot) || 0,
        agenda_book_from_days: Number(bookFrom) || 0,
        calendar_acl: JSON.stringify({ exclude: Object.fromEntries(Object.entries(acl.exclude).filter(([, v]) => v.length)), readonly: acl.readonly }),
      });
      for (const a of agents) {
        const e2 = agentEdit[a.id];
        if (!e2) continue;
        const max = Number(e2.max) || 0;
        if (max !== (Number(a.data.max_daily_appointments) || 0) || e2.ro !== (a.data.agenda_read_only === true))
          await api(`/records/Agents/${a.id}`, { method: 'PATCH', body: { data: { max_daily_appointments: max, agenda_read_only: e2.ro } } });
      }
      setAgents(await loadAll('Agents'));
      setMsg('Impostazioni salvate.');
    } catch (x) {
      setErr(errText(x));
    }
  };
  return (
    <div className="cc">
      <p className="no-print"><Link to="/callcenter/archivi">← Archivi di base</Link></p>
      <h1>Impostazioni calendario</h1>
      {(error || err) && <div className="error">{error || err}</div>}
      {loaded && !rec && !error && <p className="muted">Parametri non trovati.</p>}
      {rec && (
        <form onSubmit={submit}>
          <fieldset disabled={!can} className="ar-form">
            <table className="table ar-params">
              <tbody>
                <tr>
                  <th>Nascondi giorni della settimana</th>
                  <td>{WEEK.map((d, i) => (
                    <label key={d} className="inline ar-chk"><input type="checkbox" checked={hidden.has(SHORT[i].toLowerCase())} onChange={() => toggleHidden(SHORT[i].toLowerCase())} /> {d}</label>
                  ))}</td>
                </tr>
                <tr>
                  <th>Orari da visualizzare</th>
                  <td>
                    <div className="ar-tgrid" role="group" aria-label="Orari da visualizzare">
                      {Array.from({ length: 144 }, (_, i) => i * 10).map((m) => {
                        const on = sel.has(m);
                        const inside = picked.length > 1 && m > first && m < last;
                        return <button key={m} type="button" className={`ar-t${on ? ' on' : ''}${inside ? ' in' : ''}`} aria-pressed={on} onClick={() => toggleTime(m)}>{hm(m)}</button>;
                      })}
                    </div>
                    <div className="muted small">Il primo orario selezionato è l’inizio e l’ultimo è considerato come ora di fine giornata. Il calendario mostra ore intere{picked.length > 1 ? `: ${hm(Math.floor(first / 60) * 60)} – ${hm(Math.ceil(last / 60) * 60)}` : ''}.</div>
                  </td>
                </tr>
                <tr>
                  <th>Escludi calendario agente ad utente</th>
                  <td>
                    <div className="cc-scroll">
                      <table className="table ar-mx">
                        <thead><tr><th>Utente</th>{agents.map((a) => <th key={a.id}>Agente: {a.label}</th>)}</tr></thead>
                        <tbody>
                          {users.map((u) => (
                            <tr key={u.id}>
                              <td>{u.name}</td>
                              {agents.map((a) => <td key={a.id}><input type="checkbox" checked={(acl.exclude[u.id] ?? []).includes(a.id)} onChange={() => toggleExclude(u.id, a.id)} aria-label={`Escludi ${a.label} per ${u.name}`} /></td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </td>
                </tr>
                <tr>
                  <th>Calendario solo in lettura ad utente</th>
                  <td>
                    <table className="table ar-mx">
                      <thead><tr><th>Utente</th><th>Solo in lettura</th></tr></thead>
                      <tbody>{users.map((u) => <tr key={u.id}><td>{u.name}</td><td><input type="checkbox" checked={acl.readonly.includes(u.id)} onChange={() => toggleRo(u.id)} aria-label={`Solo lettura per ${u.name}`} /></td></tr>)}</tbody>
                    </table>
                    <div className="muted small">Le esclusioni e la sola lettura valgono nella pagina Calendario agenti di ogni utente.</div>
                  </td>
                </tr>
                <tr>
                  <th>Automatismi chiamata operatore</th>
                  <td>
                    <label className="ar-row">Prenota a partire dai successivi <span className="ar-unit"><input type="number" min={0} value={bookFrom} onChange={(e) => setBookFrom(e.target.value)} /><i>Giorni</i></span></label>
                    <label className="ar-row">Durata minima slot <span className="ar-unit"><input type="number" min={0} step={5} value={minSlot} onChange={(e) => setMinSlot(e.target.value)} /><i>Minuti</i></span></label>
                  </td>
                </tr>
                <tr>
                  <th>Appuntamenti massimi giornalieri per agente</th>
                  <td>
                    <table className="table ar-mx">
                      <thead><tr><th>Agente</th><th>Max al giorno (0 = nessun limite)</th><th>Agenda in sola lettura</th></tr></thead>
                      <tbody>
                        {agents.map((a) => (
                          <tr key={a.id}>
                            <td>{a.label}</td>
                            <td><input type="number" min={0} value={agentEdit[a.id]?.max ?? ''} onChange={(e) => setAgentEdit((p) => ({ ...p, [a.id]: { ...p[a.id], max: e.target.value } }))} aria-label={`Massimo giornaliero ${a.label}`} /></td>
                            <td><input type="checkbox" checked={agentEdit[a.id]?.ro ?? false} onChange={(e) => setAgentEdit((p) => ({ ...p, [a.id]: { ...p[a.id], ro: e.target.checked } }))} aria-label={`Sola lettura ${a.label}`} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td>
                </tr>
              </tbody>
            </table>
          </fieldset>
          <div className="ar-save">
            <button type="submit" className="primary" disabled={!can}>Salva</button>
            {!can && <span className="muted small"> Non hai il permesso di modificare le impostazioni.</span>}
            {msg && <span className="ar-ok" role="status"> {msg}</span>}
          </div>
        </form>
      )}
    </div>
  );
}
