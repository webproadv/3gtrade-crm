import { useEffect, useMemo, useState } from 'react';
import { loadAll, downloadCsv, when, type Users } from './common';
import { api } from '../../api';
import type { CrmRecord } from '../../types';

/** Riepilogo chiamate call center: filtri come TNC, "solo ultima chiamata", stampa ed export. */
export function CallSummary() {
  const [calls, setCalls] = useState<CrmRecord[]>([]);
  const [outcomes, setOutcomes] = useState<CrmRecord[]>([]);
  const [users, setUsers] = useState<Users>([]);
  const [f, setF] = useState({ from: '', to: '', operator: '', outcome: '', type: '', q: '', last: false });
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([loadAll('Calls'), loadAll('CallOutcomes'), api<Users>('/users').catch(() => [])])
      .then(([c, o, u]) => {
        setCalls(c);
        setOutcomes(o);
        setUsers(u);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Errore di caricamento'));
  }, []);

  const rows = useMemo(() => {
    let list = calls.filter((c) => {
      const t = c.data.call_start ? new Date(String(c.data.call_start)) : new Date(c.createdAt);
      if (f.from && t < new Date(f.from)) return false;
      if (f.to && t > new Date(`${f.to}T23:59:59`)) return false;
      if (f.operator && c.ownerId !== f.operator) return false;
      if (f.outcome && c.data.outcome_id !== f.outcome) return false;
      if (f.type && c.data.contact_type !== f.type) return false;
      if (f.q && !`${c.label} ${c.data.notes ?? ''}`.toLowerCase().includes(f.q.toLowerCase())) return false;
      return true;
    });
    list = list.sort((a, b) => String(b.data.call_start ?? b.createdAt).localeCompare(String(a.data.call_start ?? a.createdAt)));
    if (f.last) {
      const seen = new Set<string>();
      list = list.filter((c) => {
        const key = String(c.data.lead_id ?? c.data.contact_id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    return list;
  }, [calls, f]);

  const codeOf = (c: CrmRecord) => outcomes.find((o) => o.id === c.data.outcome_id)?.data.code ?? '';
  const operator = (c: CrmRecord) => users.find((u) => u.id === c.ownerId)?.name ?? c.refs?.users[c.ownerId] ?? '';
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const table = rows.map((c) => [
    c.label,
    when(c.data.call_start),
    operator(c),
    String(c.data.contact_type ?? ''),
    String(codeOf(c)),
    c.refs?.records[String(c.data.outcome_id)]?.label ?? '',
    String(c.data.reason ?? ''),
    Math.round(Number(c.data.duration_sec ?? 0) / 60),
    String(c.data.notes ?? ''),
  ]);
  const head = ['Chiamata', 'Data', 'Operatore', 'Tipo', 'Sigla', 'Esito', 'Motivazione', 'Minuti', 'Note'];

  return (
    <div className="cc">
      <h1>Riepilogo chiamate call center</h1>
      {error && <div className="error">{error}</div>}
      <fieldset className="cc-filters">
        <legend>Filtri</legend>
        <label>Dal<input type="date" value={f.from} onChange={set('from')} /></label>
        <label>Al<input type="date" value={f.to} onChange={set('to')} /></label>
        <label>Operatore
          <select value={f.operator} onChange={set('operator')}>
            <option value="">Tutti</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <label>Esito
          <select value={f.outcome} onChange={set('outcome')}>
            <option value="">Tutti</option>
            {outcomes.map((o) => <option key={o.id} value={o.id}>{o.data.code ? `${o.data.code} · ` : ''}{o.label}</option>)}
          </select>
        </label>
        <label>B2C / B2B
          <select value={f.type} onChange={set('type')}><option value="">Tutti</option><option>B2C</option><option>B2B</option></select>
        </label>
        <label>Cerca<input value={f.q} onChange={set('q')} /></label>
        <label className="inline"><input type="checkbox" checked={f.last} onChange={(e) => setF((p) => ({ ...p, last: e.target.checked }))} /> Solo ultima chiamata</label>
      </fieldset>
      <p>
        Risultati totali: {rows.length}{' '}
        <button type="button" onClick={() => window.print()}>Web / Stampa</button>{' '}
        <button type="button" onClick={() => downloadCsv('riepilogo-chiamate.csv', [head, ...table])}>Excel (CSV)</button>
      </p>
      <table className="table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {table.length === 0 && <tr><td colSpan={head.length} className="muted">Nessuna chiamata.</td></tr>}
          {table.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}
