import { Tx } from '../db/database.service';
import { FieldValidationError } from '../metadata/field-types';

export const CALLBACK_EFFECTS = ['Richiamare', 'Appuntamento'];

/**
 * Regole del call center verificate alla creazione di una chiamata:
 * - il contatto non deve essere marcato "Non chiamare" (Registro delle opposizioni o richiesta del cliente);
 * - gli esiti che pianificano un richiamo o un appuntamento richiedono la data.
 */
export async function checkCall(tx: Tx, data: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const contact = (
    await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Contacts' AND deleted_at IS NULL`, [data.contact_id])
  ).rows[0];
  if (contact?.data?.do_not_call === true) errors.contact_id = 'contatto marcato "Non chiamare": chiamata non consentita';
  const outcome = (
    await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'CallOutcomes' AND deleted_at IS NULL`, [data.outcome_id])
  ).rows[0];
  if (outcome && CALLBACK_EFFECTS.includes(outcome.data.effect) && !data.callback_at) {
    errors.callback_at = 'indica quando richiamare o fissare l’appuntamento';
  }
  if (Object.keys(errors).length) throw new FieldValidationError(errors);
}
