import { BadRequestException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

/** Moduli di configurazione del call center: non sono dati di esempio, restano sempre. */
const KEEP_MODULES = ['CallOutcomes', 'CallSettings'];

export interface CleanupPreview {
  keepDomain: string;
  keepUsers: string[];
  removeUsers: string[];
  records: Record<string, number>;
  totalRecords: number;
}

const like = (domain: string) => `%@${domain.toLowerCase().replace(/^@/, '')}`;

async function inTenant<T>(pool: Pool, tenantId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/** Cosa verrebbe tolto: utenti fuori dal dominio e tutti i record dei moduli. */
export function previewCleanup(pool: Pool, tenantId: string, domain: string): Promise<CleanupPreview> {
  return inTenant(pool, tenantId, async (c) => {
    const users = (await c.query(`SELECT email, lower(email) LIKE $1 AS keep FROM users ORDER BY email`, [like(domain)])).rows;
    const recs = (await c.query(`SELECT module, count(*)::int AS n FROM records WHERE module <> ALL($1::text[]) GROUP BY module ORDER BY module`, [KEEP_MODULES])).rows;
    return {
      keepDomain: domain,
      keepUsers: users.filter((u) => u.keep).map((u) => u.email as string),
      removeUsers: users.filter((u) => !u.keep).map((u) => u.email as string),
      records: Object.fromEntries(recs.map((r) => [r.module as string, r.n as number])),
      totalRecords: recs.reduce((a, r) => a + (r.n as number), 0),
    };
  });
}

/**
 * Pulizia completa: elimina tutti i record (con righe, commenti, email, storico, eventi) e gli utenti fuori dal dominio.
 * Restano utenti del dominio, ruoli, profili, moduli, campi, workflow e rapporti (assegnati all'amministratore che esegue).
 */
export function purgeCleanup(pool: Pool, tenantId: string, domain: string, actorId: string) {
  return inTenant(pool, tenantId, async (c) => {
    const actor = (await c.query(`SELECT 1 FROM users WHERE id = $1 AND is_admin AND active AND lower(email) LIKE $2`, [actorId, like(domain)])).rowCount;
    if (!actor) throw new BadRequestException(`Serve un amministratore con email @${domain.replace(/^@/, '')} per eseguire la pulizia`);
    const kept = (await c.query(`SELECT email FROM users WHERE lower(email) LIKE $1 ORDER BY email`, [like(domain)])).rows.map((x) => x.email as string);
    // rapporti, viste e workflow restano: passano all'amministratore che esegue
    await c.query(`UPDATE reports SET owner_id = $1 WHERE owner_id IN (SELECT id FROM users WHERE lower(email) NOT LIKE $2)`, [actorId, like(domain)]);
    await c.query(`UPDATE list_views SET owner_id = $1 WHERE owner_id IN (SELECT id FROM users WHERE lower(email) NOT LIKE $2)`, [actorId, like(domain)]);
    await c.query(`UPDATE workflows SET created_by = $1 WHERE created_by IN (SELECT id FROM users WHERE lower(email) NOT LIKE $2)`, [actorId, like(domain)]);
    await c.query(`DELETE FROM outbox_events WHERE tenant_id = $1`, [tenantId]);
    const r = await c.query(`DELETE FROM records WHERE module <> ALL($1::text[])`, [KEEP_MODULES]); // righe, storico, commenti, email e workflow_runs cadono in cascata
    await c.query(`DELETE FROM record_counters`);
    const u = await c.query(`DELETE FROM users WHERE lower(email) NOT LIKE $1`, [like(domain)]);
    return { records: r.rowCount ?? 0, users: u.rowCount ?? 0, kept };
  });
}
