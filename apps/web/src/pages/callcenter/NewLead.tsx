import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, qs } from '../../api';
import { useSession } from '../../session';
import type { CrmRecord, ListResult } from '../../types';
import { loadAll, when } from './common';

const s = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
const digits = (v: string) => v.replace(/\D/g, '');

/** Chiamata da nuovo contatto (come TNC): si inseriscono i dati, l'esito e le note e con un solo pulsante si registrano lead e chiamata. */
export function NewLead() {
  const nav = useNavigate();
  const { me } = useSession();
  const [startedAt] = useState(() => new Date());
  const [f, setF] = useState<Record<string, string>>({ contact_type: 'B2C' });
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [script, setScript] = useState('');
  const [known, setKnown] = useState<{ city: string; province: string; region: string } | null>(null);
  const [existing, setExisting] = useState<CrmRecord | null>(null);
  const [history, setHistory] = useState<CrmRecord[]>([]);
  const [leadId, setLeadId] = useState(''); // lead già creato se la chiamata è stata rifiutata: non si duplica
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    (async () => {
      const [o, st] = await Promise.all([loadAll('CallOutcomes'), api<ListResult>(`/records/CallSettings${qs({ pageSize: 1 })}`)]);
      setOutcomes(o.filter((x) => /nuovo lead/i.test(x.label)));
      setScript(s(st.items[0]?.data.script));
      setUsers(await api<{ id: string; name: string }[]>('/users').catch(() => []));
    })().catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, []);

  // CAP: se esiste già un lead con quel CAP si ricavano comune, provincia e regione
  const zip = digits(f.zip ?? '');
  useEffect(() => {
    setKnown(null);
    if (zip.length !== 5) return;
    let live = true;
    api<ListResult>(`/records/Leads${qs({ filter: { lead_zip: zip }, pageSize: 1 })}`)
      .then((r) => {
        const d = r.items[0]?.data;
        if (live && d?.lead_city) setKnown({ city: s(d.lead_city), province: s(d.lead_province), region: s(d.lead_region) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [zip]);

  // numero già presente: mostra il lead e la sua cronistoria invece di crearne un doppione
  const phone = digits(f.phone ?? '');
  useEffect(() => {
    setExisting(null);
    setHistory([]);
    if (phone.length < 6) return;
    let live = true;
    (async () => {
      for (const field of ['phone', 'mobile']) {
        const r = await api<ListResult>(`/records/Leads${qs({ filter: { [field]: f.phone.trim() }, pageSize: 1 })}`);
        if (r.items[0]) {
          const calls = await loadAll('Calls', { filter: { lead_id: r.items[0].id } });
          if (live) {
            setExisting(r.items[0]);
            setHistory(calls);
          }
          return;
        }
      }
    })().catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const outcome = outcomes.find((o) => o.id === f.outcome_id);
  const effect = s(outcome?.data.effect);
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);
  const iso = (v?: string) => (v ? new Date(v).toISOString() : undefined);

  async function submit() {
    setError('');
    setErrors({});
    if (existing) {
      setError('Questo numero è già in archivio: apri la scheda del lead per registrare la chiamata.');
      return;
    }
    try {
      let id = leadId;
      if (!id) {
        const city = known?.city ?? f.city;
        const lead: Record<string, unknown> = {
          first_name: f.first_name,
          last_name: f.last_name,
          customer_type: f.contact_type,
          phone: f.phone || undefined,
          email: f.email || undefined,
          lead_zip: zip || undefined,
          lead_city: city || undefined,
          lead_province: (known?.province ?? f.province) || undefined,
          lead_region: (known?.region ?? f.region) || undefined,
          lead_source: 'Call center',
          lead_status: 'Da contattare',
          arrived_at: new Date().toISOString(),
        };
        for (const k of Object.keys(lead)) if (lead[k] === undefined || lead[k] === '') delete lead[k];
        id = (await api<{ id: string }>('/records/Leads', { method: 'POST', body: { data: lead } })).id;
        setLeadId(id);
      }
      const data: Record<string, unknown> = {
        subject: `Chiamata a ${[f.first_name, f.last_name].filter(Boolean).join(' ') || 'nuovo contatto'}`,
        lead_id: id,
        from_new_lead: true,
        contact_type: f.contact_type,
        outcome_id: f.outcome_id,
        direction: 'Uscita',
        call_start: startedAt.toISOString(),
        duration_sec: Math.round((Date.now() - startedAt.getTime()) / 1000),
        callback_at: iso(f.callback_at),
        agent_id: f.agent_id || undefined,
        appointment_at: iso(f.appointment_at),
        product: f.product || undefined,
        call_agent_first: f.call_agent_first === 'Si' ? true : undefined,
        backoffice_notes: f.backoffice_notes || undefined,
        notes: f.notes || undefined,
      };
      for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
      await api('/records/Calls', { method: 'POST', body: { data } });
      nav('/callcenter');
    } catch (e: any) {
      setErrors(e.errors ?? {});
      setError(e.message ?? 'Errore imprevisto');
    }
  }

  const row = (label: string, el: JSX.Element) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{el}</td>
    </tr>
  );
  const info = existing?.data;
  return (
    <div className="cc">
      <div className="cc-call-grid">
        <table className="cc-form">
          <thead>
            <tr>
              <th colSpan={2}>Chiamata da nuovo contatto</th>
            </tr>
          </thead>
          <tbody>
            {row('Tipo contatto', <select value={f.contact_type} onChange={set('contact_type')}><option>B2C</option><option>B2B</option></select>)}
            {row('Numero di telefono', <div><input value={f.phone ?? ''} onChange={set('phone')} inputMode="tel" />{err('phone')}</div>)}
            {row('Nome', <div><input value={f.first_name ?? ''} onChange={set('first_name')} />{err('first_name')}</div>)}
            {row('Cognome', <div><input value={f.last_name ?? ''} onChange={set('last_name')} />{err('last_name')}</div>)}
            {row('Email', <div><input value={f.email ?? ''} onChange={set('email')} />{err('email')}</div>)}
            {row(
              'CAP',
              <div>
                <input value={f.zip ?? ''} onChange={set('zip')} placeholder="CAP.." maxLength={5} inputMode="numeric" />
                {known && <div className="muted small">{known.city}{known.province ? ` (${known.province})` : ''}{known.region ? ` - ${known.region}` : ''}</div>}
              </div>,
            )}
            {zip.length === 5 && !known &&
              row(
                'Comune / Prov. / Regione',
                <div className="cc-inline3">
                  <input placeholder="Comune" value={f.city ?? ''} onChange={set('city')} />
                  <input placeholder="Prov." maxLength={2} value={f.province ?? ''} onChange={set('province')} />
                  <input placeholder="Regione" value={f.region ?? ''} onChange={set('region')} />
                </div>,
              )}
            {row('Chiamata iniziata il', <span>{startedAt.toLocaleString('it-IT')}</span>)}
            {row(
              'Esito della chiamata',
              <div>
                <select value={f.outcome_id ?? ''} onChange={set('outcome_id')}>
                  <option value="">Esito..</option>
                  {outcomes.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
                {err('outcome_id')}
              </div>,
            )}
            {row('Operatore', <select value={me?.id ?? ''} disabled><option value={me?.id ?? ''}>{me?.firstName} {me?.lastName}</option></select>)}
            {effect === 'Appuntamento' && (
              <>
                {row('Agente', <div>
                  <select value={f.agent_id ?? ''} onChange={set('agent_id')}>
                    <option value="">Seleziona..</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                  {err('agent_id')}
                </div>)}
                {row('Prodotto di interesse', <input value={f.product ?? ''} onChange={set('product')} />)}
                {row('Chiamare prima agente', <select value={f.call_agent_first ?? 'No'} onChange={set('call_agent_first')}><option>No</option><option>Si</option></select>)}
                {row('Appuntamento fissato il', <div><input type="datetime-local" value={f.appointment_at ?? ''} onChange={set('appointment_at')} />{err('appointment_at')}</div>)}
              </>
            )}
            {effect === 'Richiamare' && row('Da richiamare il', <div><input type="datetime-local" value={f.callback_at ?? ''} onChange={set('callback_at')} />{err('callback_at')}</div>)}
            {(effect === 'Appuntamento' || effect === 'Richiamare') && row('Note backoffice', <input value={f.backoffice_notes ?? ''} onChange={set('backoffice_notes')} />)}
            {row('Note chiamata', <textarea rows={4} placeholder="Note.." value={f.notes ?? ''} onChange={set('notes')} />)}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                {error && <div className="error">{error}</div>}
                {existing && <div className="error">Numero già in archivio: <Link to={`/callcenter/lead/${existing.id}`}>apri la scheda di {existing.label}</Link></div>}
                <button className="primary" type="button" onClick={submit}>Inserisci dati e termina chiamata</button>{' '}
                <Link to="/callcenter">Annulla</Link>
              </td>
            </tr>
          </tfoot>
        </table>
        <aside className="cc-script">
          <h2>Script chiamata</h2>
          <p>{script}</p>
        </aside>
      </div>
      <h2>Informazioni sul nominativo selezionato</h2>
      <table className="table">
        <thead>
          <tr><th>Provenienza</th><th>ID Marketing</th><th>Tipo</th><th>Campagna</th><th>Fonte</th><th>Prodotto di interesse</th><th>Leva commerciale</th><th>Data arrivo</th><th>Stato</th></tr>
        </thead>
        <tbody>
          {!info && <tr><td colSpan={9} className="muted">Nessuna informazione da mostrare</td></tr>}
          {info && (
            <tr>
              <td>{s(info.lead_source)}</td><td>{s(info.lead_number)}</td><td>{s(info.customer_type)}</td><td>{s(info.campaign)}</td><td>{s(info.lead_source)}</td>
              <td>{s(info.product_interest)}</td><td>{s(info.commercial_lever)}</td><td>{when(info.arrived_at)}</td><td>{s(info.lead_status)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <h2>Cronistoria Lead</h2>
      <table className="table">
        <thead>
          <tr><th>Entrata/Uscita</th><th>Data chiamata</th><th>Minuti</th><th>Operatore</th><th>Esito</th><th>Data prossima attività</th><th>Note</th></tr>
        </thead>
        <tbody>
          {history.length === 0 && <tr><td colSpan={7} className="muted">Nessuna cronostoria da mostrare</td></tr>}
          {history.map((h) => (
            <tr key={h.id}>
              <td>{s(h.data.direction)}</td><td>{when(h.data.call_start)}</td><td>{Math.round(Number(h.data.duration_sec ?? 0) / 60)}</td>
              <td>{h.refs?.users[h.ownerId] ?? ''}</td><td>{h.refs?.records[s(h.data.outcome_id)]?.label ?? ''}</td>
              <td>{when(h.data.appointment_at || h.data.callback_at)}</td><td>{s(h.data.notes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
