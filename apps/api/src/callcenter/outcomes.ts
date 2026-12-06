import { Tx } from '../db/database.service';

/** Esiti come nel call center TNC: gli operatori ritrovano le stesse voci. */
export const DEFAULT_OUTCOMES: { name: string; effect: string; description: string }[] = [
  { name: 'Appuntamento già preso', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento telefonico', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento video call', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento web', effect: 'Appuntamento', description: '' },
  { name: 'Blacklist', effect: 'Blacklist', description: 'Il contatto non va più chiamato.' },
  { name: 'Fissato appuntamento', effect: 'Appuntamento', description: '' },
  { name: 'Ha risposto, da richiamare', effect: 'Richiamare', description: '' },
  { name: 'Nega la richiesta', effect: 'Negativo', description: '' },
  { name: 'Non idoneo', effect: 'Negativo', description: '' },
  { name: 'Non interessato', effect: 'Negativo', description: '' },
  { name: 'Non risponde', effect: 'Non risponde', description: 'Richiamo automatico dopo il tempo impostato nei parametri.' },
  { name: 'Segnalazione', effect: 'Segnalazione', description: '' },
];

/** Inserisce esiti e parametri predefiniti se il tenant non li ha ancora. */
export async function seedCallOutcomes(tx: Tx, tenantId: string, ownerId: string) {
  let added = false;
  const has = await tx.query(`SELECT 1 FROM records WHERE module = 'CallOutcomes' AND deleted_at IS NULL LIMIT 1`);
  if (!has.rowCount) {
    for (const o of DEFAULT_OUTCOMES) {
      await tx.query(
        `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'CallOutcomes', $2, $3, $4, $3)`,
        [tenantId, o.name, ownerId, JSON.stringify(o)],
      );
    }
    added = true;
  }
  const hasSet = await tx.query(`SELECT 1 FROM records WHERE module = 'CallSettings' AND deleted_at IS NULL LIMIT 1`);
  if (!hasSet.rowCount) {
    const data = {
      name: 'Parametri generali',
      hot_lead_days: 3,
      no_answer_days: 0,
      no_answer_hours: 1,
      rpo_check_days: 0,
      rpo_lead_days: 0,
      script: 'Buongiorno, sono del team 3G Trade. Ha richiesto informazioni. Vorrei capire le sue esigenze e concordare il prossimo passo.',
      shifts: 'Lun-Ven 09:00-13:00 e 14:00-18:00; Sab 09:00-13:00',
    };
    await tx.query(
      `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'CallSettings', $2, $3, $4, $3)`,
      [tenantId, data.name, ownerId, JSON.stringify(data)],
    );
    added = true;
  }
  return added;
}
