import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthInfo } from '../auth/auth.types';
import { Auth } from '../auth/decorators';
import { parseBody } from '../common/validation';
import { ScopeService } from '../security/scope.service';
import { RecordsService } from './records.service';

const CalendarQuery = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
    ownerId: z.string().uuid().optional(),
    slots: z.enum(['0', '1']).optional(), // 0 = solo attività (il calendario TNC carica gli slot a parte)
  })
  .refine((q) => Date.parse(q.to) > Date.parse(q.from), { message: 'intervallo non valido', path: ['to'] })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 45 * 86400_000, {
    message: 'intervallo massimo 45 giorni',
    path: ['to'],
  });

/** Calendario unico (CRM e TNC): attività e impegni di agenda visibili all'utente che iniziano nell'intervallo indicato. */
@Controller('calendar')
export class CalendarController {
  constructor(
    private readonly scope: ScopeService,
    private readonly records: RecordsService,
  ) {}

  @Get()
  list(@Auth() auth: AuthInfo, @Query() query: unknown) {
    const q = parseBody(CalendarQuery, query);
    return this.scope.run(auth, async (tx, sec) => {
      const base = { sort: 'start', dir: 'asc', pageSize: 1000, maxPageSize: 1000, ownerId: q.ownerId } as const;
      const acts = await this.records.list(tx, sec, 'Activities', { ...base, after: { start: q.from }, before: { start: q.to } });
      // calendario unico: gli impegni dell'agenda agenti (appuntamenti del call center, trasferte, affiancamenti) compaiono anche qui, se l'utente può vederli
      let slots: typeof acts.items = [];
      try {
        if (q.slots === '0') throw new Error('solo attività');
        slots = (
          await this.records.list(tx, sec, 'AgentSlots', {
            ...base,
            after: { start: q.from },
            before: { start: q.to },
          })
        ).items;
      } catch {
        slots = [];
      }
      const seen = new Set(acts.items.filter((a) => a.data.activity_type === 'Appuntamento').map((a) => `${a.ownerId}|${Date.parse(String(a.data.start))}`));
      const extra = slots
        .filter((s) => s.data.slot_type !== 'Appuntamento' || !seen.has(`${s.ownerId}|${Date.parse(String(s.data.start))}`))
        .map((s) => ({
          ...s,
          data: { ...s.data, activity_type: String(s.data.slot_type ?? 'Appuntamento'), status: 'Pianificata', location: s.data.city ?? '' } as Record<string, unknown>,
        }));
      const items = ([...acts.items, ...extra] as typeof acts.items).sort((a, b) => Date.parse(String(a.data.start)) - Date.parse(String(b.data.start)));
      return { ...acts, items, total: acts.total + extra.length };
    });
  }
}
