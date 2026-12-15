import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api';
import { useSession } from '../../session';
import type { CrmRecord, ListResult } from '../../types';
import { dayKey } from './common';
import { SlotForm, useAgenda } from './AgentPages';

type View = 'mese' | 'settimana' | 'giorno' | 'lista';

const DAYS = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const HOUR = 64; // altezza in pixel di un'ora nella griglia
const hhmm = (d: Date) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => {
  const x = startOfDay(d);
  x.setDate(x.getDate() + n);
  return x;
};
const startOfWeek = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const dd = (d: Date) => String(d.getDate()).padStart(2, '0');
const mm = (d: Date) => String(d.getMonth() + 1).padStart(2, '0');
const monthShort = (d: Date) => d.toLocaleDateString('it-IT', { month: 'short' }).replace('.', '');
const monthLong = (d: Date) => d.toLocaleDateString('it-IT', { month: 'long' });

/** Un impegno da mostrare: slot dell'agenda agenti oppure attività di un utente. */
interface Ev {
  id: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  cls: string;
  who: string;
  whoKey: string; // 'a:<agente>' oppure 'u:<utente>'
  city: string;
  tip: string;
  kind: string;
  href?: string;
}

const slotClass = (s: CrmRecord) =>
  s.data.slot_type === 'Personale' ? 'ag-personal' : s.data.slot_type === 'Trasferta' ? 'ag-trasferta' : s.data.slot_type === 'Affiancamento' ? (s.data.pairing_open ? 'ag-aff-open' : 'ag-aff-closed') : 'ag-app';

/** Dispone gli impegni sovrapposti di un giorno affiancandoli in colonne. */
function lanes(evs: Ev[]) {
  const out = new Map<string, { lane: number; n: number }>();
  const sorted = [...evs].sort((a, b) => a.start.getTime() - b.start.getTime());
  let cluster: Ev[] = [];
  let clusterEnd = 0;
  const flush = () => {
    const ends: number[] = [];
    const asg: [Ev, number][] = [];
    for (const e of cluster) {
      let i = ends.findIndex((t) => t <= e.start.getTime());
      if (i < 0) {
        i = ends.length;
        ends.push(0);
      }
      ends[i] = e.end.getTime();
      asg.push([e, i]);
    }
    for (const [e, i] of asg) out.set(e.id, { lane: i, n: ends.length });
    cluster = [];
  };
  for (const e of sorted) {
    if (cluster.length && e.start.getTime() >= clusterEnd) flush();
    if (!cluster.length) clusterEnd = 0;
    cluster.push(e);
    clusterEnd = Math.max(clusterEnd, e.end.getTime());
  }
  flush();
  return out;
}

