import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { useSession } from '../../session';

/** Inserimento Lead: crea il lead e passa alla scheda di chiamata (esiti "nuovo lead"). */
export function NewLead() {
  const nav = useNavigate();
  const { module } = useSession();
  const [f, setF] = useState<Record<string, string>>({ customer_type: 'B2C', lead_source: 'Call center' });
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const mod = module('Leads');
  const regions = mod?.fields.find((x) => x.name === 'lead_region')?.options.values ?? [];
  const products = mod?.fields.find((x) => x.name === 'product_interest')?.options.values ?? [];
  const sources = mod?.fields.find((x) => x.name === 'lead_source')?.options.values ?? [];
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const err = (k: string) => (errors[k] ? <div className="error">{errors[k]}</div> : null);

  async function submit() {
    setError('');
    setErrors({});
    const data: Record<string, unknown> = {
      first_name: f.first_name,
      last_name: f.last_name,
      customer_type: f.customer_type,
      phone: f.phone || undefined,
      mobile: f.mobile || undefined,
      email: f.email || undefined,
      lead_city: f.city || undefined,
      lead_province: f.province || undefined,
      lead_region: f.region || undefined,
      lead_street: f.street || undefined,
      lead_source: f.lead_source || undefined,
      campaign: f.campaign || undefined,
      commercial_lever: f.lever || undefined,
      product_interest: f.product ? [f.product] : undefined,
      description: f.description || undefined,
      lead_status: 'Da contattare',
      arrived_at: new Date().toISOString(),
    };
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    try {
      const created = await api<{ id: string }>('/records/Leads', { method: 'POST', body: { data } });
      nav(`/callcenter/lead/${created.id}?nuovo=1`);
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
  return (
    <div className="cc">
      <h1>Inserimento lead</h1>
      <table className="cc-form">
        <thead>
          <tr>
            <th colSpan={2}>Nuovo lead</th>
          </tr>
        </thead>
        <tbody>
          {row('Tipo contatto', <select value={f.customer_type} onChange={set('customer_type')}><option>B2C</option><option>B2B</option></select>)}
          {row('Nome', <div><input value={f.first_name ?? ''} onChange={set('first_name')} />{err('first_name')}</div>)}
          {row('Cognome', <div><input value={f.last_name ?? ''} onChange={set('last_name')} />{err('last_name')}</div>)}
          {row('Telefono', <div><input value={f.phone ?? ''} onChange={set('phone')} />{err('phone')}</div>)}
          {row('Cellulare', <input value={f.mobile ?? ''} onChange={set('mobile')} />)}
          {row('Email', <div><input value={f.email ?? ''} onChange={set('email')} />{err('email')}</div>)}
          {row('Indirizzo', <input value={f.street ?? ''} onChange={set('street')} />)}
          {row('Città', <input value={f.city ?? ''} onChange={set('city')} />)}
          {row('Provincia', <input value={f.province ?? ''} onChange={set('province')} maxLength={2} />)}
          {row('Regione', <select value={f.region ?? ''} onChange={set('region')}><option value="" />{regions.map((r) => <option key={r}>{r}</option>)}</select>)}
          {row('Fonte', <select value={f.lead_source ?? ''} onChange={set('lead_source')}>{sources.map((r) => <option key={r}>{r}</option>)}</select>)}
          {row('Campagna', <input value={f.campaign ?? ''} onChange={set('campaign')} />)}
          {row('Leva commerciale', <input value={f.lever ?? ''} onChange={set('lever')} />)}
          {row('Prodotto di interesse', <select value={f.product ?? ''} onChange={set('product')}><option value="" />{products.map((r) => <option key={r}>{r}</option>)}</select>)}
          {row('Note', <textarea rows={3} value={f.description ?? ''} onChange={set('description')} />)}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>
              {error && <div className="error">{error}</div>}
              <button className="primary" type="button" onClick={submit}>
                Inserisci lead e chiama
              </button>{' '}
              <Link to="/callcenter">Annulla</Link>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
