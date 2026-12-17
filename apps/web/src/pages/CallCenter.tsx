import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api, getToken, qs } from '../api';
import { formatDate } from '../components/format';
import { useSession } from '../session';
import type { CrmRecord, ListResult } from '../types';
import { csv, loadAll, when } from './callcenter/common';

/** Riga normalizzata delle tre tabelle della dashboard (lead o contatto). */
type Row = {
  id: string;
  leadId: string; // lead da assegnare ('' per i contatti)
  assignedTo: string; // utente call center a cui è assegnato
  path: string;
  hist: { kind: 'lead' | 'contact'; id: string };
  hot: boolean | null;
  type: string;
  name: string;
  phone: string;
  zip: string;
  city: string;
  province: string;
  region: string;
  product: string;
  campaign: string;
  source: string;
  note: string;
  at: Date | null; // data del richiamo o dell'inserimento (per filtro date)
  late: boolean;
};

const EMPTY_FILTERS = { kind: '', name: '', type: '', city: '', province: '', region: '', from: '', to: '', product: '', campaign: '', source: '', note: '', whatsapp: false };
type Filters = typeof EMPTY_FILTERS;

const lc = (v: unknown) => String(Array.isArray(v) ? v.join(' ') : (v ?? '')).toLowerCase();

function matches(r: Row, f: Filters) {
  if (f.kind === 'caldo' && r.hot !== true) return false;
  if (f.kind === 'freddo' && r.hot !== false) return false;
  if (f.name && !lc(`${r.name} ${r.phone}`).includes(f.name.toLowerCase())) return false;
  if (f.type && r.type !== f.type) return false;
  if (f.city && !lc(`${r.city} ${r.zip}`).includes(f.city.toLowerCase())) return false;
  if (f.province && !lc(r.province).includes(f.province.toLowerCase())) return false;
  if (f.region && r.region !== f.region) return false;
  if (f.from && (!r.at || r.at < new Date(f.from))) return false;
  if (f.to && (!r.at || r.at > new Date(`${f.to}T23:59:59`))) return false;
  if (f.product && !lc(r.product).includes(f.product.toLowerCase())) return false;
  if (f.campaign && !lc(r.campaign).includes(f.campaign.toLowerCase())) return false;
  if (f.source && !lc(r.source).includes(f.source.toLowerCase())) return false;
  if (f.note && !lc(r.note).includes(f.note.toLowerCase())) return false;
  if (f.whatsapp && !lc(`${r.source} ${r.note}`).includes('whatsapp')) return false;
  return true;
}

