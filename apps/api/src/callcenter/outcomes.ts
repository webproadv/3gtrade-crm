import { Tx } from '../db/database.service';

/**
 * Esiti come nel call center TNC, con le stesse sigle. Le varianti "nuovo lead" (…N) sono quelle
 * usate quando la chiamata nasce dall'inserimento di un lead; RIF = Rifissare appuntamento.
 * La corrispondenza sigla ↔ esito è dedotta dalla demo TNC.
 */
export const DEFAULT_OUTCOMES: { name: string; code: string; effect: string; description: string }[] = [
  { name: 'Appuntamento già preso', code: 'AGP', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento telefonico', code: 'AT', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento video call', code: 'AV', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento web', code: 'AW', effect: 'Appuntamento', description: '' },
  { name: 'Blacklist', code: 'BL', effect: 'Blacklist', description: 'Il contatto non va più chiamato.' },
  { name: 'Fissato appuntamento', code: 'FA', effect: 'Appuntamento', description: '' },
  { name: 'Ha risposto, da richiamare', code: 'DR', effect: 'Richiamare', description: '' },
  { name: 'Nega la richiesta', code: 'NLR', effect: 'Negativo', description: '' },
  { name: 'Non idoneo', code: 'NID', effect: 'Negativo', description: '' },
  { name: 'Non interessato', code: 'NIN', effect: 'Negativo', description: '' },
  { name: 'Non risponde', code: 'NR', effect: 'Non risponde', description: 'Richiamo automatico dopo il tempo impostato nei parametri.' },
  { name: 'Segnalazione', code: 'SE', effect: 'Segnalazione', description: '' },
  { name: 'Rifissare appuntamento', code: 'RIF', effect: 'Appuntamento', description: '' },
  { name: 'Appuntamento telefonico (nuovo lead)', code: 'ATN', effect: 'Appuntamento', description: 'Da inserimento lead.' },
  { name: 'Appuntamento video call (nuovo lead)', code: 'AVN', effect: 'Appuntamento', description: 'Da inserimento lead.' },
  { name: 'Appuntamento web (nuovo lead)', code: 'AWN', effect: 'Appuntamento', description: 'Da inserimento lead.' },
  { name: 'Fissato appuntamento (nuovo lead)', code: 'FAN', effect: 'Appuntamento', description: 'Da inserimento lead.' },
  { name: 'Nega la richiesta (nuovo lead)', code: 'NL', effect: 'Negativo', description: 'Da inserimento lead.' },
  { name: 'Segnalazione (nuovo lead)', code: 'SEN', effect: 'Segnalazione', description: 'Da inserimento lead.' },
];

/** Inserisce esiti e parametri predefiniti se il tenant non li ha ancora. */
export async function seedCallOutcomes(tx: Tx, tenantId: string, ownerId: string) {
  let added = false;
  const coded = await tx.query(
    `SELECT 1 FROM records WHERE module = 'CallOutcomes' AND deleted_at IS NULL AND coalesce(data->>'code', '') <> '' LIMIT 1`,
  );
  if (!coded.rowCount) {
    // primo inserimento, o aggiornamento di esiti salvati prima delle sigle: si completano i mancanti
    const have = new Map<string, string>(
      (await tx.query(`SELECT id, label FROM records WHERE module = 'CallOutcomes' AND deleted_at IS NULL`)).rows.map((r) => [r.label, r.id]),
    );
    for (const o of DEFAULT_OUTCOMES) {
      const id = have.get(o.name);
      if (id) {
        await tx.query(`UPDATE records SET data = data || $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify({ code: o.code })]);
      } else {
        await tx.query(
          `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'CallOutcomes', $2, $3, $4, $3)`,
          [tenantId, o.name, ownerId, JSON.stringify(o)],
        );
      }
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
