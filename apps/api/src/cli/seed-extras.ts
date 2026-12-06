/**
 * Porta ogni modulo ad almeno 10 record di esempio (dati inventati) per un'azienda esistente.
 *   SEED_TENANT=demo npm run seed:extras
 */
import { Pool } from 'pg';
import { loadConfig } from '../config';
import { migrate } from '../db/migrator';
import { topUpDemoData } from '../tenants/demo-extras';
import { ensureStandardModules } from '../tenants/provisioning';

async function main() {
  const slug = process.env.SEED_TENANT ?? 'demo';
  const pool = new Pool({ connectionString: loadConfig().databaseUrl });
  await migrate(pool);
  await ensureStandardModules(pool);
  const t = (await pool.query(`SELECT id FROM tenants WHERE slug = $1`, [slug])).rows[0];
  if (!t) throw new Error(`Azienda "${slug}" non trovata`);
  console.log('Record aggiunti:', await topUpDemoData(pool, t.id));
  await pool.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
