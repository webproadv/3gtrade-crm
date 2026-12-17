import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuthInfo } from '../auth/auth.types';
import { Auth } from '../auth/decorators';
import { parseBody } from '../common/validation';
import { ITALIAN_REGIONS } from '../metadata/standard-modules';
import { RecordsService } from '../records/records.service';
import { ScopeService } from '../security/scope.service';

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
});
const ImportBody = z.object({
  listName: z.string().trim().min(1, 'indica il nome della lista').max(150),
  rows: z.array(RowSchema).min(1, 'la lista è vuota').max(5000, 'massimo 5000 righe per volta'),
});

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
    return this.scope.run(auth, async (tx, sec) => {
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
    });
  }
}
