import { Tx } from '../db/database.service';

/** Esiti predefiniti: l'amministratore può modificarli. Le sigle del vecchio software si mappano su questi effetti. */
export const DEFAULT_OUTCOMES: { name: string; effect: string; description: string }[] = [
  { name: 'Appuntamento fissato', effect: 'Appuntamento', description: 'Il cliente ha accettato un appuntamento con l’agente.' },
  { name: 'Da richiamare', effect: 'Richiamare', description: 'Il cliente chiede di essere richiamato in un altro momento.' },
  { name: 'Non risponde', effect: 'Richiamare', description: 'Nessuna risposta: riprovare più tardi.' },
  { name: 'Non interessato', effect: 'Nessuno', description: 'Il cliente non è interessato.' },
  { name: 'Numero errato', effect: 'Numero errato', description: 'Il numero non è valido o non corrisponde al contatto.' },
  { name: 'Non contattare più', effect: 'Non contattare più', description: 'Il cliente chiede di non essere più chiamato.' },
];

/** Inserisce gli esiti predefiniti se il tenant non ne ha ancora. */
export async function seedCallOutcomes(tx: Tx, tenantId: string, ownerId: string) {
  const has = await tx.query(`SELECT 1 FROM records WHERE module = 'CallOutcomes' AND deleted_at IS NULL LIMIT 1`);
  if (has.rowCount) return false;
  for (const o of DEFAULT_OUTCOMES) {
    await tx.query(
      `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'CallOutcomes', $2, $3, $4, $3)`,
      [tenantId, o.name, ownerId, JSON.stringify(o)],
    );
  }
  return true;
}