/** Calendario: come in TNC (Mese / Settimana / Giorno / Lista, ricerca e inserimento rapido), con la vista di tutti gli utenti. */
export function AgentCalendar() {
  const { agents: allAgents, slots: allSlots, settings, hidden, error, reload, isTnc } = useAgenda();
  const { me } = useSession();
  // esclusioni e sola lettura per utente (impostate in Archivi di base → Calendario agenti)
  const acl = useMemo(() => {
    try {
      return JSON.parse(String(settings?.data.calendar_acl || '{}')) as { exclude?: Record<string, string[]>; readonly?: string[] };
    } catch {
      return {};
    }
  }, [settings]);
  const blocked = useMemo(() => new Set(acl.exclude?.[me?.id ?? ''] ?? []), [acl, me?.id]);
  const readOnly = !!me && (acl.readonly ?? []).includes(me.id);
  const agents = useMemo(() => allAgents.filter((a) => !blocked.has(a.id)), [allAgents, blocked]);
  const slots = useMemo(() => allSlots.filter((x) => !blocked.has(String(x.data.agent_id))), [allSlots, blocked]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [acts, setActs] = useState<CrmRecord[]>([]);
  const [sel, setSel] = useState('');
  const [view, setView] = useState<View>('settimana');
  const [cursor, setCursor] = useState(startOfDay(new Date()));
  const [panel, setPanel] = useState<'' | 'new' | 'search'>('');
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'futuri' | 'tutti'>('futuri');
  const startH = Number(settings?.data.agenda_start_hour ?? 8);
  const endH = Number(settings?.data.agenda_end_hour ?? 20);

  // periodo visualizzato
  const range = useMemo(() => {
    if (view === 'mese') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const from = startOfWeek(first);
      return { from, days: Array.from({ length: 42 }, (_, i) => addDays(from, i)) };
    }
    if (view === 'giorno') return { from: cursor, days: [cursor] };
    const from = startOfWeek(cursor);
    return { from, days: Array.from({ length: 7 }, (_, i) => addDays(from, i)) };
  }, [view, cursor.getTime()]);
  const to = addDays(range.days[range.days.length - 1], 1);
  const dayHidden = (d: Date) => hidden.has(DAYS[d.getDay()].toLowerCase());
  const shown = range.days.filter((d) => view === 'mese' || view === 'giorno' || !dayHidden(d));

  useEffect(() => {
    if (!isTnc) return;
    api<{ id: string; name: string }[]>('/users').then(setUsers).catch(() => setUsers([]));
  }, [isTnc]);
  // attività di tutti gli utenti nel periodo (solo vista completa)
  useEffect(() => {
    if (!isTnc) return setActs([]);
    api<ListResult>(`/calendar${qs({ from: range.from.toISOString(), to: to.toISOString() })}`)
      .then((r) => setActs(r.items))
      .catch(() => setActs([]));
  }, [isTnc, range.from.getTime(), to.getTime()]);

  const agentOfUser = useMemo(() => new Map(allAgents.filter((a) => a.data.user_id).map((a) => [String(a.data.user_id), a])), [allAgents]);
  const agentName = (id: unknown) => agents.find((a) => a.id === id)?.label ?? '';

  const events: Ev[] = useMemo(() => {
    const out: Ev[] = [];
    for (const s of slots) {
      const start = new Date(String(s.data.start));
      const end = new Date(String(s.data.end ?? s.data.start));
      if (Number.isNaN(start.getTime())) continue;
      const type = String(s.data.slot_type ?? '');
      const allDay = type === 'Affiancamento' || (start.getHours() === 0 && start.getMinutes() === 0 && end.getTime() - start.getTime() >= 23.9 * 3600000);
      out.push({
        id: `s${s.id}`,
        title: type === 'Personale' ? 'Personale (non prenotabile)' : s.label,
        start,
        end: end.getTime() > start.getTime() ? end : new Date(start.getTime() + 30 * 60000),
        allDay,
        cls: slotClass(s),
        who: agentName(s.data.agent_id),
        whoKey: `a:${s.data.agent_id}`,
        city: String(s.data.city ?? ''),
        tip: String(s.data.notes ?? ''),
        kind: type + (type === 'Affiancamento' ? (s.data.pairing_open ? ' (aperto)' : ' (chiuso)') : ''),
        href: `/m/AgentSlots/${s.id}`,
      });
    }
    for (const a of acts) {
      if (a.data.status === 'Annullata') continue;
      const start = new Date(String(a.data.start));
      if (Number.isNaN(start.getTime())) continue;
      const end = a.data.end ? new Date(String(a.data.end)) : new Date(start.getTime() + 30 * 60000);
      const ag = agentOfUser.get(a.ownerId);
      if (ag && blocked.has(ag.id)) continue;
      // appuntamenti già presenti come slot in agenda (attività create prima della correzione): non si mostrano due volte
      if (ag && a.data.activity_type === 'Appuntamento' && slots.some((s) => s.data.agent_id === ag.id && s.data.slot_type === 'Appuntamento' && new Date(String(s.data.start)).getTime() === start.getTime())) continue;
      out.push({
        id: `a${a.id}`,
        title: a.label,
        start,
        end: end.getTime() > start.getTime() ? end : new Date(start.getTime() + 30 * 60000),
        allDay: !!a.data.all_day,
        cls: 'ag-act',
        who: ag ? ag.label : users.find((u) => u.id === a.ownerId)?.name ?? '',
        whoKey: ag ? `a:${ag.id}` : `u:${a.ownerId}`,
        city: String(a.data.location ?? ''),
        tip: String(a.data.activity_type ?? ''),
        kind: String(a.data.activity_type ?? 'Attività'),
        href: `/m/Activities/${a.id}`,
      });
    }
    return out;
  }, [slots, acts, agents, users, agentOfUser, blocked]);

  const visible = events
    .filter((e) => !sel || e.whoKey === sel)
    .filter((e) => {
      if (panel !== 'search') return true;
      if (scope === 'futuri' && e.end.getTime() < Date.now()) return false;
      return !q || `${e.title} ${e.who} ${e.city} ${e.tip}`.toLowerCase().includes(q.toLowerCase());
    });
  const inRange = visible.filter((e) => e.start >= range.from && e.start < to).sort((a, b) => a.start.getTime() - b.start.getTime());
  const forDay = (d: Date) => inRange.filter((e) => dayKey(e.start) === dayKey(d));

  const shift = (n: number) =>
    setCursor((c) => (view === 'mese' ? new Date(c.getFullYear(), c.getMonth() + n, 1) : addDays(c, view === 'giorno' ? n : 7 * n)));
  const title = (() => {
    if (view === 'mese') return `${monthLong(cursor)} ${cursor.getFullYear()}`;
    if (view === 'giorno') return `${cursor.toLocaleDateString('it-IT', { weekday: 'long' })} ${cursor.getDate()} ${monthLong(cursor)} ${cursor.getFullYear()}`;
    const a = shown[0] ?? range.days[0];
    const b = shown[shown.length - 1] ?? a;
    const long = view === 'lista';
    const mon = (d: Date) => (long ? monthLong(d) : monthShort(d));
    return a.getMonth() === b.getMonth() ? `${a.getDate()} – ${b.getDate()} ${mon(b)} ${b.getFullYear()}` : `${a.getDate()} ${mon(a)} – ${b.getDate()} ${mon(b)} ${b.getFullYear()}`;
  })();
  const goDay = (d: Date) => {
    setCursor(d);
    setView('giorno');
  };

  const chipText = (e: Ev) => (
    <>
      {!e.allDay && <b>{hhmm(e.start)}-{hhmm(e.end)} </b>}
      {e.title}
      {e.city ? ` (${e.city})` : ''}
      {!sel && e.who ? ` · ${e.who}` : ''}
    </>
  );
  const chip = (e: Ev, style?: React.CSSProperties) =>
    e.href ? (
      <Link key={e.id} to={e.href} className={`tc-ev ${e.cls}`} style={style} title={`${e.kind}${e.who ? ` · ${e.who}` : ''}${e.tip && e.tip !== e.kind ? ` · ${e.tip}` : ''}`}>{chipText(e)}</Link>
    ) : (
      <div key={e.id} className={`tc-ev ${e.cls}`} style={style} title={`${e.kind}${e.who ? ` · ${e.who}` : ''}${e.tip ? ` · ${e.tip}` : ''}`}>{chipText(e)}</div>
    );

  // fascia oraria: quella dell'agenda, estesa se ci sono impegni fuori orario
  const timed = inRange.filter((e) => !e.allDay);
  const lo = Math.min(startH, ...timed.map((e) => e.start.getHours()));
  const hi = Math.max(endH, ...timed.map((e) => (e.end.getDate() === e.start.getDate() ? e.end.getHours() : 23)));
  const hours = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

  const cols = view === 'giorno' ? 1 : Math.max(1, shown.length);
  const tmpl = { gridTemplateColumns: `64px repeat(${cols}, minmax(0, 1fr))` };

  return (
    <div className="cc tc">
      <h1 className="tc-title">📅 {isTnc ? 'Calendario' : 'La mia agenda'}</h1>
      {error && <div className="error">{error}</div>}
      <div className="tc-bar">
        {isTnc && (
          <label className="tc-sel"><b>Seleziona utente:</b>
            <select value={sel} onChange={(e) => setSel(e.target.value)} aria-label="Utente">
              <option value="">Tutti gli utenti</option>
              <optgroup label="Agenti">
                {agents.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.label}</option>)}
              </optgroup>
              {users.filter((u) => !agentOfUser.has(u.id)).length > 0 && (
                <optgroup label="Altri utenti">
                  {users.filter((u) => !agentOfUser.has(u.id)).map((u) => <option key={u.id} value={`u:${u.id}`}>{u.name}</option>)}
                </optgroup>
              )}
            </select>
          </label>
        )}
        {isTnc && !readOnly && (
          <button type="button" className={`tc-tab${panel === 'new' ? ' on' : ''}`} onClick={() => setPanel(panel === 'new' ? '' : 'new')}>⊕ Inserisci nuovo appuntamento</button>
        )}
        <button type="button" className={`tc-tab${panel === 'search' ? ' on' : ''}`} onClick={() => setPanel(panel === 'search' ? '' : 'search')}>🔍 Ricerca appuntamento</button>
      </div>
      {panel === 'new' && isTnc && !readOnly && <QuickForm agents={agents} settings={settings} defaultAgent={sel.startsWith('a:') ? sel.slice(2) : ''} onSaved={reload} />}
      {panel === 'search' && (
        <div className="tc-search">
          <input placeholder="Inserisci testo da cercare.." value={q} onChange={(e) => setQ(e.target.value)} aria-label="Testo da cercare" />
          <select value={scope} onChange={(e) => setScope(e.target.value as 'futuri' | 'tutti')} aria-label="Periodo">
            <option value="futuri">solo appuntamenti futuri</option>
            <option value="tutti">tutti gli appuntamenti</option>
          </select>
        </div>
      )}

      <div className="tc-box">
        <div className="tc-nav">
          <div className="tc-btns">
            <button type="button" onClick={() => shift(-1)} aria-label="Precedente">‹</button>
            <button type="button" onClick={() => shift(1)} aria-label="Successivo">›</button>
          </div>
          <button type="button" className="tc-today" onClick={() => setCursor(startOfDay(new Date()))}>Oggi</button>
          <h2>{title}</h2>
          <div className="tc-btns tc-views">
            {(['mese', 'settimana', 'giorno', 'lista'] as const).map((v) => (
              <button key={v} type="button" className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
            ))}
          </div>
        </div>

        {view === 'lista' && (
          inRange.length === 0 ? (
            <div className="tc-empty">Nessun evento da mostrare</div>
          ) : (
            <table className="table tc-list">
              <thead><tr><th>Quando</th><th>Utente</th><th>Tipo</th><th>Oggetto</th><th>Luogo</th></tr></thead>
              <tbody>
                {inRange.map((e) => (
                  <tr key={e.id}>
                    <td>{e.start.toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit' })} {e.allDay ? 'tutto il giorno' : `${hhmm(e.start)}-${hhmm(e.end)}`}</td>
                    <td>{e.who}</td>
                    <td>{e.kind}</td>
                    <td>{e.href ? <Link to={e.href}>{e.title}</Link> : e.title}</td>
                    <td>{e.city}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}

        {view === 'mese' && (
          <div className="tc-month" style={{ gridTemplateColumns: `repeat(${Math.max(1, range.days.slice(0, 7).filter((d) => !dayHidden(d)).length)}, minmax(0, 1fr))` }}>
            {range.days.slice(0, 7).filter((d) => !dayHidden(d)).map((d) => <div key={d.getDay()} className="tc-mh">{DAYS[d.getDay()].toLowerCase()}</div>)}
            {range.days.filter((d) => !dayHidden(d)).map((d) => {
              const list = forDay(d);
              return (
                <div key={d.toISOString()} className={`tc-mc${dayKey(d) === dayKey(new Date()) ? ' today' : ''}${d.getMonth() !== cursor.getMonth() ? ' other' : ''}`}>
                  <button type="button" className="tc-dn" onClick={() => goDay(d)}>{d.getDate()}</button>
                  {list.slice(0, 4).map((e) => chip(e))}
                  {list.length > 4 && <button type="button" className="tc-more" onClick={() => goDay(d)}>+{list.length - 4} altri</button>}
                </div>
              );
            })}
          </div>
        )}

        {(view === 'settimana' || view === 'giorno') && (
          <div className="tc-grid">
            <div className="tc-row tc-hd" style={tmpl}>
              <div />
              {shown.map((d) => (
                <div key={d.toISOString()} className={`tc-dh${dayKey(d) === dayKey(new Date()) ? ' today' : ''}`}>
                  <button type="button" onClick={() => goDay(d)}>{DAYS[d.getDay()].toLowerCase()} {dd(d)}/{mm(d)}</button>
                </div>
              ))}
            </div>
            <div className="tc-row tc-ad" style={tmpl}>
              <div className="tc-gut">Tutto il giorno</div>
              {shown.map((d) => (
                <div key={d.toISOString()} className={`tc-adc${dayKey(d) === dayKey(new Date()) ? ' today' : ''}`}>
                  {forDay(d).filter((e) => e.allDay).map((e) => chip(e))}
                </div>
              ))}
            </div>
            <div className="tc-row tc-body" style={{ ...tmpl, height: hours.length * HOUR }}>
              <div className="tc-gutcol">
                {hours.map((h) => <div key={h} className="tc-hl" style={{ height: HOUR }}>{String(h).padStart(2, '0')}:00</div>)}
              </div>
              {shown.map((d) => {
                const evs = forDay(d).filter((e) => !e.allDay);
                const pos = lanes(evs);
                return (
                  <div key={d.toISOString()} className={`tc-col${dayKey(d) === dayKey(new Date()) ? ' today' : ''}`} style={{ backgroundSize: `100% ${HOUR}px` }}>
                    {evs.map((e) => {
                      const top = Math.max(0, ((e.start.getHours() - lo) * 60 + e.start.getMinutes()) / 60 * HOUR);
                      const endMin = e.end.getDate() === e.start.getDate() ? (e.end.getHours() - lo) * 60 + e.end.getMinutes() : (hi - lo + 1) * 60;
                      const h = Math.max(26, (endMin / 60) * HOUR - top);
                      const p = pos.get(e.id) ?? { lane: 0, n: 1 };
                      return chip(e, { top, height: h, left: `${(p.lane / p.n) * 100}%`, width: `calc(${100 / p.n}% - 2px)` });
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {!isTnc && <SlotForm agents={agents} settings={settings} onSaved={reload} isTnc={isTnc} />}
    </div>
  );
}

/** Inserimento rapido di un appuntamento, come la riga "Inserisci nuovo appuntamento" di TNC. */
function QuickForm({ agents, settings, defaultAgent, onSaved }: { agents: CrmRecord[]; settings: CrmRecord | null; defaultAgent: string; onSaved: () => Promise<void> | void }) {
  const now = new Date();
  const [f, setF] = useState({ date: dayKey(now), from: '09:00', to: '10:00', agent: defaultAgent, subject: '', reason: '' });
  const [excOpen, setExcOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  useEffect(() => setF((p) => ({ ...p, agent: defaultAgent || p.agent })), [defaultAgent]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  async function save() {
    setErrors({});
    setError('');
    setOk('');
    const local: Record<string, string> = {};
    if (!f.date) local.date = 'obbligatoria';
    if (!f.from) local.from = 'obbligatoria';
    if (!f.to) local.to = 'obbligatoria';
    if (!f.agent) local.agent = 'selezionare un agente';
    if (Object.keys(local).length) return setErrors(local);
    const start = new Date(`${f.date}T${f.from}`);
    const end = new Date(`${f.date}T${f.to}`);
    const minMin = Number(settings?.data.agenda_min_slot_minutes ?? 0);
    const fromDays = Number(settings?.data.agenda_book_from_days ?? 0);
    if (end <= start) return setErrors({ to: "deve essere dopo l'ora di inizio" });
    if ((end.getTime() - start.getTime()) / 60000 < minMin) return setErrors({ to: `durata minima ${minMin} minuti` });
    if (start.getTime() < Date.now() + fromDays * 86400000) return setErrors({ date: fromDays ? `prenotabile da ${fromDays} giorni da oggi` : 'data nel passato' });
    try {
      await api('/records/AgentSlots', {
        method: 'POST',
        body: { data: { subject: f.subject || 'Appuntamento', agent_id: f.agent, slot_type: 'Appuntamento', start: start.toISOString(), end: end.toISOString(), ...(f.reason.trim() ? { exception_reason: f.reason.trim() } : {}) } },
      });
      setOk(f.reason.trim() ? 'Appuntamento inserito (eccezione registrata)' : 'Appuntamento inserito');
      setExcOpen(false);
      setF((p) => ({ ...p, subject: '', reason: '' }));
      await onSaved();
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }
  const er = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);
  return (
    <div className="tc-new">
      <label>Data*<input type="date" value={f.date} onChange={set('date')} />{er('date')}</label>
      <label>Da ora*<input type="time" value={f.from} onChange={set('from')} />{er('from')}</label>
      <label>A ora*<input type="time" value={f.to} onChange={set('to')} />{er('to')}{er('end')}{er('start')}</label>
      <label>Agente*
        <select value={f.agent} onChange={set('agent')}>
          <option value="">Seleziona..</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        {er('agent')}{er('agent_id')}
      </label>
      <label className="tc-desc">Descrizione<input value={f.subject} onChange={set('subject')} placeholder="Descrizione dell'appuntamento.." /></label>
      <div className="tc-act"><span>Azioni</span><button className="primary" type="button" onClick={save}>Inserisci</button></div>
      {error && <div className="error tc-msg">{error}</div>}
      {errors.exception_reason && (
        <div className="cc-exc tc-msg">
          {!excOpen ? (
            <button type="button" onClick={() => setExcOpen(true)}>Gestisci eccezioni</button>
          ) : (
            <>
              <strong>Gestisci eccezioni</strong>
              <p className="small">{errors.exception_reason}. L’eccezione viene registrata nell’appuntamento.</p>
              <input placeholder="Motivazione (obbligatoria)" value={f.reason} onChange={set('reason')} />
              <button type="button" className="primary" disabled={f.reason.trim().length < 3} onClick={save}>Forza e inserisci</button>
            </>
          )}
        </div>
      )}
      {ok && <div className="tc-msg tc-ok">{ok}</div>}
    </div>
  );
}
