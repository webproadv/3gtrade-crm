import { BadRequestException, Body, Controller, ForbiddenException, Post, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AuthInfo } from '../auth/auth.types';
import { Auth } from '../auth/decorators';
import { parseBody } from '../common/validation';
import { ITALIAN_REGIONS } from '../metadata/standard-modules';
import { RecordsService } from '../records/records.service';
import { ScopeService } from '../security/scope.service';
import type { Tx } from '../db/database.service';
import type { SecurityContext } from '../security/security-context';

interface Place {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  addressComponents?: { longText?: string; shortText?: string; types?: string[] }[];
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  websiteUri?: string;
  types?: string[];
  userRatingCount?: number;
  businessStatus?: string;
}

const SheetBody = z.object({ url: z.string().trim().max(500) });

const text = (max: number) => z.string().trim().max(max).optional();
const RowSchema = z.object({
  company: text(200),
  first_name: text(100),
  last_name: text(100),
  phone: text(40),
  mobile: text(40),
  email: text(200),
  vat_number: text(40),
  website: text(300),
  lead_street: text(200),
  lead_city: text(100),
  lead_zip: text(10),
  lead_province: text(60),
  lead_region: text(60),
  description: text(2000),
  lead_score: z.number().int().min(0).max(100).optional(),
});
const ImportBody = z.object({
  listName: z.string().trim().min(1, 'indica il nome della lista').max(150),
  rows: z.array(RowSchema).min(1, 'la lista è vuota').max(5000, 'massimo 5000 righe per volta'),
});

const SearchBody = z.object({
  zone: z.string().trim().min(2).max(120),
  type: z.string().trim().min(2).max(120),
  count: z.number().int().min(1).max(40),
});

