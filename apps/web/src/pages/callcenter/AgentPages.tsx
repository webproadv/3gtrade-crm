import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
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
  const forDay = (d: Date) => visible.filter((s) => new Date(String(s.data.start)).toDateString() === d.toDateString());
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
const FULL_DAYS = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
const MONTHS = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'];
const ymd = (d: Date) => dayKey(d);
const dmy = (d: Date) => d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const localIso = (day: Date, time: string) => {
  const [h, m] = time.split(':').map(Number);
  const x = new Date(day);
  x.setHours(h, m, 0, 0);
  return x.toISOString();
};

/** Modulo rapido dentro la cella agente/giorno, come in TNC: appuntamento, affiancamento, trasferta. */
function CellForm({ kind, agent, day, agents, onSaved, onClose }: { kind: 'Appuntamento' | 'Affiancamento' | 'Trasferta'; agent: CrmRecord; day: Date; agents: CrmRecord[]; onSaved: () => void; onClose: () => void }) {
  const [f, setF] = useState<Record<string, string>>({ from: String(agent.data.work_start ?? '09:00'), to: '' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: string) => (e: { target: { value: string; type?: string; checked?: boolean } }) =>
    setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '') : e.target.value }));
  async function save() {
    setError('');
    setErrors({});
    const allDay = kind === 'Affiancamento';
    const from = allDay ? '00:00' : f.from;
    const to = allDay ? '23:59' : f.to;
    if (!from || !to) return setErrors({ end: 'indicare ora di inizio e di fine' });
    const data: Record<string, unknown> = {
      subject: kind === 'Affiancamento' ? `Affiancamento${f.partner ? `: ${agents.find((x) => x.id === f.partner)?.label ?? ''}` : ''}` : f.subject || kind,
      agent_id: agent.id,
      slot_type: kind,
      start: localIso(day, from),
      end: localIso(day, to),
      city: f.city || undefined,
      pairing_open: kind === 'Affiancamento' ? !!f.pairing_open : undefined,
      notes: f.notes || undefined,
    };
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    try {
      await api('/records/AgentSlots', { method: 'POST', body: { data } });
      onSaved();
      onClose();
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);
  return (
    <div className={`ag-cellform ag-cf-${kind.toLowerCase()}`}>
      {kind === 'Affiancamento' ? (
        <>
          <label>Affiancamento
            <select value={f.partner ?? ''} onChange={set('partner')}>
              <option value="">Seleziona qualcosa</option>
              {agents.filter((x) => x.id !== agent.id).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </label>
          <label className="inline"><input type="checkbox" checked={!!f.pairing_open} onChange={set('pairing_open')} /> Agenda aperta</label>
          <label>Note<textarea rows={2} value={f.notes ?? ''} onChange={set('notes')} placeholder="Note.." /></label>
          {err('start')}
          {err('end')}
          <button className="primary" type="button" onClick={save}>Inserisci affiancamento</button>
        </>
      ) : (
        <>
          <label>Da ora<input type="time" value={f.from} onChange={set('from')} /></label>
          <label>A ora<input type="time" value={f.to} onChange={set('to')} /></label>
          <label>Indirizzo<input value={f.city ?? ''} onChange={set('city')} placeholder="Indirizzo.." /></label>
          <label>Descrizione<input value={f.subject ?? ''} onChange={set('subject')} placeholder="Descrizione.." /></label>
          {err('start')}
          {err('end')}
          <button className="primary" type="button" onClick={save}>Inserisci</button>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

/** Lavagna agenti: come in TNC agenti in colonna e giorni in riga, filtri nell'intestazione, icone su ogni impegno e inserimenti rapidi. */
export function AgentBoard() {
  const { agents, slots, settings, hidden, zones, isTnc, error, reload } = useAgenda();
  const today0 = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  };
  const EMPTY = { agent: '', from: ymd(today0()), to: ymd(addDays(today0(), 7)), region: '', note: '', type: '', city: '', onlyOpen: false, list: false, order: 'Regione' };
  const [draft, setDraft] = useState(EMPTY);
  const [f, setF] = useState(EMPTY);
  const [forms, setForms] = useState<Record<string, 'Appuntamento' | 'Affiancamento' | 'Trasferta' | undefined>>({});
  const [openHist, setOpenHist] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [paused, setPaused] = useState(false);
  const [left, setLeft] = useState(120);

  // aggiornamento automatico con pausa e aggiornamento immediato
  useEffect(() => {
    const t = setInterval(() => {
      if (paused || Object.values(forms).some(Boolean)) return;
      setLeft((v) => {
        if (v <= 1) {
          void reload().catch(() => undefined);
          return 120;
        }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [reload, paused, forms]);

  const setD = (k: keyof typeof EMPTY) => (e: { target: { value: string; type?: string; checked?: boolean } }) =>
    setDraft((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));
  const from = new Date(`${f.from}T00:00:00`);
  const to = new Date(`${f.to}T00:00:00`);
  const span = Math.min(62, Math.max(1, Math.round((to.getTime() - from.getTime()) / 86400000) + 1));
  const days = Array.from({ length: Number.isFinite(span) ? span : 8 }, (_, i) => addDays(from, i)).filter((d) => !hidden.has(DAYS[d.getDay()].toLowerCase()));
  const regionsAll = Array.from(new Set(agents.flatMap((a) => (a.data.regions as string[]) ?? []))).sort();
  const q = f.note.toLowerCase();
  const shownAgents = agents
    .filter((a) => (!f.agent || a.id === f.agent) && (!f.region || ((a.data.regions as string[]) ?? []).includes(f.region)))
    .filter((a) => !q || String(a.data.notes ?? '').toLowerCase().includes(q) || slots.some((s) => s.data.agent_id === a.id && String(s.data.notes ?? '').toLowerCase().includes(q)))
    .sort((a, b) =>
      f.order === 'Regione'
        ? String(((a.data.regions as string[]) ?? [])[0] ?? '').localeCompare(String(((b.data.regions as string[]) ?? [])[0] ?? '')) || a.label.localeCompare(b.label)
        : a.label.localeCompare(b.label),
    );
  const cell = (agentId: string, d: Date) =>
    slots
      .filter((s) => s.data.agent_id === agentId && new Date(String(s.data.start)).toDateString() === d.toDateString())
      .filter((s) => (!f.type || s.data.slot_type === f.type) && (!f.city || String(s.data.city ?? '').toLowerCase().includes(f.city.toLowerCase())))
      .filter((s) => !f.onlyOpen || (s.data.slot_type === 'Affiancamento' && s.data.pairing_open))
      .filter((s) => !q || String(s.data.notes ?? '').toLowerCase().includes(q) || String(s.label).toLowerCase().includes(q))
      .sort((a, b) => String(a.data.start).localeCompare(String(b.data.start)));
  const zoneOf = (a: CrmRecord) => zones.find((z) => z.id === a.data.zone_id)?.label ?? '';
  const agentName = (a: CrmRecord) => `${a.label}${zoneOf(a) ? ` (${zoneOf(a)})` : ''}`;
  const toggleForm = (key: string, kind: 'Appuntamento' | 'Affiancamento' | 'Trasferta') =>
    setForms((p) => ({ ...p, [key]: p[key] === kind ? undefined : kind }));
  const slotText = (s: CrmRecord) => {
    const t = String(s.data.slot_type);
    if (t === 'Appuntamento') return `${s.label}${s.data.city ? ` ${s.data.city}` : ''}`;
    if (t === 'Personale') return 'Personale · non prenotabile';
    if (t === 'Affiancamento') return `${s.data.subject ?? 'Affiancamento'}, ${s.data.pairing_open ? 'Agenda aperta' : 'Agenda chiusa'}${s.data.notes ? `, Note: ${s.data.notes}` : ''}`;
    return `Trasferta${s.data.city ? `: ${s.data.city}` : ''}${s.data.notes ? `, Note: ${s.data.notes}` : ''}`;
  };
  async function remove(id: string) {
    setMsg('');
    try {
      await api(`/records/AgentSlots/${id}`, { method: 'DELETE' });
      setConfirmDel(null);
      await reload();
    } catch (e: any) {
      setConfirmDel(null);
      setMsg(e.message ?? 'Eliminazione non consentita');
    }
  }

  const chip = (s: CrmRecord) => (
    <div key={s.id} className={`ag-chip ${typeClass(s)}`}>
      <div className="ag-icons">
        <button type="button" title="Cronologia" aria-label="Cronologia" onClick={() => setOpenHist(openHist === s.id ? null : s.id)}>🕘</button>
        {s.data.lead_id ? <Link title="Apri lead" aria-label="Apri lead" to={`/m/Leads/${s.data.lead_id}`}>👤</Link> : null}
        {s.data.slot_type !== 'Personale' && (
          confirmDel === s.id ? (
            <span className="ag-confirm">
              Eliminare? <button type="button" onClick={() => void remove(s.id)}>Sì</button> <button type="button" onClick={() => setConfirmDel(null)}>No</button>
            </span>
          ) : (
            <button type="button" className="ag-del" title="Elimina" aria-label="Elimina" onClick={() => setConfirmDel(s.id)}>✖</button>
          )
        )}
        <b>{hhmm(s.data.start)}-{hhmm(s.data.end)}</b>
      </div>
      <div>{slotText(s)}</div>
      {openHist === s.id && (
        <div className="ag-hist">
          <b>Cronologia:</b> {new Date(s.createdAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })} – {s.data.call_id ? 'presa in chiamata' : 'inserito in lavagna'} · {String(s.data.slot_type)}
        </div>
      )}
    </div>
  );

  const listRows = slots
    .filter((s) => shownAgents.some((a) => a.id === s.data.agent_id))
    .filter((s) => {
      const d = new Date(String(s.data.start));
      return d >= from && d <= addDays(to, 1) && (!f.type || s.data.slot_type === f.type);
    })
    .sort((a, b) => String(a.data.start).localeCompare(String(b.data.start)));

  return (
    <div className="cc">
      <h1>Lavagna agenti</h1>
      {error && <div className="error">{error}</div>}
      {msg && <div className="error">{msg}</div>}
      <div className="cc-scroll">
        <table className="table ag-filter" onKeyDown={(e) => e.key === 'Enter' && setF(draft)}>
          <thead>
            <tr><th>Agente</th><th>Data</th><th>Tipo</th><th>Regione</th><th>Città</th><th>Note</th><th>Azioni</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <select aria-label="Agente" value={draft.agent} onChange={setD('agent')}>
                  <option value="">Seleziona qualcosa</option>
                  {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </td>
              <td>
                <label>Da data<input type="date" value={draft.from} onChange={setD('from')} /></label>
                <label>A data<input type="date" value={draft.to} onChange={setD('to')} /></label>
              </td>
              <td>
                <select aria-label="Tipo" value={draft.type} onChange={setD('type')}>
                  <option value="">Tutti i tipi</option><option>Appuntamento</option><option>Trasferta</option><option>Affiancamento</option><option>Personale</option>
                </select>
                <label className="inline"><input type="checkbox" checked={draft.onlyOpen} onChange={setD('onlyOpen')} /> Solo affiancamenti aperti</label>
                <label className="inline"><input type="checkbox" checked={draft.list} onChange={setD('list')} /> Mostra in lista</label>
              </td>
              <td>
                <select aria-label="Regione" value={draft.region} onChange={setD('region')}>
                  <option value="">Seleziona qualcosa</option>
                  {regionsAll.map((r) => <option key={r}>{r}</option>)}
                </select>
              </td>
              <td><input aria-label="Città" placeholder="Città.." value={draft.city} onChange={setD('city')} /></td>
              <td><input aria-label="Note" placeholder="Note.." value={draft.note} onChange={setD('note')} /></td>
              <td className="cc-filter-actions">
                <label>Ordina per
                  <select value={draft.order} onChange={setD('order')}><option>Regione</option><option>Nominativo agente</option></select>
                </label>
                <button type="button" className="primary" onClick={() => setF(draft)}>Filtra</button>
                <button type="button" className="cc-reset" title="Azzera filtri" aria-label="Azzera filtri" onClick={() => { setDraft(EMPTY); setF(EMPTY); }}>🗑</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <h2 className="ag-period">Periodo visualizzato {dmy(from)} - {dmy(to)}</h2>
      {f.list ? (
        <table className="table">
          <thead><tr><th>Data</th><th>Orario</th><th>Agente</th><th>Tipo</th><th>Dettaglio</th></tr></thead>
          <tbody>
            {listRows.length === 0 && <tr><td colSpan={5} className="muted">Nessun impegno nel periodo.</td></tr>}
            {listRows.map((s) => (
              <tr key={s.id} className={typeClass(s)}>
                <td>{dmy(new Date(String(s.data.start)))}</td>
                <td>{hhmm(s.data.start)}-{hhmm(s.data.end)}</td>
                <td>{shownAgents.find((a) => a.id === s.data.agent_id)?.label}</td>
                <td>{String(s.data.slot_type)}</td>
                <td>{slotText(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="cc-scroll">
          <table className="table ag-board ag-board-t">
            <thead>
              <tr><th>Agente</th>{shownAgents.map((a) => <th key={a.id}>{agentName(a)}</th>)}</tr>
            </thead>
            <tbody>
              {shownAgents.length === 0 && <tr><td colSpan={2} className="muted">Nessun agente: aggiungili da Archivi → Agenti.</td></tr>}
              <tr><th scope="row">Regioni assegnate</th>{shownAgents.map((a) => <td key={a.id}>{((a.data.regions as string[]) ?? []).join(', ') || 'tutte'}</td>)}</tr>
              <tr><th scope="row">Zone operative</th>{shownAgents.map((a) => <td key={a.id}>{zoneOf(a) || '—'}</td>)}</tr>
              <tr><th scope="row">Città di partenza</th>{shownAgents.map((a) => <td key={a.id}>{String(a.data.start_city ?? '—')}</td>)}</tr>
              <tr><th scope="row">Max appuntamenti/giorno</th>{shownAgents.map((a) => <td key={a.id}>{Number(a.data.max_daily_appointments) || 'nessun limite'}{a.data.agenda_read_only === true ? ' · agenda in sola lettura' : ''}</td>)}</tr>
              <tr><th scope="row">Note</th>{shownAgents.map((a) => <td key={a.id}>{String(a.data.notes ?? '')}</td>)}</tr>
              {days.map((d) => (
                <tr key={d.toISOString()}>
                  <th scope="row" className="ag-dayhead">{FULL_DAYS[d.getDay()]}<br />{String(d.getDate()).padStart(2, '0')} {MONTHS[d.getMonth()]} {d.getFullYear()}</th>
                  {shownAgents.map((a) => {
                    const key = `${a.id}|${ymd(d)}`;
                    return (
                      <td key={a.id} className="ag-cell">
                        <div className="ag-work">Orario di lavoro: {String(a.data.work_start ?? '09:00')}-{String(a.data.work_end ?? '18:00')}</div>
                        {cell(a.id, d).map(chip)}
                        {isTnc && (
                          <div className="ag-add">
                            <button type="button" title="Aggiungi appuntamento" aria-label="Aggiungi appuntamento" onClick={() => toggleForm(key, 'Appuntamento')}>⊕</button>
                            <button type="button" title="Aggiungi affiancamento" aria-label="Aggiungi affiancamento" onClick={() => toggleForm(key, 'Affiancamento')}>👥</button>
                            <button type="button" title="Aggiungi trasferta" aria-label="Aggiungi trasferta" onClick={() => toggleForm(key, 'Trasferta')}>✈</button>
                          </div>
                        )}
                        {forms[key] && <CellForm kind={forms[key]!} agent={a} day={d} agents={agents} onSaved={() => void reload()} onClose={() => setForms((p) => ({ ...p, [key]: undefined }))} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">
        Regole di presa appuntamento (valgono per tutti gli agenti): durata minima {String(settings?.data.agenda_min_slot_minutes ?? 60)} min, prenotabile da {String(settings?.data.agenda_book_from_days ?? 0)} giorni,
        giorni nascosti: {String(settings?.data.agenda_hidden_days ?? 'Dom')}. Non si prenota fuori dall’orario dell’agente, oltre il suo limite giornaliero, fuori dalle sue regioni, sopra altri impegni o sugli slot personali.
      </p>
      <p className="muted small">Legenda: azzurro = appuntamento, blu = trasferta, arancio = affiancamento, grigio = affiancamento chiuso, rigato = slot personale del consulente (non prenotabile).</p>
      {isTnc && (
        <details>
          <summary>Inserimento completo (data e ora libere)</summary>
          <SlotForm agents={agents} settings={settings} onSaved={reload} isTnc={isTnc} />
        </details>
      )}
      <div className="ag-refresh" role="status">
        Refresh automatico in: {paused ? 'in pausa' : `${left}s`}{' '}
        <button type="button" onClick={() => setPaused(!paused)} aria-label={paused ? 'Riprendi aggiornamento' : 'Pausa aggiornamento'}>{paused ? '▶' : '⏸'}</button>{' '}
        <button type="button" onClick={() => { setLeft(120); void reload(); }} aria-label="Aggiorna ora">⟳</button>
      </div>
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
