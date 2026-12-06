import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../../session';
import type { CrmRecord } from '../../types';
import { loadAll } from './common';

/**
 * Ricerca per zona: selezione di regione, provincia o comune sui lead e sugli agenti.
 * Versione semplificata rispetto alla "Ricerca su mappa" di TNC: niente disegno d'area né ricerca per distanza
 * (richiedono geocodifica e una mappa, non ancora collegate).
 */
export function ZoneSearch() {
  const { module } = useSession();
  const [leads, setLeads] = useState<CrmRecord[]>([]);
  const [agents, setAgents] = useState<CrmRecord[]>([]);
  const [region, setRegion] = useState('');
  const [province, setProvince] = useState('');
  const [city, setCity] = useState('');
  const regions = module('Leads')?.fields.find((x) => x.name === 'lead_region')?.options.values ?? [];

  useEffect(() => {
    void Promise.all([loadAll('Leads'), loadAll('Agents').catch(() => [])]).then(([l, a]) => {
      setLeads(l);
      setAgents(a);
    });
  }, []);

  const hit = leads.filter(
    (l) =>
      (!region || l.data.lead_region === region) &&
      (!province || String(l.data.lead_province ?? '').toLowerCase() === province.toLowerCase()) &&
      (!city || String(l.data.lead_city ?? '').toLowerCase().includes(city.toLowerCase())),
  );
  const near = agents.filter((a) => a.data.active !== false && (!region || ((a.data.regions as string[]) ?? []).includes(region)));

  return (
    <div className="cc">
      <h1>Ricerca per zona</h1>
      <p className="muted">
        Seleziona regione, provincia o comune. Per escludere zone dalle liste di un operatore usa i{' '}
        <Link to="/m/Zones">Modelli zone</Link> (campo “Province escluse”).
      </p>
      <fieldset className="cc-filters">
        <legend>Zona</legend>
        <label>Regione<select value={region} onChange={(e) => setRegion(e.target.value)}><option value="">Tutte</option>{regions.map((r) => <option key={r}>{r}</option>)}</select></label>
        <label>Provincia (sigla)<input value={province} maxLength={2} onChange={(e) => setProvince(e.target.value)} /></label>
        <label>Comune<input value={city} onChange={(e) => setCity(e.target.value)} /></label>
      </fieldset>
      <p>Lead trovati: <b>{hit.length}</b> · Agenti operativi nella zona: <b>{near.length}</b>{near.length ? ` (${near.map((a) => a.label).join(', ')})` : ''}</p>
      <table className="table">
        <thead><tr><th>Lead</th><th>Telefono</th><th>Città</th><th>Prov.</th><th>Regione</th><th>Stato</th><th /></tr></thead>
        <tbody>
          {hit.length === 0 && <tr><td colSpan={7} className="muted">Nessun lead nella zona.</td></tr>}
          {hit.slice(0, 500).map((l) => (
            <tr key={l.id}>
              <td>{l.label}</td><td>{String(l.data.mobile || l.data.phone || '')}</td><td>{String(l.data.lead_city ?? '')}</td>
              <td>{String(l.data.lead_province ?? '')}</td><td>{String(l.data.lead_region ?? '')}</td><td>{String(l.data.lead_status ?? '')}</td>
              <td><Link className="cc-call" to={`/callcenter/lead/${l.id}`}>Chiama</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
      {hit.length > 500 && <p className="muted">Mostrati i primi 500 su {hit.length}: restringi la zona.</p>}
    </div>
  );
}