/** Chi può usare la ricerca (consuma crediti Google e Anthropic): admin e utenti autorizzati per nome o email. */
const PROSPECTORS = ['mirco iovenitti', 'mirko iovenitti', 'benedetta zarbo'];
export async function canProspect(tx: { query: (q: string, v?: unknown[]) => Promise<{ rows: any[] }> }, userId: string): Promise<boolean> {
  const u = (await tx.query('SELECT email, first_name, last_name, is_admin FROM users WHERE id = $1', [userId])).rows[0];
  if (!u) return false;
  if (u.is_admin) return true;
  const full = `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim().toLowerCase();
  const extra = (process.env.PROSPECTING_USERS ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  return PROSPECTORS.includes(full) || extra.includes(String(u.email).toLowerCase());
}

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const REGION = new Map(ITALIAN_REGIONS.map((r) => [r.toLowerCase(), r]));

/**
 * Liste di aziende da contattare (CSV, Excel o Google Sheet): ogni riga diventa un lead B2B
 * "Da contattare", fonte "Call center", che compare tra le chiamate da effettuare.
 * I numeri già presenti nei lead non si duplicano.
 */
@Controller('callcenter/lists')
export class LeadListsController {
  constructor(
    private readonly scope: ScopeService,
    private readonly records: RecordsService,
  ) {}

  /** Scarica un Google Sheet condiviso con link ("chiunque abbia il link") come testo CSV. */
  @Post('sheet')
  async sheet(@Auth() _auth: AuthInfo, @Body() body: unknown) {
    const { url } = parseBody(SheetBody, body);
    const m = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(url);
    if (!m) throw new BadRequestException('Indirizzo non valido: incolla il link del foglio Google');
    const gid = /[#&?]gid=(\d+)/.exec(url)?.[1];
    const csvUrl = `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gid ? `&gid=${gid}` : ''}`;
    let res: Response;
    try {
      res = await fetch(csvUrl, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new BadRequestException('Foglio non raggiungibile');
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.includes('csv')) {
      throw new BadRequestException('Foglio non leggibile: condividilo con "chiunque abbia il link può visualizzare"');
    }
    return { text: (await res.text()).slice(0, 8_000_000) };
  }

  @Post('import')
  import(@Auth() auth: AuthInfo, @Body() body: unknown) {
    const b = parseBody(ImportBody, body);
    return this.scope.run(auth, (tx, sec) => this.importRows(tx, sec, b.listName, b.rows));
  }

  /**
   * Cerca aziende per zona e tipologia con Google Places, fa valutare a Claude il potenziale
   * fotovoltaico e inserisce le migliori tra le aziende da contattare.
   */
  @Post('search')
  async search(@Auth() auth: AuthInfo, @Body() body: unknown) {
    const b = parseBody(SearchBody, body);
    const allowed = await this.scope.run(auth, (tx) => canProspect(tx, auth.userId));
    if (!allowed) throw new ForbiddenException('Funzione riservata');
    const gKey = process.env.GOOGLE_MAPS_API_KEY;
    const aKey = process.env.ANTHROPIC_API_KEY;
    if (!gKey || !aKey) throw new ServiceUnavailableException('Ricerca non configurata: mancano GOOGLE_MAPS_API_KEY o ANTHROPIC_API_KEY su Render');

    const found = new Map<string, Place>();
    let pageToken: string | undefined;
    const want = Math.min(60, b.count * 2);
    for (let page = 0; page < 3 && found.size < want; page++) {
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': gKey,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.types,places.rating,places.userRatingCount,places.businessStatus,nextPageToken',
        },
        body: JSON.stringify({ textQuery: `${b.type} a ${b.zone}`, languageCode: 'it', regionCode: 'IT', pageSize: 20, ...(pageToken ? { pageToken } : {}) }),
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!res || !res.ok) {
        if (page === 0) throw new BadRequestException('Ricerca Google non riuscita: controlla la chiave GOOGLE_MAPS_API_KEY');
        break;
      }
      const j = (await res.json()) as { places?: Place[]; nextPageToken?: string };
      for (const p of j.places ?? []) if (p.id && p.businessStatus !== 'CLOSED_PERMANENTLY' && (p.nationalPhoneNumber || p.internationalPhoneNumber)) found.set(p.id, p);
      pageToken = j.nextPageToken;
      if (!pageToken) break;
    }
    const places = [...found.values()];
    if (!places.length) return { created: 0, duplicates: [], invalid: [], found: 0, selected: [] };

    // valutazione del potenziale fotovoltaico (una sola chiamata, input compatto)
    const compact = places.map((p, i) => ({ i, n: p.displayName?.text, t: (p.types ?? []).slice(0, 4).join(','), a: p.formattedAddress, w: p.websiteUri ? 1 : 0, r: p.userRatingCount ?? 0 }));
    const ai = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': aKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5',
        max_tokens: 2500,
        messages: [{
          role: 'user',
          content: `Sei un consulente di fotovoltaico industriale in Italia. Valuta da 1 a 10 il potenziale di ciascuna azienda come cliente per un impianto fotovoltaico aziendale (grandi superfici di tetto o terreno, consumi elettrici elevati, attività energivore o diurne, struttura probabilmente di proprietà). Rispondi SOLO con JSON: {"ranked":[{"i":numero,"score":1-10,"reason":"max 12 parole"}]} ordinato dal punteggio più alto, includendo tutte le aziende.\nTipologia cercata: ${b.type}. Zona: ${b.zone}.\nAziende: ${JSON.stringify(compact)}`,
        }],
      }),
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    if (!ai || !ai.ok) throw new BadRequestException('Valutazione non riuscita: controlla la chiave ANTHROPIC_API_KEY');
    const aj = (await ai.json()) as { content?: { text?: string }[] };
    let ranked: { i: number; score: number; reason: string }[] = [];
    try {
      const raw = aj.content?.[0]?.text ?? '';
      ranked = (JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { ranked: typeof ranked }).ranked;
    } catch {
      throw new BadRequestException('Risposta della valutazione non leggibile, riprova');
    }
    const top = ranked.filter((r) => places[r.i]).sort((x, y) => y.score - x.score).slice(0, b.count);

    const comp = (p: Place, ...types: string[]) => p.addressComponents?.find((c) => types.some((t) => c.types?.includes(t)));
    const rows = top.map((r) => {
      const p = places[r.i];
      const phone = p.nationalPhoneNumber ?? p.internationalPhoneNumber ?? '';
      const italianMobile = /^\s*(\+39)?\s*3\d{2}/.test(phone);
      return {
        company: p.displayName?.text,
        ...(italianMobile ? { mobile: phone } : { phone }),
        website: p.websiteUri,
        lead_street: p.formattedAddress?.split(',')[0],
        lead_city: comp(p, 'locality')?.longText,
        lead_zip: comp(p, 'postal_code')?.longText,
        lead_province: comp(p, 'administrative_area_level_2')?.shortText,
        lead_region: comp(p, 'administrative_area_level_1')?.longText,
        description: `Potenziale fotovoltaico ${r.score}/10: ${r.reason ?? ''}`.slice(0, 500),
        lead_score: Math.max(0, Math.min(10, Math.round(r.score))) * 10,
      };
    });
    const result = await this.scope.run(auth, (tx, sec) => this.importRows(tx, sec, `Ricerca ${b.type} - ${b.zone}`.slice(0, 150), rows as z.infer<typeof RowSchema>[]));
    return { ...result, found: places.length, selected: top.map((r) => ({ name: places[r.i].displayName?.text, score: r.score, reason: r.reason })) };
  }

  private async importRows(tx: Tx, sec: SecurityContext, listName: string, input: z.infer<typeof RowSchema>[]) {
    const b = { listName, rows: input };
    const known = new Set<string>();
    const existing = await tx.query(`SELECT data->>'phone' AS p, data->>'mobile' AS m FROM records WHERE module = 'Leads' AND deleted_at IS NULL`);
    for (const r of existing.rows) for (const v of [r.p, r.m]) if (digits(v).length >= 6) known.add(digits(v));

    let created = 0;
    const duplicates: number[] = [];
    const invalid: { row: number; reason: string }[] = [];
    for (const [i, r] of b.rows.entries()) {
      const row = i + 1;
      const phones = [digits(r.phone), digits(r.mobile)].filter((p) => p.length >= 6);
      if (!r.company && !r.last_name) {
        invalid.push({ row, reason: 'manca la ragione sociale' });
        continue;
      }
      if (!phones.length) {
        invalid.push({ row, reason: 'manca un numero di telefono valido' });
        continue;
      }
      if (phones.some((p) => known.has(p))) {
        duplicates.push(row);
        continue;
      }
      const data: Record<string, unknown> = {
        customer_type: 'B2B',
        lead_status: 'Da contattare',
        lead_source: 'Call center',
        cold_lead: true,
        campaign: b.listName,
        arrived_at: new Date().toISOString(),
        last_name: r.last_name || r.company,
      };
      for (const [k, v] of Object.entries(r)) if (v && k !== 'last_name') data[k] = v;
      const region = REGION.get(String(r.lead_region ?? '').toLowerCase());
      if (region) data.lead_region = region;
      else delete data.lead_region;
      await tx.query('SAVEPOINT lead_row');
      try {
        await this.records.create(tx, sec, 'Leads', { data });
        await tx.query('RELEASE SAVEPOINT lead_row');
        created++;
        for (const p of phones) known.add(p);
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT lead_row');
        const err = e as { response?: { errors?: Record<string, string> }; message?: string };
        const fields = Object.entries(err.response?.errors ?? {}).map(([k, v]) => `${k}: ${v}`);
        invalid.push({ row, reason: fields.join('; ') || err.message || 'riga non valida' });
      }
    }
    return { created, duplicates, invalid };
  }
}
