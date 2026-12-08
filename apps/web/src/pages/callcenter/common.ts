import { api, qs } from '../../api';
import type { CrmRecord, ListResult } from '../../types';

/** Carica tutte le pagine di un modulo (l'API limita a 200 righe per pagina). */
export async function loadAll(module: string, extra: Record<string, unknown> = {}) {
  const items: CrmRecord[] = [];
  for (let page = 1; ; page++) {
    const r = await api<ListResult>(`/records/${module}${qs({ pageSize: 200, page, ...extra })}`);
    items.push(...r.items.map((i) => ({ ...i, refs: r.refs })));
    if (items.length >= r.total || r.items.length === 0) break;
  }
  return items;
}

export const when = (v: unknown) =>
  v ? new Date(String(v)).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '';

export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Elenco di valori separati da virgola → insieme in minuscolo (per i filtri operatore). */
export const csv = (v: unknown) =>
  new Set(
    String(v ?? '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const blob = new Blob(['﻿' + rows.map((r) => r.map(esc).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export type Users = { id: string; name: string }[];
