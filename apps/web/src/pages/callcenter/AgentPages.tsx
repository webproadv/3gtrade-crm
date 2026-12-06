import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, qs } from '../../api';
import type { CrmRecord, ListResult } from '../../types';
import { useSession } from '../../session';
import { dayKey, downloadCsv, loadAll } from './common';

const DAYS = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const hhmm = (v: unknown) => new Date(String(v)).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const startOfWeek = (d: Date) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

function useAgenda() {
  const { me, module } = useSession();
  const isTnc = !!module('Calls'); // centralino, manager, amministratore: vedono e prenotano tutte le agende
  const [zones, setZones] = useState<CrmRecord[]>([]);
  const [agents, setAgents] = useState<CrmRecord[]>([]);
  const [slots, setSlots] = useState<CrmRecord[]>([]);
  const [settings, setSettings] = useState<CrmRecord | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    const [a, s, c] = await Promise.all([
      loadAll('Agents'),
      loadAll('AgentSlots'),
      api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`).catch(() => ({ items: [] }) as unknown as ListResult),
    ]);
    setAgents(a.filter((x) => x.data.active !== false && (isTnc || x.data.user_id === me?.id)));
    setZones(await loadAll('Zones').catch(() => []));
    setSlots(s);
    setSettings(c.items[0] ?? null);
  }, [isTnc, me?.id]);
  useEffect(() => {
    reload().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [reload]);
  const hidden = useMemo(
    () => new Set(String(settings?.data.agenda_hidden_days ?? 'Dom').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),
    [settings],
  );
  return { agents, slots: slots.filter((x) => isTnc || agents.some((a) => a.id === x.data.agent_id)), settings, hidden, zones, isTnc, error, reload, setError };
}

const typeClass = (s: CrmRecord) =>
  s.data.slot_type === 'Personale' ? 'ag-personal' : s.data.slot_type === 'Trasferta' ? 'ag-trasferta' : s.data.slot_type === 'Affiancamento' ? (s.data.pairing_open ? 'ag-aff-open' : 'ag-aff-closed') : 'ag-app';

function SlotForm({ agents, settings, onSaved, isTnc }: { agents: CrmRecord[]; settings: CrmRecord | null; onSaved: () => void; isTnc: boolean }) {
  const first = isTnc ? 'Appuntamento' : 'Personale';
  const [f, setF] = useState<Record<string, string>>({ slot_type: first, ...(!isTnc && agents[0] ? { agent_id: agents[0].id } : {}) });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: string) => (e: { target: { value: string; type?: string; checked?: boolean } }) =>
    setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '') : e.target.value }));
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);

  async function save() {
    setError('');
    setErrors({});
    const minMin = Number(settings?.data.agenda_min_slot_minutes ?? 0);
    const fromDays = Number(settings?.data.agenda_book_from_days ?? 0);
    const local: Record<string, string> = {};
    if (f.start && f.end && f.slot_type === 'Appuntamento' && (new Date(f.end).getTime() - new Date(f.start).getTime()) / 60000 < minMin)
      local.end = `durata minima ${minMin} minuti`;
    if (f.start && f.slot_type === 'Appuntamento' && new Date(f.start).getTime() < Date.now() + fromDays * 86400000)
      local.start = fromDays ? `prenotabile da ${fromDays} giorni da oggi` : 'data nel passato';
    if (Object.keys(local).length) return setErrors(local);
    const data: Record<string, unknown> = {
      subject: f.subject || `${f.slot_type}`,
      agent_id: f.agent_id,
      slot_type: f.slot_type,
      start: f.start ? new Date(f.start).toISOString() : undefined,
      end: f.end ? new Date(f.end).toISOString() : undefined,
      city: f.city || undefined,
      pairing_open: f.slot_type === 'Affiancamento' ? !!f.pairing_open : undefined,
      notes: f.notes || undefined,
    };
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    try {
      await api('/records/AgentSlots', { method: 'POST', body: { data } });
      setF({ slot_type: first, ...(!isTnc && agents[0] ? { agent_id: agents[0].id } : {}) });
      onSaved();
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }
  return (
    <fieldset className="cc-filters">
      <legend>{isTnc ? 'Nuovo impegno / presa appuntamento' : 'Nuovo slot personale (il centralino non potrà prenotarvi)'}</legend>
      <label>Agente
        <select value={f.agent_id ?? ''} onChange={set('agent_id')}>
          <option value="">Seleziona..</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        {err('agent_id')}
      </label>
      <label>Tipo
        <select value={f.slot_type} onChange={set('slot_type')} disabled={!isTnc}>
          {(isTnc ? ['Appuntamento', 'Trasferta', 'Affiancamento', 'Personale'] : ['Personale']).map((t) => <option key={t}>{t}</option>)}
        </select>
      </label>
      <label>Oggetto<input value={f.subject ?? ''} onChange={set('subject')} /></label>
      <label>Inizio<input type="datetime-local" value={f.start ?? ''} onChange={set('start')} />{err('start')}</label>
      <label>Fine<input type="datetime-local" value={f.end ?? ''} onChange={set('end')} />{err('end')}</label>
      <label>Città<input value={f.city ?? ''} onChange={set('city')} /></label>
      {f.slot_type === 'Affiancamento' && (
        <label className="inline"><input type="checkbox" checked={!!f.pairing_open} onChange={set('pairing_open')} /> Aperto ad altri</label>
      )}
      <label>Note<input value={f.notes ?? ''} onChange={set('notes')} /></label>
      <button className="primary" type="button" onClick={save}>Inserisci</button>
      {error && <div className="error">{error}</div>}
    </fieldset>
  );
}

/** Calendario agenti: Mese / Settimana / Giorno / Lista, per agente. */
export function AgentCalendar() {
  const { agents, slots, settings, hidden, error, reload, isTnc } = useAgenda();
  const [agent, setAgent] = useState('');
  const [view, setView] = useState<'mese' | 'settimana' | 'giorno' | 'lista'>('settimana');
  const [cursor, setCursor] = useState(new Date());
  const [q, setQ] = useState('');
  const startH = Number(settings?.data.agenda_start_hour ?? 8);
  const endH = Number(settings?.data.agenda_end_hour ?? 20);

  const visible = slots
    .filter((s) => (!agent || s.data.agent_id === agent) && (!q || `${s.label} ${s.data.city ?? ''} ${s.data.notes ?? ''}`.toLowerCase().includes(q.toLowerCase())))
    .filter((s) => {
      const h = new Date(String(s.data.start)).getHours();
      return view === 'lista' || view === 'mese' || (h >= startH && h <= endH);
    })
    .sort((a, b) => String(a.data.start).localeCompare(String(b.data.start)));
  const agentName = (id: unknown) => agents.find((a) => a.id === id)?.label ?? '';
  const forDay = (d: Date) => visible.filter((s) => dayKey(new Date(String(s.data.start))) === dayKey(d) || new Date(String(s.data.start)).toDateString() === d.toDateString());
  const shift = (n: number) => setCursor((c) => (view === 'mese' ? new Date(c.getFullYear(), c.getMonth() + n, 1) : addDays(c, view === 'giorno' ? n : 7 * n)));
  const dayHidden = (d: Date) => hidden.has(DAYS[d.getDay()].toLowerCase());
  const chip = (s: CrmRecord) => (
    <div key={s.id} className={`ag-chip ${typeClass(s)}`} title={String(s.data.notes ?? '')}>
      {hhmm(s.data.start)}-{hhmm(s.data.end)} {s.data.slot_type === 'Personale' ? 'Personale (non prenotabile)' : s.label}
      {!agent && ` · ${agentName(s.data.agent_id)}`}
      {s.data.city ? ` (${s.data.city})` : ''}
    </div>
  );

  const days = (() => {
    if (view === 'giorno') return [cursor];
    if (view === 'settimana') return Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i));
    if (view === 'mese') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const start = startOfWeek(first);
      return Array.from({ length: 42 }, (_, i) => addDays(start, i));
    }
    return [];
  })().filter((d) => view === 'mese' || !dayHidden(d));

  return (
    <div className="cc">
      <h1>{isTnc ? 'Calendario agenti' : 'La mia agenda'}</h1>
      {error && <div className="error">{error}</div>}
      <div className="ag-toolbar">
        <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agente">
          <option value="">Tutti gli agenti</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        {(['mese', 'settimana', 'giorno', 'lista'] as const).map((v) => (
          <button key={v} type="button" className={view === v ? 'primary' : ''} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
        ))}
        <button type="button" onClick={() => shift(-1)}>‹</button>
        <button type="button" onClick={() => setCursor(new Date())}>Oggi</button>
        <button type="button" onClick={() => shift(1)}>›</button>
        <input placeholder="Cerca" value={q} onChange={(e) => setQ(e.target.value)} />
        <b>{cursor.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })}</b>
      </div>
      {view === 'lista' ? (
        <table className="table">
          <thead><tr><th>Quando</th><th>Agente</th><th>Tipo</th><th>Oggetto</th><th>Città</th></tr></thead>
          <tbody>
            {visible.length === 0 && <tr><td colSpan={5} className="muted">Nessun impegno.</td></tr>}
            {visible.map((s) => (
              <tr key={s.id}>
                <td>{new Date(String(s.data.start)).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td>{agentName(s.data.agent_id)}</td>
                <td>{String(s.data.slot_type)}{s.data.slot_type === 'Affiancamento' ? (s.data.pairing_open ? ' (aperto)' : ' (chiuso)') : ''}</td>
                <td>{s.label}</td>
                <td>{String(s.data.city ?? '')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className={`ag-grid ag-${view}`} style={{ gridTemplateColumns: `repeat(${view === 'giorno' ? 1 : view === 'mese' ? 7 : Math.max(1, days.length)}, 1fr)` }}>
          {days.map((d) => (
            <div key={d.toISOString()} className={`ag-day${d.toDateString() === new Date().toDateString() ? ' today' : ''}${view === 'mese' && d.getMonth() !== cursor.getMonth() ? ' other' : ''}`}>
              <div className="ag-day-head">{DAYS[d.getDay()]} {d.getDate()}</div>
              {forDay(d).map(chip)}
            </div>
          ))}
        </div>
      )}
      <SlotForm agents={agents} settings={settings} onSaved={reload} isTnc={isTnc} />
    </div>
  );
}

/** Lavagna: matrice settimanale agenti × giorni, con orario di lavoro, appuntamenti, trasferte e affiancamenti. */
export function AgentBoard() {
  const { agents, slots, settings, hidden, zones, isTnc, error, reload } = useAgenda();
  const [week, setWeek] = useState(startOfWeek(new Date()));
  const [type, setType] = useState('');
  const [city, setCity] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);

  useEffect(() => {
    const t = setInterval(() => void reload().catch(() => undefined), 60000); // aggiornamento automatico
    return () => clearInterval(t);
  }, [reload]);

  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i)).filter((d) => !hidden.has(DAYS[d.getDay()].toLowerCase()));
  const cell = (agentId: string, d: Date) =>
    slots
      .filter((s) => s.data.agent_id === agentId && new Date(String(s.data.start)).toDateString() === d.toDateString())
      .filter((s) => (!type || s.data.slot_type === type) && (!city || String(s.data.city ?? '').toLowerCase().includes(city.toLowerCase())))
      .filter((s) => !onlyOpen || (s.data.slot_type === 'Affiancamento' && s.data.pairing_open))
      .sort((a, b) => String(a.data.start).localeCompare(String(b.data.start)));

  return (
    <div className="cc">
      <h1>Lavagna agenti</h1>
      {error && <div className="error">{error}</div>}
      <div className="ag-toolbar">
        <button type="button" onClick={() => setWeek(addDays(week, -7))}>‹ Settimana</button>
        <button type="button" onClick={() => setWeek(startOfWeek(new Date()))}>Questa settimana</button>
        <button type="button" onClick={() => setWeek(addDays(week, 7))}>Settimana ›</button>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Tipo">
          <option value="">Tutti i tipi</option><option>Appuntamento</option><option>Trasferta</option><option>Affiancamento</option>
        </select>
        <input placeholder="Città" value={city} onChange={(e) => setCity(e.target.value)} />
        <label className="inline"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Solo affiancamenti aperti</label>
        <span className="muted small">Aggiornamento automatico ogni minuto</span>
      </div>
      <table className="table ag-board">
        <thead>
          <tr><th>Agente</th>{days.map((d) => <th key={d.toISOString()}>{DAYS[d.getDay()]} {d.getDate()}/{d.getMonth() + 1}</th>)}</tr>
        </thead>
        <tbody>
          {agents.length === 0 && <tr><td colSpan={days.length + 1} className="muted">Nessun agente: aggiungili da Archivi → Agenti.</td></tr>}
          {agents.map((a) => (
            <tr key={a.id}>
              <th scope="row">
                {a.label}
                <ul className="ag-specs">
                  <li>Orario {String(a.data.work_start ?? '09:00')}-{String(a.data.work_end ?? '18:00')}</li>
                  <li>Max appuntamenti/giorno: {Number(a.data.max_daily_appointments) || 'nessun limite'}</li>
                  <li>Zona: {zones.find((z) => z.id === a.data.zone_id)?.label ?? '—'}</li>
                  <li>Regioni: {((a.data.regions as string[]) ?? []).join(', ') || 'tutte'}</li>
                  <li>Parte da: {String(a.data.start_city ?? '—')}</li>
                  {a.data.agenda_read_only === true && <li className="error">Agenda in sola lettura</li>}
                  {a.data.notes ? <li>Note: {String(a.data.notes)}</li> : null}
                </ul>
              </th>
              {days.map((d) => (
                <td key={d.toISOString()}>
                  {cell(a.id, d).map((s) => (
                    <div key={s.id} className={`ag-chip ${typeClass(s)}`}>
                      {hhmm(s.data.start)}-{hhmm(s.data.end)} {s.data.slot_type === 'Appuntamento' ? s.label : s.data.slot_type === 'Personale' ? 'Personale · non prenotabile' : String(s.data.slot_type)}
                      {s.data.slot_type === 'Affiancamento' ? (s.data.pairing_open ? ' · aperto' : ' · chiuso') : ''}
                      {s.data.city ? ` (${s.data.city})` : ''}
                    </div>
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Regole di presa appuntamento (valgono per tutti gli agenti): durata minima {String(settings?.data.agenda_min_slot_minutes ?? 60)} min, prenotabile da {String(settings?.data.agenda_book_from_days ?? 0)} giorni,
        giorni nascosti: {String(settings?.data.agenda_hidden_days ?? 'Dom')}. Non si prenota fuori dall’orario dell’agente, oltre il suo limite giornaliero, fuori dalle sue regioni, sopra altri impegni o sugli slot personali.
      </p>
      <p className="muted small">Legenda: verde = appuntamento, arancio = trasferta, azzurro = affiancamento aperto, grigio = affiancamento chiuso, rigato = slot personale del consulente (non prenotabile).</p>
      {isTnc && <SlotForm agents={agents} settings={settings} onSaved={reload} isTnc={isTnc} />}
    </div>
  );
}

/** Report lavagna: affiancamenti e trasferte per agente in un intervallo di date. */
export function BoardReport() {
  const { agents, slots, error } = useAgenda();
  const [from, setFrom] = useState(dayKey(addDays(new Date(), -30)));
  const [to, setTo] = useState(dayKey(addDays(new Date(), 30)));
  const inRange = slots.filter((s) => {
    const d = dayKey(new Date(String(s.data.start)));
    return d >= from && d <= to;
  });
  const lines = agents.map((a) => {
    const mine = inRange.filter((s) => s.data.agent_id === a.id);
    const n = (t: string, open?: boolean) => mine.filter((s) => s.data.slot_type === t && (open === undefined || !!s.data.pairing_open === open)).length;
    return [a.label, n('Appuntamento'), n('Trasferta'), n('Affiancamento', true), n('Affiancamento', false)];
  });
  const head = ['Agente', 'Appuntamenti', 'Trasferte', 'Affiancamenti aperti', 'Affiancamenti chiusi'];
  return (
    <div className="cc">
      <h1>Report lavagna</h1>
      {error && <div className="error">{error}</div>}
      <fieldset className="cc-filters">
        <legend>Periodo</legend>
        <label>Dal<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Al<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" onClick={() => downloadCsv('report-lavagna.csv', [head, ...lines])}>Excel (CSV)</button>
        <button type="button" onClick={() => window.print()}>Stampa</button>
      </fieldset>
      <table className="table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {lines.length === 0 && <tr><td colSpan={5} className="muted">Nessun agente.</td></tr>}
          {lines.map((l, i) => <tr key={i}>{l.map((c, j) => <td key={j}>{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}
