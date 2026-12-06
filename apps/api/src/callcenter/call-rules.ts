import { Tx } from '../db/database.service';
import { FieldValidationError } from '../metadata/field-types';

/**
 * Regole del call center (come TNC), verificate alla creazione di una chiamata:
 * - il contatto (o il lead) non deve essere in blacklist / "Non chiamare";
 * - Appuntamento: servono agente e data dell'appuntamento;
 * - "Ha risposto, da richiamare": serve la data del richiamo;
 * - "Non idoneo": serve la motivazione.
 */
export async function checkCall(tx: Tx, data: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  if (!data.contact_id && !data.lead_id) errors.contact_id = 'indica il contatto o il lead chiamato';
  if (data.contact_id) {
    const contact = (
      await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Contacts' AND deleted_at IS NULL`, [data.contact_id])
    ).rows[0];
    if (contact?.data?.do_not_call === true) errors.contact_id = 'contatto in blacklist o “Non chiamare”: chiamata non consentita';
  }
  if (data.lead_id) {
    const lead = (
      await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Leads' AND deleted_at IS NULL`, [data.lead_id])
    ).rows[0];
    if (lead?.data?.do_not_call === true) errors.lead_id = 'lead in blacklist o “Non chiamare”: chiamata non consentita';
  }
  const outcome = (
    await tx.query(`SELECT label, data FROM records WHERE id = $1 AND module = 'CallOutcomes' AND deleted_at IS NULL`, [data.outcome_id])
  ).rows[0];
  const effect = outcome?.data?.effect;
  if (effect === 'Appuntamento') {
    if (!data.agent_id) errors.agent_id = 'seleziona l’agente';
    if (!data.appointment_at) errors.appointment_at = 'indica data e ora dell’appuntamento';
  }
  if (effect === 'Richiamare' && !data.callback_at) errors.callback_at = 'indica quando richiamare';
  if (outcome?.label === 'Non idoneo' && !data.reason) errors.reason = 'seleziona la motivazione';
  if (Object.keys(errors).length) throw new FieldValidationError(errors);
}

/**
 * Regole dell'agenda agenti (calendario e lavagna TNC): fine dopo l'inizio, agenda non in sola lettura,
 * e per gli appuntamenti il limite giornaliero impostato sull'agente (0 = nessun limite).
 */
export async function checkAgentSlot(tx: Tx, data: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  if (data.start && data.end && new Date(String(data.end)) <= new Date(String(data.start))) errors.end = 'la fine deve essere dopo l’inizio';
  const agent = (
    await tx.query(`SELECT label, data FROM records WHERE id = $1 AND module = 'Agents' AND deleted_at IS NULL`, [data.agent_id])
  ).rows[0];
  if (agent?.data?.agenda_read_only === true) errors.agent_id = 'l’agenda di questo agente è in sola lettura';
  const max = Number(agent?.data?.max_daily_appointments) || 0;
  if (max > 0 && data.slot_type === 'Appuntamento' && data.start) {
    const day = new Date(String(data.start)).toISOString().slice(0, 10);
    const n = (
      await tx.query(
        `SELECT count(*)::int AS n FROM records
          WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'agent_id' = $1
            AND data->>'slot_type' = 'Appuntamento' AND left(data->>'start', 10) = $2`,
        [data.agent_id, day],
      )
    ).rows[0].n;
    if (n >= max) errors.start = `limite di ${max} appuntamenti al giorno raggiunto per ${agent.label}`;
  }
  if (Object.keys(errors).length) throw new FieldValidationError(errors);
}