/** Cronistoria del lead: righe delle chiamate già fatte, ognuna con l'occhio per il dettaglio come in TNC. */
function HistoryTable({ calls }: { calls: CrmRecord[] }) {
  return (
    <table className="table cc-hist-table">
      <thead>
        <tr>
          <th>Data chiamata</th>
          <th>Minuti</th>
          <th>Operatore</th>
          <th>Esito</th>
          <th>Data prossima attività</th>
          <th>Note</th>
          <th>Azioni</th>
        </tr>
      </thead>
      <tbody>
        {calls.length === 0 && (
          <tr>
            <td colSpan={7} className="muted">
              Nessuna cronistoria da mostrare
            </td>
          </tr>
        )}
        {calls.map((h) => (
          <tr key={h.id}>
            <td>{when(h.data.call_start)}</td>
            <td>{new Date(Number(h.data.duration_sec ?? 0) * 1000).toISOString().slice(11, 19)}</td>
            <td>{h.refs?.users[h.ownerId] ?? ''}</td>
            <td>{h.refs?.records[String(h.data.outcome_id)]?.label ?? ''}</td>
            <td>{when(h.data.appointment_at || h.data.callback_at)}</td>
            <td>{String(h.data.notes ?? '')}</td>
            <td>
              <Link className="cc-eye" to={`/callcenter/storico/${h.id}`} title="Dettaglio chiamata" aria-label="Dettaglio chiamata">
                👁
              </Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Table({
  title,
  rows,
  variant,
  regions,
  callsOf,
  zoneName,
  locks,
  assignees,
  onAssign,
}: {
  title: string;
  rows: Row[];
  variant: 'recall' | 'toCall';
  regions: string[];
  callsOf: (r: Row) => CrmRecord[];
  zoneName?: string;
  locks?: Map<string, string>;
  assignees?: { id: string; name: string }[];
  onAssign?: (leadId: string, userId: string) => void;
}) {
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => rows.filter((r) => matches(r, applied)), [rows, applied]);
  const setD = (k: keyof Filters) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setDraft((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));
  const search = () => setApplied(draft);
  const reset = () => {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') search();
  };
  const cols = 10;
  return (
    <section className="cc-box" aria-label={title}>
      <div className="cc-box-head">
        <h2>{title}</h2>
        <span>Risultati totali: {shown.length}</span>
      </div>
      <div className="cc-scroll">
        <table className="table cc-table">
          <thead>
            <tr>
              <th>Tipo lead</th>
              <th>Nominativo</th>
              <th>{variant === 'recall' ? 'Città (Provincia)' : 'Città'}</th>
              {variant === 'toCall' && <th>Provincia</th>}
              <th>Regione</th>
              {variant === 'recall' ? <th>Richiamare</th> : null}
              <th>Ultimo prodotto di interesse</th>
              <th>Ultima campagna</th>
              <th>Ultima fonte</th>
              {variant === 'recall' ? <th>Ultime note chiamata</th> : <th>Data inserimento lead</th>}
              <th>Azioni</th>
            </tr>
            <tr className="cc-filter-row" onKeyDown={onKey}>
              <td>
                <select aria-label="Tipo lead" value={draft.kind} onChange={setD('kind')}>
                  <option value="">Tutti</option>
                  <option value="caldo">Caldo</option>
                  <option value="freddo">Freddo</option>
                </select>
              </td>
              <td>
                <input aria-label="Nominativo o cellulare" placeholder="Nominativo o cellulare.." value={draft.name} onChange={setD('name')} />
                <select aria-label="Contatto" value={draft.type} onChange={setD('type')}>
                  <option value="">Contatto: tutti</option>
                  <option>B2C</option>
                  <option>B2B</option>
                </select>
              </td>
              <td>
                <input aria-label="Città o CAP" placeholder="Città o cap.." value={draft.city} onChange={setD('city')} />
                {variant === 'recall' && <input aria-label="Provincia" placeholder="Provincia.." value={draft.province} onChange={setD('province')} />}
              </td>
              {variant === 'toCall' && (
                <td>
                  <input aria-label="Provincia" placeholder="Provincia.." value={draft.province} onChange={setD('province')} />
                </td>
              )}
              <td>
                <select aria-label="Regione" value={draft.region} onChange={setD('region')}>
                  <option value="">Tutte le regioni</option>
                  {regions.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </td>
              {variant === 'recall' && (
                <td>
                  <input aria-label="Da data" type="date" value={draft.from} onChange={setD('from')} />
                  <input aria-label="A data" type="date" value={draft.to} onChange={setD('to')} />
                </td>
              )}
              <td>
                <input aria-label="Prodotto" placeholder="Prodotto.." value={draft.product} onChange={setD('product')} />
              </td>
              <td>
                <input aria-label="Campagna" placeholder="Campagna.." value={draft.campaign} onChange={setD('campaign')} />
              </td>
              <td>
                <input aria-label="Fonte" placeholder="Fonte.." value={draft.source} onChange={setD('source')} />
              </td>
              {variant === 'recall' ? (
                <td>
                  <input aria-label="Note" placeholder="Note.." value={draft.note} onChange={setD('note')} />
                  <label className="cc-wa">
                    <input type="checkbox" checked={draft.whatsapp} onChange={setD('whatsapp')} /> Provenienza Whatsapp
                  </label>
                </td>
              ) : (
                <td>
                  <input aria-label="Da data" type="date" value={draft.from} onChange={setD('from')} />
                  <input aria-label="A data" type="date" value={draft.to} onChange={setD('to')} />
                </td>
              )}
              <td className="cc-filter-actions">
                <button type="button" className="primary" onClick={search}>
                  Cerca
                </button>
                <button type="button" className="cc-reset" onClick={reset} title="Azzera filtri" aria-label="Azzera filtri">
                  🗑
                </button>
              </td>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={cols} className="muted">
                  Nessun risultato.
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <Fragment key={r.id}>
                <tr className={r.late ? 'cc-late' : ''}>
                  <td className="cc-center" title={r.hot === null ? '' : r.hot ? 'Lead caldo' : 'Lead freddo'}>
                    {r.hot === null ? '' : r.hot ? '🔥' : '❄️'}
                  </td>
                  <td title={r.phone}>
                    <span aria-label={r.type === 'B2B' ? 'Azienda' : 'Privato'}>{r.type === 'B2B' ? '🏢' : '👤'}</span> {r.name}
                    {r.phone && <div className="muted small">{r.phone}</div>}
                  </td>
                  <td>{variant === 'recall' ? [r.zip, r.city].filter(Boolean).join(' - ') + (r.province ? ` (${r.province})` : '') : [r.zip, r.city].filter(Boolean).join(' - ')}</td>
                  {variant === 'toCall' && <td>{r.province}</td>}
                  <td>{r.region}</td>
                  {variant === 'recall' && <td>{r.at ? `${formatDate(r.at.toISOString())}` : ''}{r.at ? ` ore ${r.at.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}` : ''}</td>}
                  <td>{r.product}</td>
                  <td>{r.campaign}</td>
                  <td>{r.source}</td>
                  {variant === 'recall' ? (
                    <td>{r.note}</td>
                  ) : (
                    <td>{r.at ? `${formatDate(r.at.toISOString())} ore ${r.at.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}` : ''}</td>
                  )}
                  <td className="cc-actions">
                    <button
                      type="button"
                      className="cc-hist"
                      aria-expanded={open === r.id}
                      title="Cronistoria lead"
                      aria-label={`Cronistoria di ${r.name}`}
                      onClick={() => setOpen(open === r.id ? null : r.id)}
                    >
                      🕘
                    </button>{' '}
                    {r.leadId && assignees?.length && onAssign ? (
                      <select
                        className="cc-assign"
                        aria-label={`Assegna ${r.name} a`}
                        title="Assegna a un operatore"
                        value={r.assignedTo}
                        onChange={(e) => onAssign(r.leadId, e.target.value)}
                      >
                        <option value="">Assegna a…</option>
                        {assignees.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    ) : null}{' '}
                    {r.path && locks?.get(r.id) ? (
                      <span className="cc-busy" title={`In chiamata da ${locks.get(r.id)}`}>
                        In chiamata · {locks.get(r.id)}
                      </span>
                    ) : r.path ? (
                      <Link className="cc-call" to={r.path}>
                        Chiama
                      </Link>
                    ) : null}
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="cc-hist-row">
                    <td colSpan={cols}>
                      <div className="cc-hist-title">Cronistoria Lead</div>
                      <HistoryTable calls={callsOf(r)} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {zoneName ? null : null}
    </section>
  );
}

/** Dashboard operatore: stesse sezioni di TNC (statistiche di oggi, da richiamare, da effettuare, non rispondono), filtri nelle intestazioni e cronistoria lead. */
export function CallCenter() {
  const { me, module } = useSession();
  const [leads, setLeads] = useState<CrmRecord[]>([]);
  const [contacts, setContacts] = useState<CrmRecord[]>([]);
  const [calls, setCalls] = useState<CrmRecord[]>([]);
  const [planned, setPlanned] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [operators, setOperators] = useState<CrmRecord[]>([]);
  const [zones, setZones] = useState<CrmRecord[]>([]);
  const [settings, setSettings] = useState<CrmRecord | null>(null);
  const [error, setError] = useState('');
  const [locks, setLocks] = useState<Map<string, string>>(new Map());
  const [assignees, setAssignees] = useState<{ id: string; name: string }[]>([]);

  // lead in chiamata da altri operatori: aggiornati ogni 30 secondi
  useEffect(() => {
    const refresh = () =>
      api<{ leadId: string; userId: string; userName: string }[]>('/callcenter/lead-locks')
        .then((l) => setLocks(new Map(l.filter((x) => x.userId !== me?.id).map((x) => [x.leadId, x.userName]))))
        .catch(() => undefined);
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [me?.id]);

  const load = useCallback(async () => {
    const [l, c, k, a, o, op, z, s] = await Promise.all([
      loadAll('Leads'),
      loadAll('Contacts'),
      loadAll('Calls'),
      loadAll('Activities'),
      loadAll('CallOutcomes'),
      loadAll('CallOperators').catch(() => []),
      loadAll('Zones').catch(() => []),
      api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`),
    ]);
    setLeads(l);
    setContacts(c);
    setCalls(k);
    setPlanned(a.filter((x) => x.data.activity_type === 'Chiamata' && x.data.status === 'Pianificata'));
    setOutcomes(o);
    setOperators(op);
    setZones(z);
    setSettings(s.items[0] ?? null);
  }, []);

  useEffect(() => {
    if (!(me?.isAdmin || me?.canProspect)) return;
    api<{ id: string; name: string }[]>('/users').then(setAssignees).catch(() => undefined);
  }, [me?.isAdmin, me?.canProspect]);

  const assign = async (leadId: string, userId: string) => {
    try {
      await api(`/records/Leads/${leadId}`, { method: 'PATCH', body: { data: { call_assigned_to: userId || null } } });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Assegnazione non riuscita');
    }
  };

  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [load]);

  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const leadById = useMemo(() => new Map(leads.map((c) => [c.id, c])), [leads]);
  const effectOf = useMemo(() => new Map(outcomes.map((o) => [o.id, String(o.data.effect)])), [outcomes]);
  const today = new Date().toDateString();
  const todays = calls.filter((c) => c.data.call_start && new Date(String(c.data.call_start)).toDateString() === today);
  const appointments = todays.filter((c) => effectOf.get(String(c.data.outcome_id)) === 'Appuntamento').length;
  const avg = todays.length ? Math.round(todays.reduce((s, c) => s + Number(c.data.duration_sec ?? 0), 0) / todays.length) : 0;
  const hhmmss = new Date(avg * 1000).toISOString().slice(11, 19);

  // operatore e modello zona: limitano i lead visibili come nell'archivio Operatori di TNC
  const operator = operators.find((o) => o.data.user_id === me?.id);
  const zone = zones.find((z) => z.id === operator?.data.zone_id);
  const hotDays = Number(settings?.data.hot_lead_days ?? 3);
  const arrival = (l: CrmRecord) => new Date(String(l.data.arrived_at ?? l.createdAt));
  const isHot = (l: CrmRecord) => Date.now() - arrival(l).getTime() <= hotDays * 86400000;
  const has = (set: Set<string>, v: unknown) => set.has(String(v ?? '').trim().toLowerCase());

  // admin e utenti della ricerca per zona vedono sempre tutta Italia, qualunque sia l'operatore assegnato
  const national = !!me?.canProspect;
  const canAssign = !!me?.isAdmin || !!me?.canProspect;
  const allowed = (l: CrmRecord) => {
    const d = l.data;
    // lead assegnato a un operatore: lo vede solo lui (e chi può assegnare); gli altri operatori no
    const assigned = String(d.call_assigned_to ?? '');
    if (assigned && assigned === me?.id) return true;
    if (assigned && !canAssign) return false;
    if (operator) {
      if (d.customer_type === 'B2B' && operator.data.can_see_b2b === false) return false;
      if (d.customer_type !== 'B2B' && operator.data.can_see_b2c === false) return false;
      const inc = (k: string) => csv(operator.data[k]);
      const reg = new Set<string>([...((operator.data.included_regions as string[]) ?? [])].map((x) => x.toLowerCase()));
      const exr = new Set<string>([...((operator.data.excluded_regions as string[]) ?? [])].map((x) => x.toLowerCase()));
      if (!national && reg.size && !has(reg, d.lead_region)) return false;
      if (!national && has(exr, d.lead_region)) return false;
      for (const [field, key] of [['lead_source', 'sources'], ['product_interest', 'products'], ['campaign', 'campaigns']] as const) {
        const i = inc(`included_${key}`);
        const e = inc(`excluded_${key}`);
        const val = (Array.isArray(d[field]) ? (d[field] as string[]).join(',') : String(d[field] ?? '')).toLowerCase();
        if (i.size && ![...i].some((x) => val.includes(x))) return false;
        if ([...e].some((x) => val.includes(x))) return false;
      }
    }
    if (zone && !national) {
      const regs = new Set<string>(((zone.data.regions as string[]) ?? []).map((x) => x.toLowerCase()));
      const provs = csv(zone.data.provinces);
      const exProvs = csv(zone.data.excluded_provinces);
      if (has(exProvs, d.lead_province)) return false;
      if ((regs.size || provs.size) && !has(regs, d.lead_region) && !has(provs, d.lead_province)) return false;
    }
    return true;
  };

  const phoneOf = (c?: CrmRecord) => String(c?.data.mobile || c?.data.phone || '');
  const str = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
  // ultima chiamata del lead/contatto: prodotto, campagna e fonte "ultimi" come in TNC
  const lastCall = (kind: 'lead' | 'contact', id: string) =>
    calls
      .filter((c) => String(kind === 'lead' ? c.data.lead_id : c.data.contact_id) === id)
      .sort((a, b) => String(b.data.call_start).localeCompare(String(a.data.call_start)))[0];
  const toRow = (lead: CrmRecord | undefined, person: CrmRecord | undefined, at: Date | null, note: string, late: boolean): Row | null => {
    const c = lead ?? person;
    if (!c) return null;
    const d = c.data;
    const last = lastCall(lead ? 'lead' : 'contact', c.id);
    return {
      id: '',
      leadId: lead?.id ?? '',
      assignedTo: lead ? str(d.call_assigned_to) : '',
      path: lead ? `/callcenter/lead/${lead.id}` : `/callcenter/chiamata/${c.id}`,
      hist: { kind: lead ? 'lead' : 'contact', id: c.id },
      hot: lead ? isHot(lead) : null,
      type: String(d.customer_type ?? 'B2C'),
      name: c.label,
      phone: phoneOf(c),
      zip: str(lead ? d.lead_zip : d.mailing_zip),
      city: str(lead ? d.lead_city : d.mailing_city),
      province: str(lead ? d.lead_province : d.mailing_province),
      region: str(d.lead_region),
      product: str(d.product_interest ?? last?.data.product),
      campaign: str(d.campaign),
      source: str(d.lead_source),
      note: note || str(d.description),
      at,
      late,
    };
  };

  const recallRows = (list: CrmRecord[]) =>
    list
      .map((act) => {
        const lead = leadById.get(String(act.data.lead_id));
        if (lead && !allowed(lead)) return null;
        const at = act.data.start ? new Date(String(act.data.start)) : null;
        const r = toRow(lead, contactById.get(String(act.data.contact_id)), at, str(act.data.description), !!at && at.getTime() < Date.now());
        if (r) r.id = act.id;
        return r;
      })
      .filter((r): r is Row => !!r)
      .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  const recall = recallRows(planned.filter((a) => !String(a.data.subject).startsWith('Non risponde')));
  const noAnswer = recallRows(planned.filter((a) => String(a.data.subject).startsWith('Non risponde')));
  const called = new Set(calls.map((c) => String(c.data.lead_id)));
  const toCall = leads
    .filter(
      (l) =>
        phoneOf(l) &&
        l.data.do_not_call !== true &&
        l.data.phone_invalid !== true &&
        l.data.lead_status !== 'Convertito' &&
        l.data.lead_status !== 'Non qualificato' &&
        !called.has(l.id) &&
        allowed(l),
    )
    .sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || arrival(b).getTime() - arrival(a).getTime())
    .map((l) => {
      const r = toRow(l, undefined, arrival(l), '', false)!;
      r.id = l.id;
      return r;
    });

  const callsOf = (r: Row) =>
    calls
      .filter((c) => String(r.hist.kind === 'lead' ? c.data.lead_id : c.data.contact_id) === r.hist.id)
      .sort((a, b) => String(b.data.call_start).localeCompare(String(a.data.call_start)));

  const regions = module('Leads')?.fields.find((x) => x.name === 'lead_region')?.options.values ?? [];

  if (operators.length && operator && operator.data.enabled === false)
    return (
      <div className="cc">
        <h1>Dashboard operatore</h1>
        <div className="error">Il tuo utente è disabilitato come operatore call center.</div>
      </div>
    );

  return (
    <div className="cc">
      <h1>Statistiche chiamate di oggi</h1>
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
      <p>
        <b>Zona assegnata/e</b>: {zone && !national ? zone.label : 'tutte'}
      </p>
      <p className="muted">
        Operatore: {me?.firstName} {me?.lastName}. I lead in blacklist o con numero errato non compaiono nelle liste. Lead caldo = arrivato da al massimo {hotDays} giorni.{' '}
        <Link to="/callcenter/nuovo-lead">Inserimento lead</Link>
      </p>
      <Table title="In evidenza da richiamare" rows={recall} variant="recall" regions={regions} callsOf={callsOf}  locks={locks} assignees={assignees} onAssign={assign} />
      <Table title="Chiamate da effettuare" rows={toCall} variant="toCall" regions={regions} callsOf={callsOf}  locks={locks} assignees={assignees} onAssign={assign} />
      <Table title="In evidenza non rispondono" rows={noAnswer} variant="recall" regions={regions} callsOf={callsOf}  locks={locks} assignees={assignees} onAssign={assign} />
    </div>
  );
}

/** Dettaglio di una chiamata passata (occhio della cronistoria): note modificabili, dati del nominativo e cronistoria. */
export function CallDetail() {
  const id = location.pathname.split('/').pop() as string;
  const [call, setCall] = useState<CrmRecord | null>(null);
  const [person, setPerson] = useState<CrmRecord | null>(null);
  const [history, setHistory] = useState<CrmRecord[]>([]);
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      const c = await api<CrmRecord>(`/records/Calls/${id}`);
      setCall(c);
      setNotes(String(c.data.notes ?? ''));
      const kind = c.data.lead_id ? 'Leads' : 'Contacts';
      const pid = String(c.data.lead_id ?? c.data.contact_id ?? '');
      if (pid) {
        setPerson(await api<CrmRecord>(`/records/${kind}/${pid}`).catch(() => null));
        const all = await loadAll('Calls');
        setHistory(
          all
            .filter((x) => String(kind === 'Leads' ? x.data.lead_id : x.data.contact_id) === pid)
            .sort((a, b) => String(b.data.call_start).localeCompare(String(a.data.call_start))),
        );
      }
    })().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [id]);

  async function save() {
    setMsg('');
    setError('');
    try {
      await api(`/records/Calls/${id}`, { method: 'PATCH', body: { data: { notes } } });
      setMsg('Note salvate.');
    } catch (e: any) {
      setError(e.message ?? 'Errore imprevisto');
    }
  }

  if (!call) return error ? <div className="error">{error}</div> : <div className="muted">Caricamento…</div>;
  const d = person?.data ?? {};
  const outcome = call.refs?.records[String(call.data.outcome_id)]?.label ?? '';
  const next = when(call.data.appointment_at || call.data.callback_at);
  const phone = String(d.mobile || d.phone || '');
  const str = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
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
            <tr><th scope="row">Tipo contatto</th><td>{str(call.data.contact_type)}</td></tr>
            <tr><th scope="row">Numero di telefono</th><td><b>{phone} - {person?.label ?? ''}</b></td></tr>
            <tr><th scope="row">Chiamata iniziata il</th><td>{when(call.data.call_start)}</td></tr>
            <tr><th scope="row">Esito della chiamata</th><td>{outcome}{next ? ` il ${next}` : ''}</td></tr>
            <tr>
              <th scope="row">Note chiamata</th>
              <td>
                <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                {error && <div className="error">{error}</div>}
                {msg && <div className="muted">{msg}</div>}
                <button className="primary" type="button" onClick={save}>
                  Modifica
                </button>{' '}
                <Link to="/callcenter">Torna alla dashboard</Link>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <h2>Informazioni sul nominativo selezionato</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Provenienza</th>
            <th>Tipo</th>
            <th>Campagna</th>
            <th>Fonte</th>
            <th>Prodotto di interesse</th>
            <th>Data arrivo</th>
            <th>Stato</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{str(d.lead_source)}</td>
            <td>{str(d.customer_type)}</td>
            <td>{str(d.campaign)}</td>
            <td>{str(d.lead_source)}</td>
            <td>{str(d.product_interest)}</td>
            <td>{when(d.arrived_at ?? person?.createdAt)}</td>
            <td>{str(d.lead_status)}</td>
          </tr>
        </tbody>
      </table>
      <h2>Cronistoria Lead</h2>
      <HistoryTable calls={history} />
    </div>
  );
}

/** Scheda di chiamata: i campi cambiano con l'esito come in TNC. */
export function CallPage({ kind = 'Contacts' }: { kind?: 'Contacts' | 'Leads' }) {
  const nav = useNavigate();
  const id = location.pathname.split('/').pop() as string;
  const fromNew = new URLSearchParams(location.search).has('nuovo');
  const { module, me } = useSession();
  const [templates, setTemplates] = useState<CrmRecord[]>([]);
  const [contact, setContact] = useState<CrmRecord | null>(null);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<CrmRecord[]>([]);
  const [settings, setSettings] = useState<CrmRecord | null>(null);
  const [startedAt] = useState(() => new Date());
  const [f, setF] = useState<Record<string, string>>({ contact_type: 'B2B' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  // lead in chiamata: un solo operatore alla volta. Il blocco si rinnova ogni minuto e si libera uscendo dalla scheda
  useEffect(() => {
    if (kind !== 'Leads') return;
    let alive = true;
    const renew = () =>
      api(`/callcenter/lead-locks/${id}`, { method: 'POST' }).catch((e) => {
        if (alive && e instanceof ApiError && e.status === 409) {
          alert(`${e.message}. Scegli un altro lead.`);
          nav('/callcenter');
        }
      });
    renew();
    const t = setInterval(renew, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
      const token = getToken();
      fetch(`/api/callcenter/lead-locks/${id}`, { method: 'DELETE', keepalive: true, headers: token ? { authorization: `Bearer ${token}` } : {} }).catch(() => undefined);
    };
  }, [id, kind, nav]);

  useEffect(() => {
    (async () => {
      const [c, o, k, s] = await Promise.all([
        api<CrmRecord>(`/records/${kind}/${id}`),
        loadAll('CallOutcomes'),
        loadAll('Calls'),
        api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`),
      ]);
      setContact(c);
      setOutcomes(o);
      setHistory(k.filter((x) => (kind === 'Leads' ? x.data.lead_id : x.data.contact_id) === id));
      setTemplates((await loadAll('MessageTemplates').catch(() => [])).filter((t) => t.data.active !== false));
      setSettings(s.items[0] ?? null);
      // il menu mostra tutti gli utenti (come in TNC); gli agenti non attivi sono indicati. I blocchi li segnala il sistema
      // e il centralino può forzarli con "Gestisci eccezioni"
      const all = await api<{ id: string; name: string }[]>('/users').catch(() => []);
      const agents = await loadAll('Agents').catch(() => [] as CrmRecord[]);
      const inactive = new Set(agents.filter((a) => a.data.active === false).map((a) => String(a.data.user_id ?? '')));
      setUsers(all.map((u) => (inactive.has(u.id) ? { ...u, name: `${u.name} (non attivo)` } : u)));
    })().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, [id, module, kind]);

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
      ...(kind === 'Leads' ? { lead_id: id, from_new_lead: fromNew || undefined } : { contact_id: id }),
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
      exception_reason: f.exception_reason?.trim() || undefined,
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
  const city = String((kind === 'Leads' ? contact.data.lead_city : contact.data.mailing_city) ?? '');
  // bozze: il testo si prepara qui ma parte solo se l'operatore lo copia/invia; il RPO blocca SMS e chiamate promozionali
  const rpoBlocked = contact.data.do_not_call === true;
  const draftFor = (t: CrmRecord) =>
    String(t.data.body ?? '')
      .replace(/\{nome\}/g, String(contact.data.first_name ?? contact.label))
      .replace(/\{cognome\}/g, String(contact.data.last_name ?? ''))
      .replace(/\{agente\}/g, users.find((u) => u.id === f.agent_id)?.name ?? '')
      .replace(/\{data\}/g, f.appointment_at ? new Date(f.appointment_at).toLocaleString('it-IT') : '');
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
                <option>B2B</option>
                <option>B2C</option>
              </select>,
            )}
            {row('Numero di telefono', <b>{phone} - {contact.label}{city ? ` - ${city}` : ''}</b>)}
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
            {errors.exception_reason && (
              <tr>
                <td colSpan={2}>
                  <div className="cc-exc">
                    {!f.exc_open ? (
                      <button type="button" onClick={() => setF((p) => ({ ...p, exc_open: '1' }))}>
                        Gestisci eccezioni
                      </button>
                    ) : (
                      <>
                        <strong>Gestisci eccezioni</strong>
                        <p className="small">{errors.exception_reason}. L’eccezione viene registrata nella chiamata.</p>
                        <textarea rows={2} placeholder="Motivazione (obbligatoria)" value={f.exception_reason ?? ''} onChange={set('exception_reason')} />
                        <button type="button" className="primary" disabled={(f.exception_reason ?? '').trim().length < 3} onClick={submit}>
                          Forza e inserisci
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            )}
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
          {kind === 'Leads' && contact?.data.cold_lead === true && (
            <p className="cc-cold"><strong>Lead freddo, preso dal web: il cliente non ci conosce.</strong> Dobbiamo presentarci e spiegare cosa facciamo. Se chiede dove abbiamo preso il suo contatto, rispondiamo che lo abbiamo trovato sul web, su Google Maps, e che la sua azienda ha un alto potenziale di risparmio, per questo lo stiamo chiamando.</p>
          )}
          <p>{String(settings?.data.script ?? '')}</p>
          {templates.length > 0 && (
            <>
              <h2>Bozze messaggio</h2>
              <p className="muted small">Non partono da sole: copia il testo e invialo tu.{rpoBlocked ? ' Contatto in blacklist: nessun messaggio promozionale.' : ''}</p>
              {!rpoBlocked &&
                templates
                  .filter((t) => !t.data.outcome_id || t.data.outcome_id === f.outcome_id)
                  .map((t) => (
                    <details key={t.id}>
                      <summary>
                        {String(t.data.channel)} · {t.label}
                      </summary>
                      <textarea readOnly rows={4} value={draftFor(t)} />
                      <button type="button" onClick={() => navigator.clipboard?.writeText(draftFor(t))}>
                        Copia
                      </button>
                    </details>
                  ))}
            </>
          )}
        </aside>
      </div>
      <h2>Cronistoria Lead</h2>
      {fromNew && <p className="muted">Lead appena inserito: la chiamata verrà registrata come “da inserimento lead”. Operatore: {me?.firstName} {me?.lastName}.</p>}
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
