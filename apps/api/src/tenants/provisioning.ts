import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';
import { CALLCENTER_MODULES, CENTRALINO_CRM_MODULES, STANDARD_MODULES, StandardModule } from '../metadata/standard-modules';
import { Tx } from '../db/database.service';
import { seedCallOutcomes } from '../callcenter/outcomes';
import { DEFAULT_REPORTS } from '../reports/default-reports';
import { DEFAULT_WORKFLOWS } from '../workflows/default-workflows';

export interface NewTenant {
  slug: string;
  name: string;
  admin: { email: string; password: string; firstName: string; lastName: string };
}

async function inTenant<T>(pool: Pool, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function insertField(tx: Tx, tenantId: string, module: string, f: StandardModule['fields'][number], sortOrder: number) {
  await tx.query(
    `INSERT INTO fields (tenant_id, module, name, label, type, block, required, in_list, sort_order, options)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [tenantId, module, f.name, f.label, f.type, f.block, !!f.required, !!f.inList, sortOrder, JSON.stringify(f.options ?? {})],
  );
}

export async function insertModule(tx: Tx, tenantId: string, m: StandardModule, sortOrder: number, isCustom = false) {
  await tx.query(
    `INSERT INTO modules (tenant_id, name, label, label_singular, icon, is_custom, sort_order, label_fields, sharing)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [tenantId, m.name, m.label, m.labelSingular, m.icon, isCustom, sortOrder, m.labelFields, m.sharing],
  );
  let i = 0;
  for (const f of m.fields) await insertField(tx, tenantId, m.name, f, (i += 10));
}

/**
 * Nega ai profili le azioni in `restrictedActions`: al profilo indicato oppure, con null,
 * a tutti i profili tranne "Amministratore".
 */
async function restrictActions(tx: Tx, m: StandardModule, profileId: string | null) {
  if (!m.restrictedActions?.length) return;
  const sets = m.restrictedActions.map((a) => `can_${a} = false`).join(', ');
  if (profileId) {
    await tx.query(`UPDATE profile_module_permissions SET ${sets} WHERE module = $1 AND profile_id = $2`, [m.name, profileId]);
  } else {
    await tx.query(
      `UPDATE profile_module_permissions SET ${sets}
        WHERE module = $1 AND profile_id NOT IN (SELECT id FROM profiles WHERE name = 'Amministratore')`,
      [m.name],
    );
  }
}

/**
 * Profilo "Centralino" (e ruolo omonimo): usa le funzioni TNC del call center. Le vendite non le vedono.
 * Idempotente: se il profilo esiste già non cambia nulla (così le scelte dell'amministratore restano).
 * Restituisce l'id del ruolo creato, oppure null se esisteva già.
 */
export async function ensureCentralino(tx: Tx, tenantId: string): Promise<string | null> {
  if ((await tx.query(`SELECT 1 FROM profiles WHERE name = 'Centralino'`)).rowCount) return null;
  const modules = (await tx.query(`SELECT name FROM modules`)).rows.map((r) => r.name as string);
  if (!modules.includes('Calls')) return null;
  const profileId: string = (
    await tx.query(
      `INSERT INTO profiles (tenant_id, name, description) VALUES ($1, 'Centralino', 'Funzioni del call center (come TNC): chiamate, lead, agenti, archivi') RETURNING id`,
      [tenantId],
    )
  ).rows[0].id;
  for (const m of modules) {
    const cc = CALLCENTER_MODULES.includes(m);
    const crm = CENTRALINO_CRM_MODULES.includes(m);
    await tx.query(
      `INSERT INTO profile_module_permissions (tenant_id, profile_id, module, can_view, can_create, can_edit, can_delete, can_view_all)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $4)`,
      [tenantId, profileId, m, cc || crm, cc || crm, cc],
    );
  }
  // gli archivi (esiti, parametri, zone, operatori, script, messaggi, agenti) restano gestiti dall'amministratore
  for (const m of STANDARD_MODULES) if (CALLCENTER_MODULES.includes(m.name)) await restrictActions(tx, m, profileId);
  // le vendite non vedono la zona call center, tranne l'agenda: ci inseriscono solo i propri slot personali
  await tx.query(
    `UPDATE profile_module_permissions SET can_view = false, can_create = false, can_edit = false, can_delete = false
      WHERE module = ANY($1) AND profile_id IN (SELECT id FROM profiles WHERE name = 'Vendite')`,
    [CALLCENTER_MODULES],
  );
  await tx.query(
    `UPDATE profile_module_permissions
        SET can_view = true, can_create = (module = 'AgentSlots'), can_edit = (module = 'AgentSlots'), can_delete = (module = 'AgentSlots')
      WHERE module IN ('Agents', 'AgentSlots') AND profile_id IN (SELECT id FROM profiles WHERE name = 'Vendite')`,
  );
  const parent = (await tx.query(`SELECT id, path FROM roles WHERE parent_id IS NULL ORDER BY name LIMIT 1`)).rows[0];
  const roleId: string = (
    await tx.query(`INSERT INTO roles (tenant_id, name, parent_id, path) VALUES ($1, 'Centralino', $2, '') RETURNING id`, [tenantId, parent?.id ?? null])
  ).rows[0].id;
  await tx.query(`UPDATE roles SET path = $2 WHERE id = $1`, [roleId, parent ? `${parent.path}::${roleId}` : roleId]);
  await tx.query(`INSERT INTO role_profiles (tenant_id, role_id, profile_id) VALUES ($1, $2, $3)`, [tenantId, roleId, profileId]);
  return roleId;
}

/**
 * Modello dei permessi per profilo:
 *  - Centralino: vede e scrive su tutto (tutte le agende, compreso il manager); elimina solo i dati del call center;
 *  - Direzione: vede tutto e gestisce i dati, ma non gli archivi di configurazione (non è amministratore);
 *  - Vendite (commerciali e responsabile vendite): solo CRM, solo i propri record e quelli dei collaboratori, niente TNC.
 * Gli archivi di configurazione (restrictedActions) restano all'amministratore.
 */
export async function applyPermissionModel(tx: Tx, tenantId: string) {
  const modules = (await tx.query(`SELECT name FROM modules`)).rows.map((r) => r.name as string);
  const restricted = new Map(STANDARD_MODULES.filter((m) => m.restrictedActions?.length).map((m) => [m.name, m]));
  const profile = async (name: string, description: string) => {
    const r = await tx.query(`SELECT id FROM profiles WHERE name = $1`, [name]);
    if (r.rows[0]) return r.rows[0].id as string;
    return (await tx.query(`INSERT INTO profiles (tenant_id, name, description) VALUES ($1, $2, $3) RETURNING id`, [tenantId, name, description]))
      .rows[0].id as string;
  };
  const centralino = await profile('Centralino', 'Funzioni del call center (come TNC): chiamate, lead, agenti, archivi');
  const direzione = await profile('Direzione', 'Vede tutto e gestisce i dati; non modifica la configurazione');
  for (const m of modules) {
    const cc = CALLCENTER_MODULES.includes(m);
    for (const [pid, del] of [
      [centralino, cc],
      [direzione, true],
    ] as [string, boolean][]) {
      await tx.query(
        `INSERT INTO profile_module_permissions (tenant_id, profile_id, module, can_view, can_create, can_edit, can_delete, can_view_all)
         VALUES ($1, $2, $3, true, true, true, $4, true)
         ON CONFLICT (profile_id, module) DO UPDATE
           SET can_view = true, can_create = true, can_edit = true, can_delete = $4, can_view_all = true`,
        [tenantId, pid, m, del],
      );
      if (restricted.has(m)) await restrictActions(tx, restricted.get(m)!, pid);
    }
  }
  // la Direzione usa il proprio profilo (l'amministratore resta tale grazie al flag sull'utente)
  await tx.query(
    `DELETE FROM role_profiles WHERE role_id IN (SELECT id FROM roles WHERE name = 'Direzione')
        AND profile_id IN (SELECT id FROM profiles WHERE name = 'Amministratore')`,
  );
  await tx.query(
    `INSERT INTO role_profiles (tenant_id, role_id, profile_id) SELECT $1, id, $2 FROM roles WHERE name = 'Direzione' ON CONFLICT DO NOTHING`,
    [tenantId, direzione],
  );
  // il responsabile vendite ha i permessi dei commerciali: niente più profilo Centralino
  await tx.query(
    `DELETE FROM role_profiles WHERE profile_id = $1 AND role_id IN (SELECT id FROM roles WHERE name = 'Responsabile vendite')`,
    [centralino],
  );
  await tx.query(`UPDATE tenants SET permissions_v2_at = now() WHERE id = $1`, [tenantId]);
}

/** Rapporti di esempio condivisi, di proprietà dell'amministratore indicato. */
async function insertDefaultReports(tx: Tx, tenantId: string, ownerId: string) {
  for (const r of DEFAULT_REPORTS) {
    await tx.query(
      `INSERT INTO reports (tenant_id, name, description, module, config, shared, owner_id)
       VALUES ($1, $2, $3, $4, $5, true, $6)`,
      [tenantId, r.name, r.description, r.module, JSON.stringify(r.config), ownerId],
    );
  }
  await tx.query(`UPDATE tenants SET default_reports_at = now() WHERE id = $1`, [tenantId]);
}

/** Workflow di esempio (vedi default-workflows.ts), creati una sola volta per azienda. */
async function insertDefaultWorkflows(tx: Tx, tenantId: string, ownerId: string) {
  const modules = new Set((await tx.query(`SELECT name FROM modules`)).rows.map((r) => r.name));
  for (const w of DEFAULT_WORKFLOWS) {
    if (!modules.has(w.module)) continue;
    await tx.query(
      `INSERT INTO workflows (tenant_id, name, description, module, active, trigger, conditions, actions, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tenantId,
        w.name,
        w.description,
        w.module,
        w.active,
        JSON.stringify(w.trigger),
        JSON.stringify(w.conditions),
        JSON.stringify(w.actions),
        ownerId,
      ],
    );
  }
  await tx.query(`UPDATE tenants SET default_workflows_at = now() WHERE id = $1`, [tenantId]);
}

/**
 * Ogni utente attivo ha la sua agenda: crea il record Agente per chi non ce l'ha
 * (centralino, direzione, responsabili…), così compare in lavagna e agende.
 * Chi ha già un record (anche eliminato) non viene toccato.
 */
export async function syncUserAgents(tx: Tx, tenantId: string): Promise<number> {
  const r = await tx.query(
    `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by)
     SELECT u.tenant_id, 'Agents', trim(u.first_name || ' ' || u.last_name), u.id,
            jsonb_build_object('name', trim(u.first_name || ' ' || u.last_name), 'user_id', u.id::text, 'active', true,
                               'work_start', '09:00', 'work_end', '18:00', 'max_daily_appointments', 0),
            u.id
       FROM users u
      WHERE u.tenant_id = $1 AND u.active
        AND EXISTS (SELECT 1 FROM modules WHERE name = 'Agents')
        AND NOT EXISTS (SELECT 1 FROM records a WHERE a.module = 'Agents' AND a.data->>'user_id' = u.id::text)`,
    [tenantId],
  );
  return r.rowCount ?? 0;
}

/**
 * Allinea i tenant esistenti ai moduli standard del codice: aggiunge i moduli
 * e i campi standard mancanti senza toccare quelli già presenti o personalizzati.
 * Un modulo nuovo eredita i permessi dei profili da `inheritPermissionsFrom`.
 * Restituisce l'elenco delle aggiunte, per il log.
 */
export async function ensureStandardModules(pool: Pool): Promise<string[]> {
  const added: string[] = [];
  const tenants = (
    await pool.query<{ id: string; slug: string; default_reports_at: Date | null; default_workflows_at: Date | null; permissions_v2_at: Date | null }>(
      `SELECT id, slug, default_reports_at, default_workflows_at, permissions_v2_at FROM tenants`,
    )
  ).rows;
  for (const t of tenants) {
    await inTenant(pool, t.id, async (tx) => {
      // aziende create prima dei rapporti: ricevono una sola volta i rapporti di esempio
      if (!t.default_reports_at) {
        const admin = (
          await tx.query(`SELECT id FROM users WHERE is_admin AND active ORDER BY created_at LIMIT 1`)
        ).rows[0];
        if (admin) {
          await insertDefaultReports(tx, t.id, admin.id);
          added.push(`${t.slug}: rapporti di esempio`);
        }
      }
      const existing = new Set((await tx.query(`SELECT name FROM modules`)).rows.map((r) => r.name));
      for (const m of STANDARD_MODULES) {
        if (!existing.has(m.name)) {
          const max = (await tx.query(`SELECT coalesce(max(sort_order), 0) AS m FROM modules WHERE NOT is_custom`)).rows[0].m;
          await insertModule(tx, t.id, m, max + 10);
          if (m.inheritPermissionsFrom) {
            await tx.query(
              `INSERT INTO profile_module_permissions (tenant_id, profile_id, module, can_view, can_create, can_edit, can_delete)
               SELECT tenant_id, profile_id, $1, can_view, can_create, can_edit, can_delete
                 FROM profile_module_permissions WHERE module = $2`,
              [m.name, m.inheritPermissionsFrom],
            );
            // il profilo "Amministratore" resta completo, gli altri ricevono le restrizioni del modulo
            await restrictActions(tx, m, null);
          }
          if (m.name === 'CallSettings') {
            const admin = (await tx.query(`SELECT id FROM users WHERE is_admin AND active ORDER BY created_at LIMIT 1`)).rows[0];
            if (admin) await seedCallOutcomes(tx, t.id, admin.id);
          }
          added.push(`${t.slug}: modulo ${m.name}`);
          continue;
        }
        if (m.renamedFrom) {
          const r = await tx.query(
            `UPDATE modules SET label = $2, label_singular = $3 WHERE name = $1 AND label = $4 AND label_singular = $5`,
            [m.name, m.label, m.labelSingular, m.renamedFrom.label, m.renamedFrom.labelSingular],
          );
          if (r.rowCount) added.push(`${t.slug}: modulo ${m.name} rinominato in ${m.label}`);
        }
        const existingFields = new Map<string, { id: string; options: { values?: string[] } }>(
          (await tx.query(`SELECT id, name, options FROM fields WHERE module = $1`, [m.name])).rows.map((r) => [r.name, r]),
        );
        const max = (await tx.query(`SELECT coalesce(max(sort_order), 0) AS m FROM fields WHERE module = $1`, [m.name])).rows[0].m;
        let order = max;
        for (const f of m.fields) {
          const cur = existingFields.get(f.name);
          if (cur) {
            // nuovi valori degli elenchi standard: aggiunti in coda, senza togliere quelli dell'azienda
            const have = cur.options.values ?? [];
            const missing = (f.options?.values ?? []).filter((v) => !have.includes(v));
            if (missing.length && (f.type === 'picklist' || f.type === 'multipicklist')) {
              await tx.query(`UPDATE fields SET options = jsonb_set(options, '{values}', $2::jsonb) WHERE id = $1`, [
                cur.id,
                JSON.stringify([...have, ...missing]),
              ]);
              added.push(`${t.slug}: valori ${m.name}.${f.name} (${missing.join(', ')})`);
            }
            continue;
          }
          await insertField(tx, t.id, m.name, f, (order += 10));
          added.push(`${t.slug}: campo ${m.name}.${f.name}`);
        }
      }
      // "Crea PDA" accanto alla fase di vendita; origine opportunità e provenienza PDA riportate dal sistema (non modificabili)
      await tx.query(
        `UPDATE fields f SET sort_order = s.sort_order + 1
           FROM fields s
          WHERE f.module = 'Opportunities' AND f.name = 'create_pda' AND s.module = 'Opportunities' AND s.name = 'sales_stage'
            AND f.tenant_id = s.tenant_id AND f.sort_order <> s.sort_order + 1`,
      );
      // tipo contatto predefinito dei lead: B2B (il B2C è raro)
      await tx.query(
        `UPDATE fields SET options = options || '{"default": "B2B", "values": ["B2B", "B2C"]}'::jsonb
          WHERE module = 'Leads' AND name = 'customer_type' AND options->>'default' = 'B2C'`,
      );
      await tx.query(
        `UPDATE fields SET options = options || '{"computed": true}'::jsonb
          WHERE ((module = 'Opportunities' AND name = 'lead_source') OR (module = 'SalesOrders' AND name = 'source'))
            AND NOT coalesce((options->>'computed')::boolean, false)`,
      );
      // la chiamata a un lead non ha un contatto: le aziende create con la prima versione avevano ancora il vincolo
      const relaxed = await tx.query(`UPDATE fields SET required = false WHERE module = 'Calls' AND name = 'contact_id' AND required`);
      if (relaxed.rowCount) added.push(`${t.slug}: Calls.contact_id non più obbligatorio`);
      if (await ensureCentralino(tx, t.id)) added.push(`${t.slug}: profilo e ruolo Centralino`);
      await syncUserAgents(tx, t.id);
      if (!t.permissions_v2_at) {
        await applyPermissionModel(tx, t.id);
        added.push(`${t.slug}: permessi Centralino, Direzione e Vendite`);
      }
      // agende: ogni slot è visibile al suo consulente e al centralino (non ai colleghi); lo slot appartiene al consulente dell'agenda
      await tx.query(`UPDATE modules SET sharing = 'private' WHERE name = 'AgentSlots' AND sharing = 'public_read'`);
      await tx.query(
        `UPDATE records s SET owner_id = (a.data->>'user_id')::uuid
           FROM records a
          WHERE s.module = 'AgentSlots' AND a.module = 'Agents' AND a.id::text = s.data->>'agent_id'
            AND a.data->>'user_id' IS NOT NULL AND s.owner_id <> (a.data->>'user_id')::uuid`,
      );
      // esiti call center salvati prima delle sigle TNC: si aggiornano una sola volta
      const adminForOutcomes = (await tx.query(`SELECT id FROM users WHERE is_admin AND active ORDER BY created_at LIMIT 1`)).rows[0];
      if (adminForOutcomes && existing.has('CallOutcomes') && (await seedCallOutcomes(tx, t.id, adminForOutcomes.id))) {
        added.push(`${t.slug}: esiti call center aggiornati`);
      }
      // aziende create prima dei workflow: ricevono una sola volta i workflow di esempio
      if (!t.default_workflows_at) {
        const admin = (
          await tx.query(`SELECT id FROM users WHERE is_admin AND active ORDER BY created_at LIMIT 1`)
        ).rows[0];
        if (admin) {
          await insertDefaultWorkflows(tx, t.id, admin.id);
          added.push(`${t.slug}: workflow di esempio`);
        }
      }
    });
  }
  return added;
}

/**
 * Crea un tenant con ruoli, profili, moduli standard e utente amministratore.
 * Restituisce gli id principali.
 */
export async function provisionTenant(pool: Pool, t: NewTenant) {
  const tenantId: string = (
    await pool.query(`INSERT INTO tenants (slug, name) VALUES ($1, $2) RETURNING id`, [t.slug, t.name])
  ).rows[0].id;

  return inTenant(pool, tenantId, async (tx) => {
    const role = async (name: string, parent?: { id: string; path: string }) => {
      const id: string = (
        await tx.query(
          `INSERT INTO roles (tenant_id, name, parent_id, path) VALUES ($1, $2, $3, '') RETURNING id`,
          [tenantId, name, parent?.id ?? null],
        )
      ).rows[0].id;
      const path = parent ? `${parent.path}::${id}` : id;
      await tx.query(`UPDATE roles SET path = $2 WHERE id = $1`, [id, path]);
      return { id, path };
    };
    const ceo = await role('Direzione');
    const salesManager = await role('Responsabile vendite', ceo);
    const salesRep = await role('Commerciale', salesManager);

    const profile = async (name: string, description: string) =>
      (
        await tx.query(`INSERT INTO profiles (tenant_id, name, description) VALUES ($1, $2, $3) RETURNING id`, [
          tenantId,
          name,
          description,
        ])
      ).rows[0].id as string;
    const adminProfile = await profile('Amministratore', 'Accesso completo a tutti i moduli');
    const salesProfile = await profile('Vendite', 'Gestione di aziende, contatti e opportunità');

    let order = 0;
    for (const m of STANDARD_MODULES) {
      await insertModule(tx, tenantId, m, (order += 10));
      await tx.query(
        `INSERT INTO profile_module_permissions (tenant_id, profile_id, module, can_view, can_create, can_edit, can_delete)
         VALUES ($1, $2, $3, true, true, true, true), ($1, $4, $3, true, true, true, $5)`,
        [tenantId, adminProfile, m.name, salesProfile, m.name === 'Opportunities' || m.name === 'Activities'],
      );
      await restrictActions(tx, m, salesProfile);
    }

    for (const [roleId, profileId] of [
      [ceo.id, adminProfile],
      [salesManager.id, salesProfile],
      [salesRep.id, salesProfile],
    ]) {
      await tx.query(`INSERT INTO role_profiles (tenant_id, role_id, profile_id) VALUES ($1, $2, $3)`, [
        tenantId,
        roleId,
        profileId,
      ]);
    }

    const adminId: string = (
      await tx.query(
        `INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role_id, is_admin)
         VALUES ($1, lower($2), $3, $4, $5, $6, true) RETURNING id`,
        [tenantId, t.admin.email, await bcrypt.hash(t.admin.password, 10), t.admin.firstName, t.admin.lastName, ceo.id],
      )
    ).rows[0].id;

    const centralinoRole = await ensureCentralino(tx, tenantId);
    await applyPermissionModel(tx, tenantId);
    await insertDefaultReports(tx, tenantId, adminId);
    await seedCallOutcomes(tx, tenantId, adminId);
    await insertDefaultWorkflows(tx, tenantId, adminId);

    return {
      tenantId,
      adminId,
      roles: { ceo: ceo.id, salesManager: salesManager.id, salesRep: salesRep.id, centralino: centralinoRole as string },
      profiles: { admin: adminProfile, sales: salesProfile },
    };
  });
}

/**
 * Crea l'azienda iniziale dalle variabili d'ambiente se non esiste ancora:
 * INIT_TENANT_SLUG, INIT_TENANT_NAME, INIT_ADMIN_EMAIL, INIT_ADMIN_PASSWORD
 * (facoltativi INIT_ADMIN_FIRST_NAME, INIT_ADMIN_LAST_NAME).
 * Restituisce lo slug creato, oppure null se non c'era nulla da fare.
 */
export async function provisionFromEnv(pool: Pool, env: NodeJS.ProcessEnv): Promise<string | null> {
  const slug = env.INIT_TENANT_SLUG?.trim().toLowerCase();
  if (!slug) return null;
  const email = env.INIT_ADMIN_EMAIL?.trim();
  const password = env.INIT_ADMIN_PASSWORD ?? '';
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw new Error('INIT_TENANT_SLUG: solo lettere minuscole, numeri e trattini');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('INIT_ADMIN_EMAIL mancante o non valida');
  if (password.length < 10) throw new Error('INIT_ADMIN_PASSWORD deve avere almeno 10 caratteri');
  const exists = await pool.query(`SELECT 1 FROM tenants WHERE slug = $1`, [slug]);
  if (exists.rowCount) return null;
  await provisionTenant(pool, {
    slug,
    name: env.INIT_TENANT_NAME?.trim() || slug,
    admin: {
      email,
      password,
      firstName: env.INIT_ADMIN_FIRST_NAME ?? 'Amministratore',
      lastName: env.INIT_ADMIN_LAST_NAME ?? '',
    },
  });
  return slug;
}
