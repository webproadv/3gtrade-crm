import { Tx } from '../db/database.service';
import { FieldValidationError } from '../metadata/field-types';

/**
 * Regole del call center (come TNC), verificate alla creazione di una chiamata:
 * - il contatto non deve essere in blacklist / "Non chiamare";
 * - Appuntamento: servono agente e data dell'appuntamento;
 * - "Ha risposto, da richiamare": serve la data del richiamo;
 * - "Non idoneo": serve la motivazione.
 */
export async function checkCall(tx: Tx, data: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const contact = (
    await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Contacts' AND deleted_at IS NULL`, [data.contact_id])
  ).rows[0];
  if (contact?.data?.do_not_call === true) errors.contact_id = 'contatto in blacklist o “Non chiamare”: chiamata non consentita';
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
