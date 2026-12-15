import { useEffect } from 'react';

/** Tabelle che restano tabelle anche su schermo stretto (matrici, righe di documento). */
const SKIP = ['lines', 'rp-matrix', 'ar-mx', 'ag-board', 'totals-grid', 'cc-form'];
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

function labelTable(table: HTMLTableElement) {
  if (SKIP.some((c) => table.classList.contains(c))) return;
  const head = table.tHead?.rows[0];
  if (!head) return;
  const cells = Array.from(head.cells);
  if (cells.some((c) => c.colSpan > 1)) return;
  const names = cells.map((c) => clean(c.textContent ?? ''));
  Array.from(table.tHead!.rows).slice(1).forEach((tr) => {
    if (tr.cells.length !== names.length) return;
    Array.from(tr.cells).forEach((td, i) => {
      if (names[i] && td.getAttribute('data-label') !== names[i]) td.setAttribute('data-label', names[i]);
    });
  });
  for (const body of Array.from(table.tBodies)) {
    for (const tr of Array.from(body.rows)) {
      if (tr.cells.length !== names.length) continue;
      Array.from(tr.cells).forEach((td, i) => {
        if (names[i] && td.getAttribute('data-label') !== names[i]) td.setAttribute('data-label', names[i]);
      });
    }
  }
  table.classList.add('mcards');
}

/**
 * Su cellulare le tabelle diventano schede (una per riga, con l'etichetta della colonna sopra ogni valore):
 * qui si copiano le intestazioni nei campi `data-label`, il resto lo fa `responsive.css`.
 */
export function ResponsiveTables() {
  useEffect(() => {
    let raf = 0;
    const run = () => {
      raf = 0;
      document.querySelectorAll<HTMLTableElement>('table').forEach(labelTable);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(run);
    };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  return null;
}
