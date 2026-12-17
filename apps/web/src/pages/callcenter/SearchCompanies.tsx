import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useSession } from '../../session';

type Result = {
  created: number;
  duplicates: number[];
  invalid: { row: number; reason: string }[];
  found: number;
  selected: { name?: string; score: number; reason?: string }[];
};

/** Ricerca di aziende per zona e tipologia (Google Maps) con valutazione del potenziale fotovoltaico: riservata. */
export function SearchCompanies() {
  const { me } = useSession();
  const [zone, setZone] = useState('');
  const [type, setType] = useState('');
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [res, setRes] = useState<Result | null>(null);

  if (!me?.canProspect) return <div className="cc-page"><p className="muted">Funzione non disponibile per il tuo profilo.</p></div>;

  const run = async () => {
    setBusy(true);
    setError('');
    setRes(null);
    try {
      setRes(await api<Result>('/callcenter/lists/search', { method: 'POST', body: { zone: zone.trim(), type: type.trim(), count } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cc-page">
      <h1>Cerca per zona e tipologia</h1>
      <p className="muted">Cerca le aziende con Google Maps, valuta il potenziale per il fotovoltaico e inserisce le migliori tra le chiamate da effettuare (solo quelle con telefono, senza duplicare i numeri già presenti). Ogni ricerca consuma crediti: usala con misura.</p>
      <table className="cc-form">
        <tbody>
          <tr><th>Zona</th><td><input value={zone} onChange={(e) => setZone(e.target.value)} placeholder="Es. Modena e provincia" aria-label="Zona" /></td></tr>
          <tr><th>Tipologia di azienda</th><td><input value={type} onChange={(e) => setType(e.target.value)} placeholder="Es. aziende agricole, logistica, produzione alimentare" aria-label="Tipologia di azienda" /></td></tr>
          <tr><th>Numero di contatti</th><td><input type="number" min={1} max={40} value={count} onChange={(e) => setCount(Math.max(1, Math.min(40, Number(e.target.value) || 1)))} aria-label="Numero di contatti" /><div className="muted small">Massimo 40 per ricerca.</div></td></tr>
        </tbody>
        <tfoot>
          <tr><td colSpan={2}>
            {error && <div className="error">{error}</div>}
            <button className="primary" type="button" disabled={busy || zone.trim().length < 2 || type.trim().length < 2} onClick={run}>{busy ? 'Ricerca in corso…' : 'Cerca e inserisci'}</button>
          </td></tr>
        </tfoot>
      </table>

      {res && (
        <div className="cc-result">
          <h2 style={{ marginTop: 20 }}>Ricerca completata</h2>
          <p>Aziende trovate con telefono: <strong>{res.found}</strong>. Inserite tra le chiamate da effettuare: <strong>{res.created}</strong>{res.duplicates.length > 0 ? `, già presenti: ${res.duplicates.length}` : ''}{res.invalid.length > 0 ? `, non valide: ${res.invalid.length}` : ''}.</p>
          {res.selected.length > 0 && (
            <table className="cc-table">
              <thead><tr><th>Azienda</th><th>Potenziale</th><th>Motivo</th></tr></thead>
              <tbody>{res.selected.map((s, i) => <tr key={i}><td>{s.name}</td><td>{s.score}/10</td><td>{s.reason}</td></tr>)}</tbody>
            </table>
          )}
          <p><Link to="/callcenter">Vai alle chiamate da effettuare</Link></p>
        </div>
      )}
    </div>
  );
}
