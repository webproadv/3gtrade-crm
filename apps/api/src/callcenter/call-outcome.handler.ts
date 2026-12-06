import { Injectable } from '@nestjs/common';
import { Tx } from '../db/database.service';
import { EventHandler } from '../events/event-handlers';
import { DomainEvent } from '../events/outbox';

/**
 * Applica l'effetto dell'esito di una chiamata appena registrata:
 * richiamo / appuntamento → attività pianificata per l'operatore;
 * "Non contattare più" → contatto marcato "Non chiamare";
 * "Numero errato" → contatto marcato con numero errato.
 * Nessun messaggio al cliente parte da qui: le bozze si inviano solo dall'operatore.
 */
@Injectable()
export class CallOutcomeHandler implements EventHandler {
  readonly name = 'call-outcome';

  supports(event: DomainEvent) {
    return event.type === 'record.created' && event.payload.module === 'Calls';
  }

  async handle(event: DomainEvent, tx: Tx) {
    const { recordId, userId } = event.payload;
    const call = (await tx.query(`SELECT owner_id, data FROM records WHERE id = $1 AND module = 'Calls'`, [recordId])).rows[0];
    if (!call) return;
    const d = call.data as Record<string, any>;
    if (!d.outcome_id || !d.contact_id) return;
    const outcome = (await tx.query(`SELECT label, data FROM records WHERE id = $1`, [d.outcome_id])).rows[0];
    if (!outcome) return;
    const effect: string = outcome.data.effect;

    if (effect === 'Richiamare' || effect === 'Appuntamento') {
      const contact = (await tx.query(`SELECT label FROM records WHERE id = $1`, [d.contact_id])).rows[0];
      const activity = {
        subject: `${effect === 'Appuntamento' ? 'Appuntamento' : 'Richiamare'}: ${contact?.label ?? 'contatto'}`,
        activity_type: effect === 'Appuntamento' ? 'Appuntamento' : 'Chiamata',
        status: 'Pianificata',
        priority: 'Media',
        start: d.callback_at ?? new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        contact_id: d.contact_id,
        ...(d.account_id ? { account_id: d.account_id } : {}),
        description: d.notes ?? '',
      };
      await tx.query(
        `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by)
         VALUES ($1, 'Activities', $2, $3, $4, $5)`,
        [event.tenantId, activity.subject, call.owner_id, JSON.stringify(activity), userId ?? call.owner_id],
      );
    } else if (effect === 'Non contattare più') {
      await tx.query(
        `UPDATE records SET data = data || '{"do_not_call": true}'::jsonb, updated_at = now() WHERE id = $1`,
        [d.contact_id],
      );
    } else if (effect === 'Numero errato') {
      await tx.query(
        `UPDATE records SET data = data || '{"phone_invalid": true}'::jsonb, updated_at = now() WHERE id = $1`,
        [d.contact_id],
      );
    }
  }
}
