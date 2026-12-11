import type { CrmRecord } from '../../types';
import type { Data } from './Reports';
import { dayKey } from './common';

/** Report Call Center in PDF, con la stessa struttura del report di TNC: copertina, indice, legenda esiti e tre sezioni. */
export type PdfOptions = { from: string; to: string; provinces: boolean };

type RGB = [number, number, number];
const BLUE: RGB = [26, 111, 214];
const HEAD: RGB = [59, 130, 196];
const REGION_COLORS: RGB[] = [[220, 38, 38], [147, 51, 234], [20, 184, 166], [202, 138, 4], [22, 163, 74], [236, 72, 153], [79, 70, 229], [234, 88, 12], [14, 165, 233], [132, 204, 22], [244, 63, 94], [120, 113, 108]];

const s = (v: unknown) => String(Array.isArray(v) ? v.join(', ') : (v ?? ''));
const dmy = (k: string) => k.split('-').reverse().join('/');
const hms = (sec: number) => new Date(Math.max(0, Math.round(sec)) * 1000).toISOString().slice(11, 19);
const digits = (v: unknown) => s(v).replace(/\D/g, '');
const count = <T,>(list: T[], key: (x: T) => string, empty = 'Non indicato'): [string, number][] => {
  const m = new Map<string, number>();
  for (const x of list) {
    const k = key(x) || empty;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

async function loadLogo(): Promise<{ url: string; w: number; h: number } | null> {
  try {
    const img = new Image();
    img.src = '/logo.svg';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 1320;
    c.height = 340;
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return { url: c.toDataURL('image/png'), w: 660, h: 170 };
  } catch {
    return null;
  }
}

export async function buildLeadPdf(d: Data, o: PdfOptions): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = 595.28;
  const H = 841.89;
  const M = 40;
  const logo = await loadLogo();
  const title = `Report Call Center - ${dmy(o.from)} ${dmy(o.to)}`;
  let y = 0;
  let section = '';
  const toc: { lvl: number; text: string; page: number }[] = [];
  const pageNo = () => doc.getNumberOfPages() - 2;
  const color = (c: RGB) => doc.setTextColor(c[0], c[1], c[2]);

  /* ───────── dati ───────── */
  const outcomes = d.outcomes.filter((x) => s(x.data.code)).sort((a, b) => a.label.localeCompare(b.label, 'it'));
  const outById = new Map(d.outcomes.map((x) => [x.id, x]));
  const leadById = new Map(d.leads.map((l) => [l.id, l]));
  const arrived = (l: CrmRecord) => dayKey(new Date(s(l.data.arrived_at ?? l.createdAt)));
  const callDay = (c: CrmRecord) => dayKey(new Date(s(c.data.call_start ?? c.createdAt)));
  const acquired = d.leads.filter((l) => arrived(l) >= o.from && arrived(l) <= o.to);
  const callsByLead = new Map<string, CrmRecord[]>();
  for (const c of d.calls) callsByLead.set(s(c.data.lead_id), [...(callsByLead.get(s(c.data.lead_id)) ?? []), c]);
  const contacted = acquired.filter((l) => callsByLead.has(l.id));
  const notContacted = acquired.filter((l) => !callsByLead.has(l.id));
  const periodCalls = d.calls.filter((c) => callDay(c) >= o.from && callDay(c) <= o.to);
  const effectOf = (c: CrmRecord) => s(outById.get(s(c.data.outcome_id))?.data.effect);
  const workable = contacted.filter((l) => {
    const list = [...(callsByLead.get(l.id) ?? [])].sort((a, b) => s(a.data.call_start ?? a.createdAt).localeCompare(s(b.data.call_start ?? b.createdAt)));
    const eff = effectOf(list[list.length - 1]);
    return (eff === 'Richiamare' || eff === 'Non risponde') && !l.data.do_not_call && !l.data.phone_invalid;
  });
  const coveredRegions = new Set(d.agents.flatMap((a) => (a.data.regions as string[]) ?? []));
  const regionOf = (l?: CrmRecord) => s(l?.data.lead_region);
  const isOut = (l: CrmRecord) => !regionOf(l) || (coveredRegions.size > 0 && !coveredRegions.has(regionOf(l)));
  const isHot = (c: CrmRecord) => {
    const l = leadById.get(s(c.data.lead_id));
    if (!l) return false;
    return new Date(s(c.data.call_start ?? c.createdAt)).getTime() - new Date(s(l.data.arrived_at ?? l.createdAt)).getTime() <= d.hotDays * 86400000;
  };

  /* ───────── primitive di impaginazione ───────── */
  const header = () => {
    if (logo) doc.addImage(logo.url, 'PNG', M, 16, 108, (108 * logo.h) / logo.w);
    doc.setFont('helvetica', 'bold').setFontSize(11);
    color([130, 130, 130]);
    doc.text(title, W - M, 34, { align: 'right' });
    doc.setFontSize(7);
    color([70, 70, 70]);
    if (section) doc.text(`SEZIONE: ${section}`, W - M, 48, { align: 'right' });
    doc.setDrawColor(150, 150, 150).setLineWidth(0.6).line(M, 60, W - M, 60);
  };
  const newPage = () => {
    doc.addPage();
    header();
    y = 84;
  };
  const ensure = (h: number) => {
    if (y + h > H - 50) newPage();
  };
  /** Nuova pagina di sezione con titolo e voce d'indice. */
  const startSection = (text: string, lvl: number, label: string, big = false, cont = false) => {
    section = label;
    if (cont) y += 14;
    else newPage();
    toc.push({ lvl, text, page: pageNo() });
    doc.setFont('helvetica', 'bold').setFontSize(big ? 15 : 12);
    color([40, 44, 58]);
    doc.text(text, M, y);
    doc.setDrawColor(40, 44, 58).setLineWidth(big ? 1.2 : 0.8).line(M, y + 5, W - M, y + 5);
    y += big ? 26 : 22;
  };
  const sub = (text: string) => {
    ensure(46);
    doc.setFont('helvetica', 'bold').setFontSize(11);
    color(HEAD);
    doc.text(text, M, y);
    y += 15;
  };
  const h2 = (text: string) => {
    ensure(44);
    y += 6;
    doc.setFont('helvetica', 'normal').setFontSize(9.5);
    color(HEAD);
    doc.text(text, M, y);
    y += 13;
  };
  const para = (text: string) => {
    doc.setFont('helvetica', 'normal').setFontSize(8.5);
    color([60, 60, 60]);
    const lines = doc.splitTextToSize(text, W - 2 * M) as string[];
    ensure(lines.length * 11 + 4);
    doc.text(lines, M, y);
    y += lines.length * 11 + 5;
  };
  const none = () => para('Nessun dato da mostrare.');

  /** Grafico a barre orizzontali: "etichetta : n (xx.xx%)". */
  const bars = (data: [string, number][], total?: number, fill: RGB = BLUE) => {
    if (!data.length) return none();
    const sum = total ?? data.reduce((t, x) => t + x[1], 0);
    const rowH = 13;
    const labelW = 210;
    const x0 = M + labelW + 6;
    const cw = W - M - x0 - 10;
    const max = Math.max(1, ...data.map((x) => x[1]));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * 4;
    let i = 0;
    while (i < data.length) {
      ensure(Math.min(data.length - i, 20) * rowH + 30);
      const chunk = data.slice(i, i + Math.max(1, Math.floor((H - 50 - y - 24) / rowH)));
      const h = chunk.length * rowH;
      doc.setDrawColor(0, 0, 0).setLineWidth(0.5).rect(x0, y, cw, h);
      doc.setDrawColor(120, 120, 120).setLineWidth(0.3);
      for (let t = 1; t < 4; t++) doc.line(x0 + (cw * t) / 4, y, x0 + (cw * t) / 4, y + h);
      chunk.forEach(([l, v], k) => {
        const by = y + k * rowH;
        if (v > 0) doc.setFillColor(fill[0], fill[1], fill[2]).setDrawColor(0, 0, 0).setLineWidth(0.5).rect(x0, by + 1.5, (v / top) * cw, rowH - 3, 'FD');
        doc.setFont('times', 'normal').setFontSize(7.5);
        color([20, 20, 20]);
        doc.text(`${l} : ${v} (${sum ? ((v / sum) * 100).toFixed(2) : '0.00'}%)`, x0 - 6, by + 9.5, { align: 'right' });
      });
      doc.setFont('times', 'normal').setFontSize(7);
      for (let t = 0; t <= 4; t++) doc.text(String(step * t), x0 + (cw * t) / 4, y + h + 9, { align: 'center' });
      y += h + 22;
      i += chunk.length;
    }
  };

  /** Tabella a gruppi di colonne (ETICHETTA | NUMERO), riempita per colonne come in TNC. */
  const groups = (head: string, items: [string, number][], nGroups: number, colored: boolean) => {
    if (!items.length) return none();
    const per = Math.ceil(items.length / nGroups);
    const gw = (W - 2 * M - (colored ? 30 : 0)) / nGroups;
    const x0 = M + (colored ? 30 : 0);
    const rowH = 11;
    ensure(Math.min(per, 12) * rowH + 24);
    doc.setFillColor(208, 208, 208).rect(x0, y, gw * nGroups, rowH + 1, 'F');
    doc.setFont('helvetica', 'bold').setFontSize(6.5);
    color([40, 40, 40]);
    for (let g = 0; g < nGroups; g++) {
      doc.text(head, x0 + g * gw + 4, y + 8);
      doc.text('NUMERO', x0 + g * gw + gw * 0.62, y + 8);
    }
    y += rowH + 1;
    for (let r = 0; r < per; r++) {
      ensure(rowH + 4);
      if (r % 2 === 1) doc.setFillColor(238, 238, 238).rect(x0, y, gw * nGroups, rowH, 'F');
      for (let g = 0; g < nGroups; g++) {
        const it = items[g * per + r];
        if (!it) continue;
        if (colored) {
          const c = REGION_COLORS[(g * per + r) % REGION_COLORS.length];
          doc.setFillColor(c[0], c[1], c[2]).rect(x0 + g * gw, y + 1.5, 3, rowH - 3, 'F');
        }
        doc.setFont('helvetica', 'normal').setFontSize(6.5);
        color([30, 30, 30]);
        doc.text(it[0], x0 + g * gw + 7, y + 8);
        doc.text(String(it[1]), x0 + g * gw + gw * 0.62, y + 8);
      }
      y += rowH;
    }
    doc.setDrawColor(60, 60, 60).setLineWidth(0.6).line(x0, y, x0 + gw * nGroups, y);
    y += 10;
  };
  const table = (head: string[], rows: string[][], widths: number[]) => {
    const rowH = 13;
    ensure(rowH * 3 + 8);
    const total = widths.reduce((a, b) => a + b, 0);
    const scale = (W - 2 * M) / total;
    const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0) * scale);
    doc.setFillColor(208, 208, 208).rect(M, y, W - 2 * M, rowH, 'F');
    doc.setFont('helvetica', 'bold').setFontSize(6.5);
    color([40, 40, 40]);
    head.forEach((h, i) => doc.text(h, xs[i] + 4, y + 9));
    y += rowH;
    rows.forEach((r, k) => {
      ensure(rowH + 4);
      if (k % 2 === 1) doc.setFillColor(238, 238, 238).rect(M, y, W - 2 * M, rowH, 'F');
      doc.setFont('helvetica', 'normal').setFontSize(6.5);
      color([30, 30, 30]);
      r.forEach((c, i) => doc.text(doc.splitTextToSize(c, widths[i] * scale - 8)[0] as string, xs[i] + 4, y + 9));
      y += rowH;
    });
    y += 8;
  };

  /* ───────── blocchi riutilizzabili ───────── */
  type Item = CrmRecord;
  const leadOfItem = (isCall: boolean) => (x: Item) => (isCall ? leadById.get(s(x.data.lead_id)) : x);
  const geo = (items: Item[], kind: string, scope: string, isCall = false) => {
    const lead = leadOfItem(isCall);
    h2('AREA GEOGRAFICA');
    para(`Il grafico presentato riporta la ${isCall ? 'tipologia' : 'provenienza'} dei ${isCall ? 'lead delle chiamate effettuate' : `lead ${kind}`} ${scope} per regione e provincia.`);
    const reg = count(items, (x) => regionOf(lead(x)), 'Non identificata');
    groups('REGIONE', reg, 2, true);
    if (o.provinces) groups('PROVINCIA', count(items, (x) => s(lead(x)?.data.lead_province), 'Non indicata'), 3, false);
  };
  const products = (items: Item[], kind: string, scope: string, isCall = false) => {
    const lead = leadOfItem(isCall);
    h2('PRODOTTI DI INTERESSE');
    para(`Il grafico presentato riporta l'elenco dei prodotti di interesse in base ${isCall ? 'alle chiamate effettuate' : `ai lead ${kind}`} ${scope}.`);
    bars(count(items, (x) => s(lead(x)?.data.product_interest), 'Non indicato'));
  };
  const campaigns = (items: Item[], kind: string, scope: string, isCall = false) => {
    const lead = leadOfItem(isCall);
    h2('CAMPAGNE');
    para(`Il grafico presentato riporta l'elenco delle campagne in base ${isCall ? 'alle chiamate effettuate' : `ai lead ${kind}`} ${scope}.`);
    bars(count(items, (x) => s(lead(x)?.data.campaign), 'Non indicata'));
  };
  const sources = (items: Item[], kind: string, scope: string, isCall = false) => {
    const lead = leadOfItem(isCall);
    h2('FONTI');
    para(`Il grafico presentato riporta l'elenco delle fonti in base ${isCall ? 'alle chiamate effettuate' : `ai lead ${kind}`} ${scope}.`);
    bars(count(items, (x) => s(lead(x)?.data.lead_source), 'Non indicata'));
  };
  const esiti = (calls: CrmRecord[], scope: string) => {
    h2('ESITI');
    para(`Il grafico presentato riporta gli esiti delle chiamate dei lead contattati ${scope}.`);
    const n = new Map<string, number>();
    for (const c of calls) {
      const code = s(outById.get(s(c.data.outcome_id))?.data.code);
      n.set(code, (n.get(code) ?? 0) + 1);
    }
    bars(outcomes.map((x) => [s(x.data.code), n.get(s(x.data.code)) ?? 0] as [string, number]), calls.length, [140, 40, 230]);
  };
  const multiple = (items: Item[]) => {
    const by = new Map<string, number>();
    for (const l of items) if (digits(l.data.phone ?? l.data.mobile)) by.set(digits(l.data.phone ?? l.data.mobile), (by.get(digits(l.data.phone ?? l.data.mobile)) ?? 0) + 1);
    const rows = [...by.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
    h2(`RICHIESTE MULTIPLE - ${rows.reduce((t, r) => t + r[1], 0)}/${items.length}`);
    if (!rows.length) return none();
    table(['TELEFONO', 'RICHIESTE'], rows.map(([p, n]) => [p, String(n)]), [3, 1]);
  };
  const outOfZone = (items: Item[]) => {
    const out = items.filter(isOut);
    h2(`FUORI ZONA - ${out.length}/${items.length}`);
    if (!out.length) return none();
    para('Il grafico presentato riporta per regione e provincia il numero dei lead acquisiti identificati come fuori zona.');
    groups('REGIONE', count(out, (l) => regionOf(l), 'Non identificata'), 2, false);
    if (o.provinces) groups('PROVINCIA', count(out, (l) => s(l.data.lead_province), 'Non indicata'), 3, false);
  };

  /* ───────── copertina e indice (pagine 1 e 2) ───────── */
  doc.setFillColor(95, 95, 95).triangle(0, 470, 380, 560, 0, 640, 'F');
  doc.setFillColor(150, 150, 150).triangle(0, 600, 420, 520, 380, 600, 'F');
  doc.setFillColor(60, 60, 60).triangle(0, 420, 330, 840, 0, 840, 'F');
  doc.setFillColor(190, 190, 190).triangle(150, 560, 480, 470, 420, 585, 'F');
  doc.setFont('helvetica', 'bold').setFontSize(14);
  color([40, 44, 58]);
  doc.text('3G Trade - Call Center', M, 36);
  if (logo) doc.addImage(logo.url, 'PNG', W - M - 220, 70, 220, (220 * logo.h) / logo.w);
  doc.setFontSize(40);
  doc.text('REPORT', W - M, 330, { align: 'right' });
  doc.text('CALL CENTER', W - M, 375, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(12);
  color([90, 90, 90]);
  doc.text(`Periodo ${dmy(o.from)} - ${dmy(o.to)}`, W - M, 400, { align: 'right' });
  doc.addPage(); // indice, riempito alla fine

  /* ───────── 1. Report lead acquisiti ───────── */
  const sourceNames = count(acquired, (l) => s(l.data.lead_source), 'Non indicata');
  startSection(`1. REPORT LEAD ACQUISITI (${acquired.length})`, 0, '1. REPORT LEAD ACQUISITI', true);
  sources(acquired, 'acquisiti', 'del periodo scelto');
  geo(acquired, 'acquisiti', 'del periodo scelto');
  products(acquired, 'acquisiti', 'del periodo scelto');
  campaigns(acquired, 'acquisiti', 'del periodo scelto');
  multiple(acquired);
  outOfZone(acquired);
  sourceNames.forEach(([name], i) => {
    const list = acquired.filter((l) => (s(l.data.lead_source) || 'Non indicata') === name);
    if (i === 0) startSection('1.1 Dettaglio fonti', 1, '1.1 DETTAGLIO FONTI');
    else newPage();
    sub(`DETTAGLIO FONTE ${name.toUpperCase()} (${list.length})`);
    para(`I grafici presentati saranno riferiti ai ${list.length} lead della fonte ${name}.`);
    geo(list, 'acquisiti', `della fonte ${name}`);
    products(list, 'acquisiti', `della fonte ${name}`);
    campaigns(list, 'acquisiti', `della fonte ${name}`);
    multiple(list);
    outOfZone(list);
  });

  /* ───────── 2. Analisi call center su lead acquisiti ───────── */
  const callsOf = (list: CrmRecord[]) => list.flatMap((l) => callsByLead.get(l.id) ?? []);
  const detail = (list: CrmRecord[], kind: string, labelFn: (l: CrmRecord) => string, tocText: string, sec: string, what: string, withEsiti: boolean) => {
    const names = count(list, labelFn, 'Non indicata');
    names.forEach(([name], i) => {
      const sel = list.filter((l) => (labelFn(l) || 'Non indicata') === name);
      if (i === 0) startSection(tocText, 2, sec);
      else newPage();
      sub(`${what} ${name.toUpperCase()} (${sel.length})`);
      para(`I grafici presentati saranno riferiti ${sel.length === 1 ? 'al' : 'ai'} ${sel.length} lead ${kind} ${what.includes('FONTE') ? 'della fonte' : 'della regione'} ${name}.`);
      const scope = `${what.includes('FONTE') ? 'della fonte' : 'della regione'} ${name}`;
      if (withEsiti) esiti(callsOf(sel), scope);
      if (what.includes('FONTE')) geo(sel, kind, scope);
      else sources(sel, kind, scope);
      products(sel, kind, scope);
      campaigns(sel, kind, scope);
    });
  };
  startSection('2. ANALISI CALL CENTER SU LEAD ACQUISITI', 0, '2. ANALISI CALL CENTER SU LEAD ACQUISITI', true);
  startSection(`2.1 Lead contattati (${contacted.length})`, 1, '2.1 LEAD CONTATTATI', false, true);
  sources(contacted, 'contattati', 'del periodo scelto');
  geo(contacted, 'contattati', 'del periodo scelto');
  products(contacted, 'contattati', 'del periodo scelto');
  campaigns(contacted, 'contattati', 'del periodo scelto');
  startSection(`2.2 Lead lavorabili (${workable.length})`, 1, '2.2 LEAD LAVORABILI');
  if (!workable.length) para('Nel periodo scelto nessun lead acquisito è stato lavorabile.');
  else {
    sources(workable, 'lavorabili', 'del periodo scelto');
    geo(workable, 'lavorabili', 'del periodo scelto');
    products(workable, 'lavorabili', 'del periodo scelto');
    campaigns(workable, 'lavorabili', 'del periodo scelto');
  }
  if (contacted.length) {
    detail(contacted, 'contattati', (l) => s(l.data.lead_source), '2.3 Dettaglio fonti lead contattati', '2.3 DETTAGLIO FONTI LEAD CONTATTATI', 'DETTAGLIO FONTE', true);
    detail(contacted, 'contattati', (l) => regionOf(l), '2.4 Dettaglio regioni lead contattati', '2.4 DETTAGLIO REGIONI LEAD CONTATTATI', 'REGIONE', true);
  }
  startSection(`2.5 Lead non contattati (${notContacted.length})`, 1, '2.5 LEAD NON CONTATTATI');
  if (!notContacted.length) para('Nel periodo scelto tutti i lead acquisiti sono stati contattati.');
  else {
    sources(notContacted, 'non contattati', 'del periodo scelto');
    geo(notContacted, 'non contattati', 'del periodo scelto');
    products(notContacted, 'non contattati', 'del periodo scelto');
    campaigns(notContacted, 'non contattati', 'del periodo scelto');
    detail(notContacted, 'non contattati', (l) => s(l.data.lead_source), '2.6 Dettaglio fonti lead non contattati', '2.6 DETTAGLIO FONTI LEAD NON CONTATTATI', 'DETTAGLIO FONTE', false);
    detail(notContacted, 'non contattati', (l) => regionOf(l), '2.7 Dettaglio regioni lead non contattati', '2.7 DETTAGLIO REGIONI LEAD NON CONTATTATI', 'REGIONE', false);
  }

  /* ───────── 3. Analisi call center ───────── */
  startSection('3. ANALISI CALL CENTER', 0, '3. ANALISI CALL CENTER', true);
  startSection(`3.1 Chiamate effettuate (${periodCalls.length})`, 1, '3.1 CHIAMATE EFFETTUATE', false, true);
  h2('CHIAMATE EFFETTUATE PER OPERATORE');
  para('Il grafico presentato riporta il numero di chiamate effettuate da ogni operatore.');
  const opName = (c: CrmRecord) => c.refs?.users[c.ownerId] ?? 'Non indicato';
  const ops = count(periodCalls, opName);
  bars(ops, periodCalls.length, [147, 51, 234]);
  table(
    ['OPERATORE', 'ORE IN CONVERSAZIONE (MEDIA)', 'TASSO DI CONVERSIONE (APP/SEGNALAZIONI)', 'LE PROVINCE PIÙ CHIAMATE'],
    ops.map(([name, n]) => {
      const mine = periodCalls.filter((c) => opName(c) === name);
      const secs = mine.reduce((t, c) => t + Number(c.data.duration_sec ?? 0), 0);
      const conv = mine.filter((c) => ['Appuntamento', 'Segnalazione'].includes(effectOf(c))).length;
      const provs = count(mine, (c) => s(leadById.get(s(c.data.lead_id))?.data.lead_province), '').filter(([p]) => p !== '').slice(0, 10).map(([p]) => p).join(', ');
      return [name, `${hms(secs)} (${hms(secs / n)})`, `${conv} / ${n} (${((conv / n) * 100).toFixed(1)}%)`, provs];
    }),
    [2, 2.4, 3, 5],
  );
  h2('TIPOLOGIA LEAD');
  para('Il grafico presentato riporta la tipologia dei lead delle chiamate effettuate.');
  const hot = periodCalls.filter(isHot).length;
  bars([['Caldi', hot], ['Freddi', periodCalls.length - hot]].filter((x) => (x[1] as number) > 0) as [string, number][], periodCalls.length, [160, 25, 110]);
  geo(periodCalls, '', 'delle chiamate effettuate', true);
  products(periodCalls, '', 'del periodo scelto', true);
  campaigns(periodCalls, '', 'del periodo scelto', true);
  const callSources = count(periodCalls, (c) => s(leadById.get(s(c.data.lead_id))?.data.lead_source), 'Non indicata');
  callSources.forEach(([name], i) => {
    const sel = periodCalls.filter((c) => (s(leadById.get(s(c.data.lead_id))?.data.lead_source) || 'Non indicata') === name);
    if (i === 0) startSection('3.2 Dettaglio fonti chiamate effettuate', 1, '3.2 DETTAGLIO FONTI CHIAMATE EFFETTUATE');
    else newPage();
    sub(`DETTAGLIO FONTE ${name.toUpperCase()} (${sel.length})`);
    para(`I grafici presentati saranno riferiti alle ${sel.length} chiamate effettuate sulla fonte ${name}.`);
    esiti(sel, `della fonte ${name}`);
    geo(sel, '', `della fonte ${name}`, true);
    products(sel, '', `della fonte ${name}`, true);
    campaigns(sel, '', `della fonte ${name}`, true);
  });

  /* ───────── indice, legenda e piè di pagina ───────── */
  doc.setPage(2);
  section = '';
  header();
  doc.setFont('helvetica', 'bold').setFontSize(14);
  color([40, 44, 58]);
  doc.text('INDICE:', M, 92);
  let iy = 118;
  for (const t of toc) {
    if (iy > H - 330 && outcomes.length) break;
    doc.setFont('helvetica', t.lvl === 0 ? 'bold' : 'normal').setFontSize(t.lvl === 0 ? 10 : 9);
    color([30, 30, 30]);
    const x = M + t.lvl * 16;
    const label = t.text.replace(/\s*\(\d+\)$/, '');
    doc.text(label, x, iy);
    const lw = doc.getTextWidth(label);
    const pw = doc.getTextWidth(String(t.page));
    doc.setFont('helvetica', 'normal');
    const dots = '.'.repeat(Math.max(3, Math.floor((W - M - pw - x - lw - 14) / doc.getTextWidth('.'))));
    doc.text(dots, x + lw + 4, iy);
    doc.text(String(t.page), W - M, iy, { align: 'right' });
    iy += t.lvl === 0 ? 17 : 13;
  }
  let ly = Math.max(iy + 20, H - 40 - (outcomes.length + 1) * 11);
  doc.setFont('helvetica', 'bold').setFontSize(14);
  color([40, 44, 58]);
  doc.text('LEGENDA ESITI:', M, ly);
  ly += 18;
  doc.setFontSize(8.5);
  for (const x of outcomes) {
    doc.setFont('helvetica', 'normal');
    doc.text(`${s(x.data.code)}:`, M, ly);
    doc.text(x.label, M + 60, ly);
    ly += 11;
  }
  const total = doc.getNumberOfPages();
  for (let p = 3; p <= total; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'italic').setFontSize(7);
    color([90, 90, 90]);
    doc.text(`Report 3G Trade Call Center - Tutti i diritti riservati - Pagina ${p - 2}/${total - 2}`, W / 2, H - 26, { align: 'center' });
  }
  return doc.output('blob');
}
