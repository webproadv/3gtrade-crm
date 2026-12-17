import { ConflictException } from '@nestjs/common';
import { Tx } from '../db/database.service';

/** Il blocco vale 3 minuti dall'ultimo rinnovo (la scheda di chiamata lo rinnova ogni minuto). */
export const LOCK_SECONDS = 180;

export interface LeadLock {
  leadId: string;
  userId: string;
  userName: string;
}

/** Blocco attivo di un altro utente su quel lead, se c'è. */
export async function foreignLock(tx: Tx, leadId: string, userId: string): Promise<LeadLock | null> {
  const r = await tx.query(
    `SELECT l.lead_id, l.user_id, coalesce(nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), ''), u.email) AS name
       FROM lead_locks l JOIN users u ON u.id = l.user_id
      WHERE l.lead_id = $1 AND l.user_id <> $2 AND l.locked_at > now() - make_interval(secs => $3)`,
    [leadId, userId, LOCK_SECONDS],
  );
  const row = r.rows[0];
  return row ? { leadId: row.lead_id, userId: row.user_id, userName: row.name } : null;
}

export async function assertNotLocked(tx: Tx, leadId: string, userId: string) {
  const lock = await foreignLock(tx, leadId, userId);
  if (lock) throw new ConflictException(`Lead già in chiamata da ${lock.userName}`);
}
