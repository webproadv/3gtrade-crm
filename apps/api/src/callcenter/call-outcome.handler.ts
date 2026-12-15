import { Injectable } from '@nestjs/common';
import { Tx } from '../db/database.service';
import { EventHandler } from '../events/event-handlers';
import { DomainEvent } from '../events/outbox';

/**
 * Applica l'esito di una chiamata appena registrata, come TNC:
 * Appuntamento → attività "Appuntamento" assegnata all'agente;
 * Ha risposto, da richiamare → richiamo alla data indicata;
 * Non risponde → richiamo dopo il tempo dei parametri (default 1 ora);
 * Blacklist → contatto "Non chiamare"; motivazione "Numero non valido" → numero errato.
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
    if (!d.outcome_id || (!d.contact_id && !d.lead_id)) return;
    const outcome = (await tx.query(`SELECT label, data FROM records WHERE id = $1`, [d.outcome_id])).rows[0];
    if (!outcome) return;
    const effect: string = outcome.data.effect;
    const target = d.contact_id ?? d.lead_id;
    const targetModule = d.contact_id ? 'Contacts' : 'Leads';
    const who = (await tx.query(`SELECT label FROM records WHERE id = $1`, [target])).rows[0]?.label ?? 'contatto';

    const addActivity = async (subject: string, type: string, start: string, owner: string) => {
      const activity = {
        subject,
        activity_type: type,
        status: 'Pianificata',
        priority: 'Media',
        start,
        ...(d.contact_id ? { contact_id: d.contact_id } : { lead_id: d.lead_id }),
        ...(d.account_id ? { account_id: d.account_id } : {}),
        description: [d.notes, d.backoffice_notes].filter(Boolean).join('\n'),
      };
      await tx.query(
        `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'Activities', $2, $3, $4, $5)`,
        [event.tenantId, subject, owner, JSON.stringify(activity), userId ?? call.owner_id],
      );
    };

    if (effect === 'Appuntamento') {
      // se l'appuntamento è già nell'agenda del consulente (slot) non si crea anche un'attività: comparirebbe due volte nel calendario
      const booked = (await tx.query(`SELECT 1 FROM records WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'call_id' = $1 LIMIT 1`, [recordId])).rows[0];
      if (!booked) await addActivity(`Appuntamento: ${who}`, 'Appuntamento', d.appointment_at, d.agent_id ?? call.owner_id);
      // lo slot in agenda e l'assegnazione del lead al consulente avvengono nella stessa transazione della chiamata (RecordsService)
    } else if (effect === 'Richiamare') {
      await addActivity(`Richiamare: ${who}`, 'Chiamata', d.callback_at, call.owner_id);
    } else if (effect === 'Non risponde') {
      const s = (await tx.query(`SELECT data FROM records WHERE module = 'CallSettings' AND deleted_at IS NULL LIMIT 1`)).rows[0]?.data ?? {};
      const ms = ((Number(s.no_answer_days) || 0) * 24 + (Number.isFinite(Number(s.no_answer_hours)) ? Number(s.no_answer_hours) : 1)) * 3600 * 1000;
      await addActivity(`Non risponde: ${who}`, 'Chiamata', new Date(Date.now() + ms).toISOString(), call.owner_id);
    } else if (effect === 'Blacklist') {
      await tx.query(`UPDATE records SET data = data || '{"do_not_call": true}'::jsonb, updated_at = now() WHERE id = $1`, [target]);
    }
    if (d.reason === 'Numero non valido') {
      await tx.query(`UPDATE records SET data = data || '{"phone_invalid": true}'::jsonb, updated_at = now() WHERE id = $1`, [target]);
    }
    if (targetModule === 'Leads') {
      // lo stato del lead segue l'esito della chiamata (senza toccare i lead già convertiti)
      const status =
        effect === 'Appuntamento' ? 'Appuntamento fissato' : effect === 'Negativo' || effect === 'Blacklist' ? 'Non qualificato' : 'Contattato';
      const patch: Record<string, unknown> = { lead_status: status, first_contact_date: new Date().toISOString().slice(0, 10) };
      if (effect === 'Appuntamento') patch.appointment_date = d.appointment_at;
      await tx.query(
        `UPDATE records SET data = data || $2::jsonb, updated_at = now() WHERE id = $1 AND coalesce(data->>'lead_status','') <> 'Convertito'`,
        [target, JSON.stringify(patch)],
      );
    }
  }
}
