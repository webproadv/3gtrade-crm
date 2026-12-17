import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';

/** Campi del lead che una colonna del file può riempire, con i nomi di intestazione riconosciuti in automatico. */
const TARGETS: { key: string; label: string; match: RegExp }[] = [
  { key: 'company', label: 'Ragione sociale', match: /ragione|azienda|societ|company|denominazione|nome impresa/i },
  { key: 'first_name', label: 'Nome referente', match: /^nome( referente)?$|first/i },
  { key: 'last_name', label: 'Cognome referente', match: /cognome|referente|last/i },
  { key: 'phone', label: 'Telefono', match: /^tel|telefono|phone|fisso/i },
  { key: 'mobile', label: 'Cellulare', match: /cell|mobile|mobil/i },
  { key: 'email', label: 'Email', match: /e-?mail|pec|posta/i },
  { key: 'vat_number', label: 'Partita IVA', match: /p\.? ?iva|partita|vat/i },
  { key: 'website', label: 'Sito web', match: /sito|web|url/i },
  { key: 'lead_street', label: 'Indirizzo', match: /indirizzo|via\b|street/i },
  { key: 'lead_city', label: 'Città', match: /citt|comune|city/i },
  { key: 'lead_zip', label: 'CAP', match: /cap|zip/i },
  { key: 'lead_province', label: 'Provincia', match: /prov/i },
  { key: 'lead_region', label: 'Regione', match: /regione|region/i },
  { key: 'description', label: 'Note', match: /note|descrizione/i },
];

