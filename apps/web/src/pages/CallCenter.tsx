import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, qs } from '../api';
import { formatDate } from '../components/format';
import { useSession } from '../session';
import type { CrmRecord, ListResult } from '../types';
import { csv, loadAll, when } from './callcenter/common';

function Table({ title, rows }: { title: string; rows: { id: string; cells: (string | JSX.Element)[] }[] }) {
  return (
    <section className="cc-box" aria-label={title}>
      <div className="cc-box-head">
        <h2>{title}</h2>
        <span>Risultati totali: {rows.length}</span>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Nominativo</th>
            <th>Telefono</th>
            <th>Città</th>
            <th>Quando</th>
            <th>Note</th>
            <th>Azioni</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                Nessun risultato.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.id}>
              {r.cells.map((c, i) => (
                <td key={i}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Dashboard operatore: stesse sezioni di TNC (statistiche di oggi, da richiamare, da effettuare, non rispondono) e stessi filtri. */
const EMPTY_FILTERS = { kind: '', type: '', city: '', province: '', region: '', from: '', to: '', product: '', campaign: '', source: '', note: '' };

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
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [error, setError] = useState('');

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

  const allowed = (l: CrmRecord) => {
    const d = l.data;
    if (operator) {
      if (d.customer_type === 'B2B' && operator.data.can_see_b2b === false) return false;
      if (d.customer_type !== 'B2B' && operator.data.can_see_b2c === false) return false;
      const inc = (k: string) => csv(operator.data[k]);
      const reg = new Set<string>([...((operator.data.included_regions as string[]) ?? [])].map((x) => x.toLowerCase()));
      const exr = new Set<string>([...((operator.data.excluded_regions as string[]) ?? [])].map((x) => x.toLowerCase()));
      if (reg.size && !has(reg, d.lead_region)) return false;
      if (has(exr, d.lead_region)) return false;
      for (const [field, key] of [['lead_source', 'sources'], ['product_interest', 'products'], ['campaign', 'campaigns']] as const) {
        const i = inc(`included_${key}`);
        const e = inc(`excluded_${key}`);
        const val = (Array.isArray(d[field]) ? (d[field] as string[]).join(',') : String(d[field] ?? '')).toLowerCase();
        if (i.size && ![...i].some((x) => val.includes(x))) return false;
        if ([...e].some((x) => val.includes(x))) return false;
      }
    }
    if (zone) {
      const regs = new Set<string>(((zone.data.regions as string[]) ?? []).map((x) => x.toLowerCase()));
      const provs = csv(zone.data.provinces);
      const exProvs = csv(zone.data.excluded_provinces);
      if (has(exProvs, d.lead_province)) return false;
      if ((regs.size || provs.size) && !has(regs, d.lead_region) && !has(provs, d.lead_province)) return false;
    }
    return true;
  };

  const f = filters;
  const text = (v: unknown) => String(Array.isArray(v) ? v.join(' ') : (v ?? '')).toLowerCase();
  const passes = (l: CrmRecord) => {
    const d = l.data;
    if (!allowed(l)) return false;
    if (f.kind === 'caldo' && !isHot(l)) return false;
    if (f.kind === 'freddo' && isHot(l)) return false;
    if (f.type && d.customer_type !== f.type) return false;
    if (f.city && !text(d.lead_city).includes(f.city.toLowerCase())) return false;
    if (f.province && !text(d.lead_province).includes(f.province.toLowerCase())) return false;
    if (f.region && d.lead_region !== f.region) return false;
    if (f.from && arrival(l) < new Date(f.from)) return false;
    if (f.to && arrival(l) > new Date(`${f.to}T23:59:59`)) return false;
    if (f.product && !text(d.product_interest).includes(f.product.toLowerCase())) return false;
    if (f.campaign && !text(d.campaign).includes(f.campaign.toLowerCase())) return false;
    if (f.source && !text(d.lead_source).includes(f.source.toLowerCase())) return false;
    if (f.note && !text(`${d.description ?? ''} ${d.contact_notes ?? ''}`).includes(f.note.toLowerCase())) return false;
    return true;
  };

  const phoneOf = (c?: CrmRecord) => String(c?.data.mobile || c?.data.phone || '');
  const callLink = (path: string) => (
    <Link className="cc-call" to={path}>
      Chiama
    </Link>
  );
  const rowFor = (act: CrmRecord) => {
    const lead = leadById.get(String(act.data.lead_id));
    const c = lead ?? contactById.get(String(act.data.contact_id));
    if (lead && !passes(lead)) return null;
    const city = lead ? lead.data.lead_city : c?.data.mailing_city;
    const path = lead ? `/callcenter/lead/${lead.id}` : c ? `/callcenter/chiamata/${c.id}` : '';
    return {
      id: act.id,
      cells: [c?.label ?? '—', phoneOf(c), String(city ?? ''), when(act.data.start), String(act.data.description ?? ''), path ? callLink(path) : ''],
    };
  };
  const rows = (list: CrmRecord[]) => list.map(rowFor).filter((r): r is NonNullable<typeof r> => !!r);
  const recall = rows(planned.filter((a) => !String(a.data.subject).startsWith('Non risponde')));
  const noAnswer = rows(planned.filter((a) => String(a.data.subject).startsWith('Non risponde')));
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
        passes(l),
    )
    .sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || arrival(b).getTime() - arrival(a).getTime())
    .map((l) => ({
      id: l.id,
      cells: [
        `${l.label}${isHot(l) ? ' 🔥' : ''}`,
        phoneOf(l),
        String(l.data.lead_city ?? ''),
        formatDate(arrival(l).toISOString()),
        String(l.data.description ?? ''),
        callLink(`/callcenter/lead/${l.id}`),
      ],
    }));

  const regions = module('Leads')?.fields.find((x) => x.name === 'lead_region')?.options.values ?? [];
  const setF = (k: keyof typeof EMPTY_FILTERS) => (e: { target: { value: string } }) => setFilters((p) => ({ ...p, [k]: e.target.value }));

  if (operators.length && operator && operator.data.enabled === false)
    return (
      <div className="cc">
        <h1>Dashboard operatore</h1>
        <div className="error">Il tuo utente è disabilitato come operatore call center.</div>
      </div>
    );

  return (
    <div className="cc">
      <h1>Dashboard operatore</h1>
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
      <p className="muted">
        Operatore: {me?.firstName} {me?.lastName}
        {zone ? ` · zona ${zone.label}` : ''}. I lead in blacklist o con numero errato non compaiono nelle liste. Lead caldo = arrivato da al massimo {hotDays} giorni.{' '}
        <Link to="/callcenter/nuovo-lead">Inserimento lead</Link>
      </p>
      <fieldset className="cc-filters">
        <legend>Filtri</legend>
        <label>
          Tipo lead
          <select value={f.kind} onChange={setF('kind')}>
            <option value="">Tutti</option>
            <option value="caldo">Caldo</option>
            <option value="freddo">Freddo</option>
          </select>
        </label>
        <label>
          B2C / B2B
          <select value={f.type} onChange={setF('type')}>
            <option value="">Tutti</option>
            <option>B2C</option>
            <option>B2B</option>
          </select>
        </label>
        <label>
          Città
          <input value={f.city} onChange={setF('city')} />
        </label>
        <label>
          Provincia
          <input value={f.province} onChange={setF('province')} />
        </label>
        <label>
          Regione
          <select value={f.region} onChange={setF('region')}>
            <option value="">Tutte</option>
            {regions.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label>
          Arrivo dal
          <input type="date" value={f.from} onChange={setF('from')} />
        </label>
        <label>
          al
          <input type="date" value={f.to} onChange={setF('to')} />
        </label>
        <label>
          Prodotto
          <input value={f.product} onChange={setF('product')} />
        </label>
        <label>
          Campagna
          <input value={f.campaign} onChange={setF('campaign')} />
        </label>
        <label>
          Fonte
          <input value={f.source} onChange={setF('source')} />
        </label>
        <label>
          Note
          <input value={f.note} onChange={setF('note')} />
        </label>
        <button type="button" onClick={() => setFilters(EMPTY_FILTERS)}>
          Azzera filtri
        </button>
      </fieldset>
      <Table title="In evidenza da richiamare" rows={recall} />
      <Table title="Chiamate da effettuare" rows={toCall} />
      <Table title="In evidenza non rispondono" rows={noAnswer} />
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
  const [f, setF] = useState<Record<string, string>>({ contact_type: 'B2C' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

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
      setUsers(await api<{ id: string; name: string }[]>('/users').catch(() => []));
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
                <option>B2C</option>
                <option>B2B</option>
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