/** Legge un CSV (separatore , ; o tab, campi tra virgolette). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = [';', '\t', ','].map((s) => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

type Result = { created: number; duplicates: number[]; invalid: { row: number; reason: string }[] };

export function LoadLists() {
  const [name, setName] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [table, setTable] = useState<string[][]>([]);
  const [map, setMap] = useState<Record<string, number>>({}); // campo → indice di colonna (-1 = nessuna)
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  const load = (rows: string[][], fallbackName: string) => {
    const clean = rows.map((r) => r.map((c) => String(c ?? '').trim()));
    if (clean.length < 2) { setError('Il file non contiene righe da importare'); return; }
    const head = clean[0];
    const m: Record<string, number> = {};
    const used = new Set<number>();
    for (const t of TARGETS) {
      const i = head.findIndex((h, idx) => !used.has(idx) && t.match.test(h));
      m[t.key] = i;
      if (i >= 0) used.add(i);
    }
    setTable(clean);
    setMap(m);
    setResult(null);
    setError('');
    setName((n) => n || fallbackName);
  };

  const onFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const base = file.name.replace(/\.[^.]+$/, '');
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import('read-excel-file/browser');
        load((await readSheet(file)).map((r) => r.map((c) => (c instanceof Date ? c.toLocaleDateString('it-IT') : String(c ?? '')))), base);
      } else if (/\.(csv|txt|tsv)$/i.test(file.name)) load(parseCsv(await file.text()), base);
      else setError('Formato non supportato: usa un file .csv o .xlsx');
    } catch {
      setError('Impossibile leggere il file');
    } finally {
      setBusy(false);
    }
  };

  const onSheet = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ text: string }>('/callcenter/lists/sheet', { method: 'POST', body: { url: sheetUrl } });
      load(parseCsv(r.text), 'Foglio Google');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const body = table.slice(1);
  const rows = body.map((r) => {
    const o: Record<string, string> = {};
    for (const [k, i] of Object.entries(map)) if (i >= 0 && r[i]) o[k] = r[i];
    return o;
  });
  const hasName = map.company >= 0 || map.last_name >= 0;
  const hasPhone = map.phone >= 0 || map.mobile >= 0;
  const ready = rows.length > 0 && hasName && hasPhone && name.trim();

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<Result>('/callcenter/lists/import', { method: 'POST', body: { listName: name.trim(), rows } });
      setResult(r);
      setTable([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cc-page">
      <h1>Carica Liste aziende</h1>
      <p className="muted">Carica un elenco di aziende da contattare: ogni riga diventa un lead “Da contattare” e compare tra le chiamate da effettuare. I numeri già presenti in archivio non vengono duplicati.</p>

      <table className="cc-form">
        <tbody>
          <tr>
            <th>File CSV o Excel</th>
            <td><input type="file" accept=".csv,.tsv,.txt,.xlsx" disabled={busy} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} aria-label="File CSV o Excel" /></td>
          </tr>
          <tr>
            <th>Foglio Google</th>
            <td>
              <input value={sheetUrl} onChange={(e) => setSheetUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" aria-label="Link foglio Google" />{' '}
              <button type="button" disabled={busy || !sheetUrl.trim()} onClick={onSheet}>Carica foglio</button>
              <div className="muted small">Il foglio deve essere condiviso con “chiunque abbia il link può visualizzare”. Si legge la scheda indicata nel link.</div>
            </td>
          </tr>
        </tbody>
      </table>
      {error && <div className="error">{error}</div>}

      {table.length > 0 && (
        <>
          <h2 style={{ marginTop: 20 }}>Colonne</h2>
          <p className="muted">Righe trovate: {body.length}. Controlla a quale campo corrisponde ogni colonna (servono ragione sociale e un telefono).</p>
          <table className="cc-form">
            <tbody>
              <tr>
                <th>Nome della lista</th>
                <td><input value={name} onChange={(e) => setName(e.target.value)} aria-label="Nome della lista" /><div className="muted small">Diventa la campagna dei lead importati.</div></td>
              </tr>
              {TARGETS.map((t) => (
                <tr key={t.key}>
                  <th>{t.label}</th>
                  <td>
                    <select value={map[t.key] ?? -1} onChange={(e) => setMap({ ...map, [t.key]: Number(e.target.value) })} aria-label={t.label}>
                      <option value={-1}>— non importare —</option>
                      {table[0].map((h, i) => <option key={i} value={i}>{h || `Colonna ${i + 1}`}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2 style={{ marginTop: 20 }}>Anteprima</h2>
          <table className="cc-table">
            <thead><tr>{TARGETS.filter((t) => map[t.key] >= 0).map((t) => <th key={t.key}>{t.label}</th>)}</tr></thead>
            <tbody>
              {rows.slice(0, 5).map((r, i) => (
                <tr key={i}>{TARGETS.filter((t) => map[t.key] >= 0).map((t) => <td key={t.key}>{r[t.key]}</td>)}</tr>
              ))}
            </tbody>
          </table>
          {!hasName && <div className="error">Associa una colonna alla ragione sociale.</div>}
          {!hasPhone && <div className="error">Associa una colonna al telefono o al cellulare.</div>}
          <p>
            <button className="primary" type="button" disabled={busy || !ready} onClick={submit}>Importa {rows.length} aziende</button>{' '}
            <button type="button" disabled={busy} onClick={() => setTable([])}>Annulla</button>
          </p>
        </>
      )}

      {result && (
        <div className="cc-result">
          <h2>Importazione completata</h2>
          <p><strong>{result.created}</strong> aziende aggiunte alle chiamate da effettuare.</p>
          {result.duplicates.length > 0 && <p>{result.duplicates.length} già presenti (stesso numero), saltate: righe {result.duplicates.slice(0, 30).join(', ')}{result.duplicates.length > 30 ? '…' : ''}</p>}
          {result.invalid.length > 0 && (
            <>
              <p>{result.invalid.length} righe non importate:</p>
              <ul>{result.invalid.slice(0, 30).map((x) => <li key={x.row}>riga {x.row}: {x.reason}</li>)}</ul>
            </>
          )}
          <Link to="/callcenter">Vai alle chiamate da effettuare</Link>
        </div>
      )}
    </div>
  );
}
