/**
 * Test end-to-end su PostgreSQL reale.
 * Richiede TEST_DATABASE_URL (default: postgres://crm:crm@localhost:5432/crm_test).
 * Il database viene svuotato all'avvio.
 */
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config';
import { assertRlsEnforced, migrate } from '../src/db/migrator';
import { EVENT_HANDLERS, EventHandler } from '../src/events/event-handlers';
import { OutboxWorker } from '../src/events/outbox.worker';
import { MailerService } from '../src/workflows/mailer.service';
import { AgentDigestService } from '../src/callcenter/agent-digest.service';
import { WorkflowEngine } from '../src/workflows/workflow-engine';
import { topUpDemoData } from '../src/tenants/demo-extras';
import { ensureStandardModules, provisionFromEnv, provisionTenant } from '../src/tenants/provisioning';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://crm:crm@localhost:5432/crm_test';
const PASSWORD = 'password123';

let app: INestApplication;
let pool: Pool;
let acme: Awaited<ReturnType<typeof provisionTenant>>;
const tokens: Record<string, string> = {};
const seen: string[] = [];

async function login(tenant: string, email: string, password = PASSWORD) {
  const r = await request(app.getHttpServer()).post('/api/auth/login').send({ tenant, email, password });
  expect(r.status).toBe(201);
  return r.body.accessToken as string;
}

const as = (who: string) => ({
  get: (url: string) => request(app.getHttpServer()).get(`/api${url}`).set('authorization', `Bearer ${tokens[who]}`),
  post: (url: string, body: object) =>
    request(app.getHttpServer()).post(`/api${url}`).set('authorization', `Bearer ${tokens[who]}`).send(body),
  patch: (url: string, body: object) =>
    request(app.getHttpServer()).patch(`/api${url}`).set('authorization', `Bearer ${tokens[who]}`).send(body),
  put: (url: string, body: object) =>
    request(app.getHttpServer()).put(`/api${url}`).set('authorization', `Bearer ${tokens[who]}`).send(body),
  del: (url: string) => request(app.getHttpServer()).delete(`/api${url}`).set('authorization', `Bearer ${tokens[who]}`),
});

beforeAll(async () => {
  pool = new Pool({ connectionString: DB });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await assertRlsEnforced(pool, true, () => undefined);
  await migrate(pool);
  acme = await provisionTenant(pool, {
    slug: 'acme',
    name: 'Acme',
    admin: { email: 'admin@acme.test', password: PASSWORD, firstName: 'Ada', lastName: 'Admin' },
  });
  await provisionTenant(pool, {
    slug: 'other',
    name: 'Other',
    admin: { email: 'admin@other.test', password: PASSWORD, firstName: 'Otto', lastName: 'Other' },
  });

  const spy: EventHandler = {
    name: 'spy',
    supports: () => true,
    handle: async (e) => {
      seen.push(`${e.type}:${e.payload.module}`);
    },
  };
  app = await NestFactory.create(
    AppModule.forRoot({ ...loadConfig({}), databaseUrl: DB, workerEnabled: false, smtpUrl: 'json' }),
    { logger: false },
  );
  // aggiunge un gestore di test all'elenco dei gestori di eventi
  app.get<EventHandler[]>(EVENT_HANDLERS).push(spy);
  app.setGlobalPrefix('api');
  await app.init();

  tokens.admin = await login('acme', 'admin@acme.test');
  tokens.other = await login('other', 'admin@other.test');

  const mk = async (email: string, roleId: string) =>
    (
      await as('admin').post('/admin/users', { email, password: PASSWORD, firstName: 'U', lastName: email, roleId })
    ).body.id;
  await mk('manager@acme.test', acme.roles.salesManager);
  await mk('rep1@acme.test', acme.roles.salesRep);
  await mk('rep2@acme.test', acme.roles.salesRep);
  await mk('centralino@acme.test', acme.roles.centralino);
  tokens.manager = await login('acme', 'manager@acme.test');
  tokens.rep1 = await login('acme', 'rep1@acme.test');
  tokens.rep2 = await login('acme', 'rep2@acme.test');
  tokens.cc = await login('acme', 'centralino@acme.test');
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('autenticazione', () => {
  it('rifiuta credenziali errate e richieste senza token', async () => {
    const bad = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ tenant: 'acme', email: 'admin@acme.test', password: 'sbagliata' });
    expect(bad.status).toBe(401);
    expect((await request(app.getHttpServer()).get('/api/modules')).status).toBe(401);
  });

  it('restituisce il profilo utente', async () => {
    const me = await as('rep1').get('/auth/me');
    expect(me.body).toMatchObject({ email: 'rep1@acme.test', isAdmin: false, role: 'Commerciale' });
    expect(me.body.permissions.Accounts).toMatchObject({ view: true, create: true, edit: true, delete: false });
  });

  it('blocca gli accessi dopo troppi tentativi falliti', async () => {
    const attempt = (password: string) =>
      request(app.getHttpServer()).post('/api/auth/login').send({ tenant: 'acme', email: 'nessuno@acme.test', password });
    for (let i = 0; i < 10; i++) expect((await attempt('sbagliata')).status).toBe(401);
    expect((await attempt('sbagliata')).status).toBe(429);
    // gli altri utenti non sono bloccati
    expect(await login('acme', 'admin@acme.test')).toBeTruthy();
  });

  it('permette di cambiare la propria password', async () => {
    const wrong = await as('other').post('/auth/password', { currentPassword: 'errata', newPassword: 'nuovapass123' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors.currentPassword).toBeDefined();
    const short = await as('other').post('/auth/password', { currentPassword: PASSWORD, newPassword: 'corta' });
    expect(short.status).toBe(400);
    const ok = await as('other').post('/auth/password', { currentPassword: PASSWORD, newPassword: 'nuovapass123' });
    expect(ok.status).toBe(201);
    expect(await login('other', 'admin@other.test', 'nuovapass123')).toBeTruthy();
    const old = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ tenant: 'other', email: 'admin@other.test', password: PASSWORD });
    expect(old.status).toBe(401);
  });

  it('crea l\'azienda iniziale dalle variabili INIT_* una sola volta', async () => {
    const env = {
      INIT_TENANT_SLUG: 'Nuova',
      INIT_TENANT_NAME: 'Nuova Srl',
      INIT_ADMIN_EMAIL: 'capo@nuova.test',
      INIT_ADMIN_PASSWORD: 'unapassword-lunga',
    };
    await expect(provisionFromEnv(pool, { ...env, INIT_ADMIN_PASSWORD: 'corta' })).rejects.toThrow('INIT_ADMIN_PASSWORD');
    expect(await provisionFromEnv(pool, env)).toBe('nuova');
    expect(await provisionFromEnv(pool, env)).toBeNull();
    expect(await provisionFromEnv(pool, {})).toBeNull();
    expect(await login('nuova', 'capo@nuova.test', 'unapassword-lunga')).toBeTruthy();
  });
});

describe('record e permessi', () => {
  let accountId: string;

  it('crea un\'azienda con validazione dei campi', async () => {
    const bad = await as('rep1').post('/records/Accounts', { data: { email: 'x' } });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toMatchObject({ email: expect.any(String), name: 'campo obbligatorio' });

    const ok = await as('rep1').post('/records/Accounts', {
      data: { name: 'Rossi S.r.l.', account_type: 'Cliente', employees: '12' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ label: 'Rossi S.r.l.', data: { employees: 12 }, permissions: { edit: true, delete: false } });
    accountId = ok.body.id;
  });

  it('applica la gerarchia dei ruoli', async () => {
    expect((await as('rep1').get(`/records/Accounts/${accountId}`)).status).toBe(200);
    expect((await as('manager').get(`/records/Accounts/${accountId}`)).status).toBe(200);
    expect((await as('rep2').get(`/records/Accounts/${accountId}`)).status).toBe(403);
    expect((await as('rep2').get('/records/Accounts')).body.total).toBe(0);
    expect((await as('manager').get('/records/Accounts')).body.total).toBe(1);
  });

  it('isola i tenant', async () => {
    expect((await as('other').get(`/records/Accounts/${accountId}`)).status).toBe(404);
    expect((await as('other').get('/records/Accounts')).body.total).toBe(0);
  });

  it('rispetta la condivisione a livello di modulo', async () => {
    await as('admin').patch('/admin/modules/Accounts', { sharing: 'public_read' });
    expect((await as('rep2').get(`/records/Accounts/${accountId}`)).body.permissions).toEqual({ edit: false, delete: false });
    expect((await as('rep2').patch(`/records/Accounts/${accountId}`, { data: { phone: '1' } })).status).toBe(403);
    await as('admin').patch('/admin/modules/Accounts', { sharing: 'private' });
  });

  it('nega le azioni non previste dal profilo', async () => {
    expect((await as('rep1').del(`/records/Accounts/${accountId}`)).status).toBe(403);
    expect((await as('rep1').get('/admin/users')).status).toBe(403);
  });

  it('valida le relazioni e mostra liste correlate e storico', async () => {
    const badRel = await as('rep1').post('/records/Contacts', {
      data: { last_name: 'Bianchi', account_id: '00000000-0000-0000-0000-000000000000' },
    });
    expect(badRel.status).toBe(400);

    const contact = await as('rep1').post('/records/Contacts', {
      data: { first_name: 'Anna', last_name: 'Bianchi', account_id: accountId },
    });
    expect(contact.status).toBe(201);
    expect(contact.body.label).toBe('Anna Bianchi');
    expect(contact.body.refs.records[accountId].label).toBe('Rossi S.r.l.');

    const opp = await as('rep1').post('/records/Opportunities', {
      data: { name: 'Fornitura', account_id: accountId, amount: 1000, close_date: '2027-01-31', sales_stage: 'Proposta' },
    });
    expect(opp.status).toBe(201);

    const rel = await as('rep1').get(`/records/Accounts/${accountId}/related`);
    const byModule = Object.fromEntries(rel.body.map((r: any) => [`${r.module}.${r.field}`, r.total]));
    expect(byModule).toEqual({
      'Leads.converted_account_id': 0,
      'Accounts.parent_account_id': 0,
      'Contacts.account_id': 1,
      'Opportunities.account_id': 1,
      'Activities.account_id': 0,
      'SalesOrders.account_id': 0,
    });

    const upd = await as('rep1').patch(`/records/Opportunities/${opp.body.id}`, { data: { sales_stage: 'Chiusa vinta' } });
    expect(upd.body.data.sales_stage).toBe('Chiusa vinta');
    const hist = await as('rep1').get(`/records/Opportunities/${opp.body.id}/history`);
    expect(hist.body.map((h: any) => h.action)).toEqual(['update', 'create']);
    expect(hist.body[0].changes.sales_stage).toEqual(['Proposta', 'Chiusa vinta']);
  });

  it('filtra, cerca e ordina', async () => {
    await as('rep1').post('/records/Accounts', { data: { name: 'Alfa SpA', account_type: 'Prospect', employees: 500 } });
    const q = await as('rep1').get('/records/Accounts?q=alfa');
    expect(q.body.items.map((i: any) => i.label)).toEqual(['Alfa SpA']);
    const f = await as('rep1').get('/records/Accounts?filter[account_type]=Cliente');
    expect(f.body.items.map((i: any) => i.label)).toEqual(['Rossi S.r.l.']);
    const s = await as('rep1').get('/records/Accounts?sort=employees&dir=desc');
    expect(s.body.items.map((i: any) => i.data.employees)).toEqual([500, 12]);
    expect((await as('rep1').get('/records/Accounts?sort=nonesiste')).status).toBe(400);
  });
});

describe('metadati personalizzabili', () => {
  it('aggiunge un campo personalizzato e lo valida', async () => {
    const field = await as('admin').post('/admin/modules/Accounts/fields', {
      label: 'Classe cliente',
      type: 'picklist',
      inList: true,
      options: { values: ['A', 'B', 'C'] },
    });
    expect(field.status).toBe(201);
    expect(field.body).toMatchObject({ name: 'cf_classe_cliente', isCustom: true });

    const mod = await as('rep1').get('/modules/Accounts');
    expect(mod.body.fields.map((f: any) => f.name)).toContain('cf_classe_cliente');

    expect((await as('rep1').post('/records/Accounts', { data: { name: 'Z', cf_classe_cliente: 'Z' } })).status).toBe(400);
    const ok = await as('rep1').post('/records/Accounts', { data: { name: 'Beta', cf_classe_cliente: 'B' } });
    expect(ok.body.data.cf_classe_cliente).toBe('B');
  });

  it('nasconde i campi secondo il profilo', async () => {
    const mod = await as('admin').get('/admin/modules');
    const revenue = mod.body.find((m: any) => m.name === 'Accounts').fields.find((f: any) => f.name === 'annual_revenue');
    await as('admin').put(`/admin/profiles/${acme.profiles.sales}/permissions`, {
      fields: { [revenue.id]: { visible: false, editable: false } },
    });
    const created = await as('admin').post('/records/Accounts', { data: { name: 'Gamma', annual_revenue: 1000 } });
    await as('admin').patch(`/records/Accounts/${created.body.id}`, { ownerId: (await as('rep1').get('/auth/me')).body.id });

    const seenByRep = await as('rep1').get(`/records/Accounts/${created.body.id}`);
    expect(seenByRep.body.data.annual_revenue).toBeUndefined();
    expect(seenByRep.body.data.name).toBe('Gamma');
    const write = await as('rep1').patch(`/records/Accounts/${created.body.id}`, { data: { annual_revenue: 5 } });
    expect(write.status).toBe(400);
  });

  it('crea un modulo personalizzato utilizzabile subito', async () => {
    const m = await as('admin').post('/admin/modules', { name: 'Projects', label: 'Progetti', labelSingular: 'Progetto' });
    expect(m.status).toBe(201);
    await as('admin').post('/admin/modules/Projects/fields', { label: 'Cliente', type: 'relation', options: { module: 'Accounts' } });
    const r = await as('admin').post('/records/Projects', { data: { name: 'Nuovo stabilimento' } });
    expect(r.status).toBe(201);
    // i commerciali non hanno ancora permessi sul nuovo modulo
    expect((await as('rep1').get('/records/Projects')).status).toBe(403);
    await as('admin').put(`/admin/profiles/${acme.profiles.sales}/permissions`, {
      modules: { Projects: { view: true, create: true, edit: true, delete: false } },
    });
    expect((await as('rep1').get('/records/Projects')).status).toBe(200);
  });
});

describe('attività e calendario', () => {
  let accountId: string;
  let activityId: string;

  beforeAll(async () => {
    accountId = (await as('rep1').post('/records/Accounts', { data: { name: 'Delta Srl' } })).body.id;
  });

  it('crea un\'attività con i valori predefiniti', async () => {
    const r = await as('rep1').post('/records/Activities', {
      data: { subject: 'Chiamare il cliente', start: '2027-03-10T09:00:00+01:00', account_id: accountId },
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      activity_type: 'Compito',
      status: 'Pianificata',
      priority: 'Media',
      start: '2027-03-10T08:00:00.000Z',
    });
    activityId = r.body.id;
    const rel = await as('rep1').get(`/records/Accounts/${accountId}/related`);
    expect(rel.body.find((x: any) => x.module === 'Activities').total).toBe(1);
  });

  it('rifiuta una fine precedente all\'inizio, anche in modifica', async () => {
    const bad = await as('rep1').post('/records/Activities', {
      data: { subject: 'X', start: '2027-03-10T10:00:00Z', end: '2027-03-10T09:00:00Z' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors.end).toBeDefined();
    const upd = await as('rep1').patch(`/records/Activities/${activityId}`, { data: { end: '2027-03-10T07:00:00Z' } });
    expect(upd.status).toBe(400);
  });

  it('restituisce le attività dell\'intervallo nel calendario, rispettando la visibilità', async () => {
    await as('rep1').post('/records/Activities', {
      data: { subject: 'Riunione', activity_type: 'Appuntamento', start: '2027-03-12T14:00:00Z', end: '2027-03-12T15:00:00Z' },
    });
    await as('rep1').post('/records/Activities', { data: { subject: 'Fuori intervallo', start: '2027-04-20T09:00:00Z' } });

    const cal = await as('rep1').get('/calendar?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z');
    expect(cal.status).toBe(200);
    expect(cal.body.items.map((i: any) => i.label)).toEqual(['Chiamare il cliente', 'Riunione']);
    expect((await as('rep2').get('/calendar?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z')).body.total).toBe(0);
    expect((await as('manager').get('/calendar?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z')).body.total).toBe(2);
    expect((await as('rep1').get('/calendar?from=2027-01-01T00:00:00Z&to=2027-06-01T00:00:00Z')).status).toBe(400);
  });

  it('filtra per intervallo nelle liste e valida i campi ammessi', async () => {
    const r = await as('rep1').get('/records/Activities?after[start]=2027-03-11T00:00:00Z&sort=start&dir=asc');
    expect(r.body.items.map((i: any) => i.label)).toEqual(['Riunione', 'Fuori intervallo']);
    expect((await as('rep1').get('/records/Activities?after[subject]=a')).status).toBe(400);
    const num = await as('rep1').get('/records/Accounts?after[employees]=100');
    expect(num.body.items.every((i: any) => i.data.employees >= 100)).toBe(true);
  });

  it('aggiunge il modulo Attività ai tenant esistenti ereditando i permessi', async () => {
    const tenant = (await pool.query(`SELECT id FROM tenants WHERE slug = 'other'`)).rows[0].id;
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    await client.query(`DELETE FROM profile_module_permissions WHERE module = 'Activities'`);
    await client.query(`DELETE FROM modules WHERE name = 'Activities'`);
    await client.query(`DELETE FROM fields WHERE module = 'Accounts' AND name = 'pec'`);
    await client.query(`UPDATE fields SET required = true WHERE module = 'Calls' AND name = 'contact_id'`);
    await client.query(`UPDATE modules SET label = 'Aziende', label_singular = 'Azienda' WHERE name = 'Accounts'`);
    // un elenco con un valore personalizzato dell'azienda e senza uno dei valori standard
    await client.query(
      `UPDATE fields SET options = jsonb_set(options, '{values}', '["Cliente", "Prospect", "Partner", "Fornitore", "Rivenditore"]')
        WHERE module = 'Accounts' AND name = 'account_type'`,
    );
    await client.query('COMMIT');
    client.release();
    expect((await as('other').get('/records/Activities')).status).toBe(404);

    const added = await ensureStandardModules(pool);
    expect(added).toEqual([
      'other: modulo Accounts rinominato in Clienti',
      'other: valori Accounts.account_type (Concorrente)',
      'other: campo Accounts.pec',
      'other: modulo Activities',
      'other: Calls.contact_id non più obbligatorio',
    ]);
    const meta = await as('other').get('/modules/Accounts');
    expect(meta.body.label).toBe('Clienti');
    expect(meta.body.fields.find((f: any) => f.name === 'account_type').options.values).toEqual([
      'Cliente', 'Prospect', 'Partner', 'Fornitore', 'Rivenditore', 'Concorrente',
    ]);
    expect((await as('other').get('/records/Activities')).status).toBe(200);
    expect(meta.body.fields.length).toBeGreaterThan(0);
    expect((await as('other').get('/modules/Calls')).body.fields.find((f: any) => f.name === 'contact_id').required).toBe(false);
    expect(await ensureStandardModules(pool)).toEqual([]);
  });
});

describe('eventi in background', () => {
  it('processa l\'outbox con i gestori registrati', async () => {
    const worker = app.get(OutboxWorker);
    while ((await worker.tick()) > 0);
    expect(seen).toEqual(expect.arrayContaining(['record.created:Accounts', 'record.updated:Opportunities']));
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.worker', 'on', true)`);
    const counts = await client.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE processed_at IS NULL)::int AS pending FROM outbox_events`,
    );
    await client.query('COMMIT');
    client.release();
    expect(counts.rows[0].total).toBeGreaterThan(0);
    expect(counts.rows[0].pending).toBe(0);
  });
});

describe('rapporti', () => {
  let rpt: Awaited<ReturnType<typeof provisionTenant>>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    rpt = await provisionTenant(pool, {
      slug: 'rpt',
      name: 'Rapporti',
      admin: { email: 'admin@rpt.test', password: PASSWORD, firstName: 'Ada', lastName: 'Rpt' },
    });
    tokens.rptAdmin = await login('rpt', 'admin@rpt.test');
    for (const u of ['rep1', 'rep2']) {
      const r = await as('rptAdmin').post('/admin/users', {
        email: `${u}@rpt.test`,
        password: PASSWORD,
        firstName: u,
        lastName: 'Rpt',
        roleId: rpt.roles.salesRep,
      });
      ids[u] = r.body.id;
      tokens[`rpt_${u}`] = await login('rpt', `${u}@rpt.test`);
    }
    const opp = async (who: string, name: string, amount: number, stage: string, close: string) => {
      const acc = await as(who).post('/records/Accounts', { data: { name: `Az ${name}` } });
      const r = await as(who).post('/records/Opportunities', {
        data: { name, account_id: acc.body.id, amount, sales_stage: stage, close_date: close },
      });
      expect(r.status).toBe(201);
    };
    await opp('rpt_rep1', 'Uno', 1000, 'Proposta', '2026-01-15');
    await opp('rpt_rep1', 'Due', 2500.5, 'Chiusa vinta', '2026-01-20');
    await opp('rpt_rep2', 'Tre', 4000, 'Proposta', '2026-02-03');
    await opp('rpt_rep2', 'Quattro', 500, 'Chiusa persa', '2026-03-10');
  });

  const config = {
    columns: ['name', 'amount', 'sales_stage', 'ownerId'],
    filters: [],
    groupBy: { field: 'sales_stage' },
    totals: [{ field: 'amount', fn: 'sum' }],
    sort: { field: 'amount', dir: 'desc' },
    chart: 'bar',
  };

  it('raggruppa e totalizza rispettando la visibilità dei record', async () => {
    const all = await as('rptAdmin').post('/reports/run', { module: 'Opportunities', config });
    expect(all.status).toBe(201);
    expect(all.body.totals).toEqual({ count: 4, 'sum:amount': 8000.5 });
    expect(all.body.groups.map((g: any) => [g.label, g.count, g.totals['sum:amount']])).toEqual([
      ['Chiusa persa', 1, 500],
      ['Chiusa vinta', 1, 2500.5],
      ['Proposta', 2, 5000],
    ]);
    // ordinati per fase e poi per importo decrescente
    expect(all.body.rows.map((r: any) => r.values.name)).toEqual(['Quattro', 'Due', 'Tre', 'Uno']);
    expect(all.body.refs.users[ids.rep1]).toBe('rep1 Rpt');

    const mine = await as('rpt_rep1').post('/reports/run', { module: 'Opportunities', config });
    expect(mine.body.totals).toEqual({ count: 2, 'sum:amount': 3500.5 });
  });

  it('filtra per valore, intervallo e utente, e raggruppa per mese', async () => {
    const run = (filters: object[], extra: object = {}) =>
      as('rptAdmin').post('/reports/run', { module: 'Opportunities', config: { ...config, groupBy: null, filters, ...extra } });
    expect((await run([{ field: 'sales_stage', op: 'eq', value: 'Proposta' }])).body.totals.count).toBe(2);
    expect((await run([{ field: 'sales_stage', op: 'neq', value: 'Proposta' }])).body.totals.count).toBe(2);
    expect((await run([{ field: 'amount', op: 'gte', value: 2500.5 }])).body.totals.count).toBe(2);
    expect((await run([{ field: 'name', op: 'contains', value: 'TR' }])).body.rows[0].values.name).toBe('Tre');
    expect((await run([{ field: 'close_date', op: 'lte', value: '2026-01-31' }])).body.totals.count).toBe(2);
    expect((await run([{ field: 'ownerId', op: 'eq', value: ids.rep2 }])).body.totals['sum:amount']).toBe(4500);
    expect((await run([{ field: 'createdAt', op: 'period', value: 'today' }])).body.totals.count).toBe(4);
    expect((await run([{ field: 'description', op: 'empty' }])).body.totals.count).toBe(4);

    const byMonth = await run([], { groupBy: { field: 'close_date', dateGroup: 'month' }, groupOrder: 'key' });
    expect(byMonth.body.groups.map((g: any) => [g.label, g.count])).toEqual([
      ['Gennaio 2026', 2],
      ['Febbraio 2026', 1],
      ['Marzo 2026', 1],
    ]);
    const byOwner = await run([], { groupBy: { field: 'ownerId' }, groupOrder: 'count' });
    expect(byOwner.body.groups.map((g: any) => g.label).sort()).toEqual(['rep1 Rpt', 'rep2 Rpt']);

    const bad = await run([{ field: 'name', op: 'gt', value: 'x' }, { field: 'boh', op: 'eq', value: 1 }]);
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.errors)).toEqual(['filters.0', 'filters.1']);
  });

  it('salva, condivide ed esporta in CSV', async () => {
    const created = await as('rpt_rep1').post('/reports', {
      name: 'Opportunità per fase',
      module: 'Opportunities',
      config,
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    // privato: rep2 non lo vede finché non è condiviso
    const mineOnly = (body: any[]) => body.filter((r) => r.id === id);
    expect(mineOnly((await as('rpt_rep2').get('/reports')).body)).toEqual([]);
    expect((await as('rpt_rep2').get(`/reports/${id}`)).status).toBe(404);
    await as('rpt_rep1').patch(`/reports/${id}`, { name: 'Opportunità per fase', module: 'Opportunities', shared: true, config });
    const list = await as('rpt_rep2').get('/reports');
    expect(mineOnly(list.body).map((r: any) => [r.name, r.canEdit])).toEqual([['Opportunità per fase', false]]);

    // stesso rapporto, dati diversi: rep2 vede solo i suoi record
    const run = await as('rpt_rep2').get(`/reports/${id}/run`);
    expect(run.body.result.totals.count).toBe(2);
    expect((await as('rpt_rep2').del(`/reports/${id}`)).status).toBe(403);

    const csv = await as('rpt_rep1').get(`/reports/${id}/export`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('opportunita-per-fase.csv');
    const lines = csv.text.replace('﻿', '').trim().split('\r\n');
    expect(lines[0]).toBe('Nome opportunità;Importo;Fase di vendita;Assegnato a');
    expect(lines).toContain('Due;2500,5;Chiusa vinta;rep1 Rpt');
    const summary = await as('rpt_rep1').get(`/reports/${id}/export?part=summary`);
    expect(summary.text.trim().split('\r\n').slice(-1)[0]).toBe('Totale;2;3500,5');

    expect((await as('rpt_rep1').del(`/reports/${id}`)).status).toBe(200);
    expect((await as('rptAdmin').get(`/reports/${id}`)).status).toBe(404);
  });

  it('ignora i campi nascosti all\'utente e li rifiuta al salvataggio', async () => {
    const mod = await as('rptAdmin').get('/admin/modules');
    const amount = mod.body.find((m: any) => m.name === 'Opportunities').fields.find((f: any) => f.name === 'amount');
    await as('rptAdmin').put(`/admin/profiles/${rpt.profiles.sales}/permissions`, {
      fields: { [amount.id]: { visible: false, editable: false } },
    });
    // il rapporto salvato dall'amministratore si apre comunque, senza i campi nascosti
    const saved = await as('rptAdmin').post('/reports', { name: 'Con importi', module: 'Opportunities', shared: true, config });
    const run = await as('rpt_rep1').get(`/reports/${saved.body.id}/run`).then((r) => ({ status: r.status, body: r.body.result }));
    expect(run.status).toBe(200);
    expect(run.body.hidden).toEqual(['Importo']);
    expect(run.body.columns.map((c: any) => c.key)).toEqual(['name', 'sales_stage', 'ownerId']);
    expect(run.body.totals).toEqual({ count: 2 });
    expect(run.body.rows[0].values.amount).toBeUndefined();

    const save = await as('rpt_rep1').post('/reports', { name: 'X', module: 'Opportunities', config });
    expect(save.status).toBe(400);
    expect(save.body.errors['columns.1']).toContain('Importo');
    const preview = await as('rpt_rep1').post('/reports/run', { module: 'Opportunities', config });
    expect(preview.status).toBe(400);
  });

  it('non mostra rapporti né dati di altre aziende o di moduli non consentiti', async () => {
    const r = await as('rptAdmin').post('/reports', { name: 'Interno', module: 'Opportunities', config });
    expect((await as('admin').get(`/reports/${r.body.id}`)).status).toBe(404);
    expect((await as('admin').get('/reports')).body.find((x: any) => x.id === r.body.id)).toBeUndefined();
  });

  it('crea i rapporti di esempio con ogni nuova azienda, eseguibili', async () => {
    const list = await as('rpt_rep2').get('/reports');
    const defaults = list.body.filter((r: any) => r.shared && r.ownerName === 'Ada Rpt');
    expect(defaults.map((r: any) => r.name)).toEqual(
      expect.arrayContaining(['Opportunità per fase di vendita', 'Previsione chiusure per mese', 'Attività del mese per tipo']),
    );
    for (const r of defaults) {
      const run = await as('rpt_rep2').get(`/reports/${r.id}/run`);
      expect(run.status).toBe(200);
    }
    const forecast = defaults.find((r: any) => r.name === 'Previsione chiusure per mese');
    const res = (await as('rpt_rep2').get(`/reports/${forecast.id}/run`)).body.result;
    expect(res.totals.count).toBe(1); // "Tre" (Proposta); "Quattro" è chiusa persa
  });

  it('aggiunge una sola volta i rapporti di esempio alle aziende già esistenti', async () => {
    await pool.query(`UPDATE tenants SET default_reports_at = NULL WHERE slug = 'other'`);
    expect(await ensureStandardModules(pool)).toEqual(['other: rapporti di esempio']);
    expect(await ensureStandardModules(pool)).toEqual([]);
    const list = await as('other').get('/reports');
    expect(list.body.filter((r: any) => r.name === 'Opportunità per fase di vendita')).toHaveLength(2);
  });
});

describe('PDA e prodotti', () => {
  let pda: Awaited<ReturnType<typeof provisionTenant>>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    pda = await provisionTenant(pool, {
      slug: 'pda',
      name: 'PDA',
      admin: { email: 'admin@pda.test', password: PASSWORD, firstName: 'Ada', lastName: 'Pda' },
    });
    tokens.pdaAdmin = await login('pda', 'admin@pda.test');
    for (const u of ['rep1', 'rep2']) {
      await as('pdaAdmin').post('/admin/users', {
        email: `${u}@pda.test`, password: PASSWORD, firstName: u, lastName: 'Pda', roleId: pda.roles.salesRep,
      });
      tokens[`pda_${u}`] = await login('pda', `${u}@pda.test`);
    }
    ids.account = (await as('pda_rep1').post('/records/Accounts', { data: { name: 'Hotel Prova' } })).body.id;
  });

  it('il catalogo prodotti è in sola lettura per le vendite', async () => {
    const denied = await as('pda_rep1').post('/records/Products', { data: { name: 'X', unit_price: 1 } });
    expect(denied.status).toBe(403);
    const pv = await as('pdaAdmin').post('/records/Products', {
      data: { name: 'Fotovoltaico 7 kWp', product_code: 'FV7', unit_price: 12105 },
    });
    expect(pv.status).toBe(201);
    expect(pv.body.data).toMatchObject({ vat_rate: 22, unit: 'pz', active: true, product_type: 'Prodotto' });
    ids.pv = pv.body.id;
    ids.opt = (await as('pdaAdmin').post('/records/Products', { data: { name: 'Ottimizzatori', unit_price: 50, vat_rate: 10 } })).body.id;
    const seen = await as('pda_rep1').get('/records/Products');
    expect(seen.body.total).toBe(2);
  });

  it('numera le PDA e calcola i campi di sistema', async () => {
    // la PDA si crea solo da un'opportunità Chiusa vinta (admin escluso)
    const won = async (who: string, stage = 'Chiusa vinta') =>
      (await as(who).post('/records/Opportunities', { data: { name: 'Hotel', account_id: ids.account, close_date: '2027-03-31', sales_stage: stage } })).body.id;
    const noOpp = await as('pda_rep1').post('/records/SalesOrders', { data: { subject: 'Hotel - FV', account_id: ids.account } });
    expect(noOpp.status).toBe(400);
    const open = await won('pda_rep1', 'Proposta');
    const notWon = await as('pda_rep1').post('/records/SalesOrders', { data: { subject: 'Hotel - FV', account_id: ids.account, opportunity_id: open } });
    expect(notWon.status).toBe(400);
    const a = await as('pda_rep1').post('/records/SalesOrders', { data: { subject: 'Hotel - FV', account_id: ids.account, opportunity_id: await won('pda_rep1') } });
    expect(a.status).toBe(201);
    const year = new Date().getFullYear();
    expect(a.body.data.order_number).toBe(`${year}-00001`);
    expect(a.body.label).toBe(`${year}-00001 Hotel - FV`);
    expect(a.body.data).toMatchObject({ status: 'Bozza', subtotal: 0, vat_total: 0, grand_total: 0 });
    expect(a.body.data.order_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    ids.order = a.body.id;
    const b = await as('pda_rep2').post('/records/SalesOrders', { data: { subject: 'Altra', account_id: ids.account, opportunity_id: await won('pda_rep2') } });
    expect(b.body.data.order_number).toBe(`${year}-00002`);
    ids.order2 = b.body.id;

    const forced = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, { data: { order_number: 'X', grand_total: 1 } });
    expect(forced.status).toBe(400);
    expect(Object.keys(forced.body.errors).sort()).toEqual(['grand_total', 'order_number']);
  });

  it('salva le righe con prezzi di listino, sconti e IVA e aggiorna i totali', async () => {
    const put = await as('pda_rep1').put(`/records/SalesOrders/${ids.order}/lines`, {
      lines: [
        { productId: ids.pv, quantity: 1, discount: 5 },
        { productId: ids.opt, quantity: 6, unitPrice: 50, discount: 5, vatRate: 22, description: 'Ottimizzatori SolarEdge' },
        { description: 'Zavorre', quantity: 7, unitPrice: 120, discount: 5, vatRate: 0 },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.lines.map((l: any) => [l.description, l.unitPrice, l.vatRate, l.net, l.vat])).toEqual([
      ['Fotovoltaico 7 kWp', 12105, 22, 11499.75, 2529.95],
      ['Ottimizzatori SolarEdge', 50, 22, 285, 62.7],
      ['Zavorre', 120, 0, 798, 0],
    ]);
    expect(put.body.lines[0].productLabel).toBe('Fotovoltaico 7 kWp');
    const rec = await as('pda_rep1').get(`/records/SalesOrders/${ids.order}`);
    expect(rec.body.data).toMatchObject({ subtotal: 12582.75, vat_total: 2592.65, grand_total: 15175.4 });

    // arrotondamento a mano: il totale si ricalcola
    const adj = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, { data: { adjustment: -175.4 } });
    expect(adj.body.data.grand_total).toBe(15000);
    const hist = await as('pda_rep1').get(`/records/SalesOrders/${ids.order}/history`);
    expect(hist.body[0].changes.grand_total).toEqual([15175.4, 15000]);

    // sostituendo le righe i totali seguono, l'arrotondamento resta
    const one = await as('pda_rep1').put(`/records/SalesOrders/${ids.order}/lines`, {
      lines: [{ description: 'Sopralluogo', quantity: 1, unitPrice: 200, vatRate: 22 }],
    });
    expect(one.body.totals).toEqual({ net: 200, vat: 44, total: 244 });
    const after = await as('pda_rep1').get(`/records/SalesOrders/${ids.order}`);
    expect(after.body.data).toMatchObject({ subtotal: 200, vat_total: 44, grand_total: 68.6 });
    expect((await as('pda_rep1').get(`/records/SalesOrders/${ids.order}/lines`)).body).toHaveLength(1);
  });

  it('valida le righe', async () => {
    const other = await as('other').post('/records/Products', { data: { name: 'Altrui', unit_price: 1 } });
    const bad = await as('pda_rep1').put(`/records/SalesOrders/${ids.order}/lines`, {
      lines: [
        { quantity: 1, unitPrice: 10 },
        { description: 'Senza prezzo', quantity: 1 },
        { productId: other.body.id, quantity: 1 },
        { description: 'x', quantity: 0, unitPrice: 1 },
      ],
    });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.errors).sort()).toEqual(
      expect.arrayContaining(['lines.3.quantity']),
    );
    const bad2 = await as('pda_rep1').put(`/records/SalesOrders/${ids.order}/lines`, {
      lines: [{ quantity: 1, unitPrice: 10 }, { description: 'Senza prezzo', quantity: 1 }, { productId: other.body.id, quantity: 1 }],
    });
    expect(bad2.body.errors).toEqual({
      'lines.0.description': 'descrizione obbligatoria',
      'lines.1.unitPrice': 'prezzo obbligatorio',
      'lines.2.productId': 'prodotto inesistente',
    });
    // le righe precedenti non sono state toccate
    expect((await as('pda_rep1').get(`/records/SalesOrders/${ids.order}/lines`)).body).toHaveLength(1);
    expect((await as('pda_rep1').put(`/records/Accounts/${ids.account}/lines`, { lines: [] })).status).toBe(404);
  });

  it('rispetta la visibilità delle PDA anche sulle righe', async () => {
    expect((await as('pda_rep2').get(`/records/SalesOrders/${ids.order}/lines`)).status).toBe(403);
    expect((await as('pda_rep2').put(`/records/SalesOrders/${ids.order}/lines`, { lines: [] })).status).toBe(403);
    expect((await as('pdaAdmin').get(`/records/SalesOrders/${ids.order}/lines`)).status).toBe(200);
    expect((await as('admin').get(`/records/SalesOrders/${ids.order}/lines`)).status).toBe(404);
    // le PDA non si eliminano con il profilo vendite
    expect((await as('pda_rep1').del(`/records/SalesOrders/${ids.order}`)).status).toBe(403);
  });

  it('valida percentuali e annullamento della PDA', async () => {
    const pct = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, {
      data: { down_payment_pct: 30, start_works_pct: 40, balance_pct: 40 },
    });
    expect(pct.status).toBe(400);
    expect(pct.body.errors.balance_pct).toBeDefined();
    const ok = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, {
      data: { down_payment_pct: 30, start_works_pct: 40, balance_pct: 30, financing_approval: 'In attesa', pod: 'IT001E12345678' },
    });
    expect(ok.status).toBe(200);
    const cancel = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, { data: { status: 'Annullata' } });
    // la data di annullamento viene proposta dal sistema, ma non si può togliere
    expect(cancel.body.data.cancel_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const cleared = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, { data: { cancel_date: null } });
    expect(cleared.body.errors.cancel_date).toBeDefined();
    const st = await as('pda_rep1').patch(`/records/SalesOrders/${ids.order}`, { data: { status: 'In approvazione finanziaria' } });
    expect(st.body.data.status).toBe('In approvazione finanziaria');
  });

  it('i totali delle PDA si usano nei rapporti', async () => {
    const r = await as('pdaAdmin').post('/reports/run', {
      module: 'SalesOrders',
      config: { columns: ['order_number', 'grand_total'], groupBy: { field: 'status' }, totals: [{ field: 'grand_total', fn: 'sum' }] },
    });
    expect(r.body.totals).toEqual({ count: 2, 'sum:grand_total': 68.6 });
  });
});

describe('call center', () => {
  let contactId: string;
  let agentId: string;
  const outcomeId = async (name: string) => {
    const r = await as('admin').get('/records/CallOutcomes?pageSize=50');
    return r.body.items.find((o: any) => o.data.name === name).id as string;
  };
  const drain = async () => {
    const worker = app.get(OutboxWorker);
    while ((await worker.tick()) > 0);
  };

  it('crea esiti e parametri come TNC', async () => {
    const r = await as('admin').get('/records/CallOutcomes?pageSize=50');
    const names = r.body.items.map((o: any) => o.data.name);
    expect(names).toHaveLength(19);
    expect(names).toEqual(expect.arrayContaining(['Appuntamento già preso', 'Blacklist', 'Fissato appuntamento', 'Non risponde', 'Rifissare appuntamento', 'Segnalazione (nuovo lead)']));
    const codes = Object.fromEntries(r.body.items.map((o: any) => [o.data.name, o.data.code]));
    expect(codes).toMatchObject({ 'Fissato appuntamento': 'FA', 'Non risponde': 'NR', Blacklist: 'BL', 'Rifissare appuntamento': 'RIF' });
    const s = await as('admin').get('/records/CallSettings');
    expect(s.body.items[0].data.no_answer_hours).toBe(1);
    const c = await as('cc').post('/records/Contacts', { data: { last_name: 'Bianchi', phone: '+39 051 123456' } });
    expect(c.status).toBe(201);
    contactId = c.body.id;
    agentId = (await as('cc').get('/auth/me')).body.id;
  });

  it('la zona call center è del Centralino: le vendite non la vedono né la usano', async () => {
    const mods = (await as('rep1').get('/modules')).body.map((m: any) => m.name);
    for (const n of ['Calls', 'CallOutcomes', 'CallSettings', 'Zones', 'CallOperators', 'CallScripts', 'MessageTemplates'])
      expect(mods).not.toContain(n);
    expect((await as('rep1').get('/records/Calls')).status).toBe(403);
    const ccMods = (await as('cc').get('/modules')).body.map((m: any) => m.name);
    expect(ccMods).toEqual(expect.arrayContaining(['Calls', 'Agents', 'Zones', 'Leads', 'Contacts']));
    // il centralino vede tutto il CRM (anche opportunità e PDA)
    expect(ccMods).toEqual(expect.arrayContaining(['Opportunities', 'SalesOrders', 'Products']));
  });

  it('applica i controlli per esito', async () => {
    const app_ = await outcomeId('Fissato appuntamento');
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: app_ } })).status).toBe(400);
    const ok = await as('cc').post('/records/Calls', {
      data: { contact_id: contactId, outcome_id: app_, agent_id: agentId, appointment_at: '2030-01-15T10:00:00Z' },
    });
    expect(ok.status).toBe(201);
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Ha risposto, da richiamare') } })).status).toBe(400);
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Non idoneo') } })).status).toBe(400);
    const idoneo = await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Non idoneo'), reason: 'Fuori zona' } });
    expect(idoneo.status).toBe(201);
    await drain();
    // l'attività Appuntamento esiste sempre (il commerciale vi registra l'esito)
    const acts = await as('cc').get('/records/Activities?pageSize=100');
    const asActivity = acts.body.items.some((a: any) => a.data.activity_type === 'Appuntamento' && a.data.contact_id === contactId);
    const slots = (await as('admin').get('/records/AgentSlots?pageSize=200')).body.items;
    const asSlot = slots.some((s: any) => s.data.call_id === ok.body.id);
    expect(asActivity).toBe(true); // l'attività c'è sempre; con lo slot il calendario unico mostra una voce sola
  });

  it('"Non risponde" pianifica il richiamo dopo il tempo dei parametri', async () => {
    const before = Date.now();
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Non risponde') } })).status).toBe(201);
    await drain();
    const acts = await as('cc').get('/records/Activities?pageSize=100');
    const a = acts.body.items.find((x: any) => String(x.data.subject).startsWith('Non risponde'));
    const delta = new Date(a.data.start).getTime() - before;
    expect(delta).toBeGreaterThan(3500 * 1000);
    expect(delta).toBeLessThan(3700 * 1000);
  });

  it('Blacklist marca il contatto e blocca le chiamate successive', async () => {
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Blacklist') } })).status).toBe(201);
    await drain();
    expect((await as('cc').get(`/records/Contacts/${contactId}`)).body.data.do_not_call).toBe(true);
    expect((await as('cc').post('/records/Calls', { data: { contact_id: contactId, outcome_id: await outcomeId('Non interessato') } })).status).toBe(400);
  });

  it('le vendite non possono modificare gli esiti', async () => {
    expect((await as('cc').post('/records/CallOutcomes', { data: { name: 'X', effect: 'Negativo' } })).status).toBe(403);
  });
});

describe('lead e conversione', () => {
  const ids: Record<string, string> = {};

  it('numera i lead e propone lo stato iniziale', async () => {
    const a = await as('rep1').post('/records/Leads', {
      data: {
        first_name: 'Mario',
        last_name: 'Verdi',
        company: 'Hotel Sole',
        customer_type: 'B2B',
        email: 'info@hotelsole.test',
        phone: '0541000000',
        lead_source: 'Referenza',
        product_interest: ['Fotovoltaico', 'Accumulo'],
        budget: 25000,
        vat_number: '01234567890',
        lead_city: 'Rimini',
        appointment_notes: 'Tetto piano 400 mq',
      },
    });
    expect(a.status).toBe(201);
    expect(a.body.data.lead_number).toMatch(/^LEA-\d{4}-00001$/);
    expect(a.body.data.lead_status).toBe('Nuovo');
    ids.lead = a.body.id;
    const b = await as('rep1').post('/records/Leads', { data: { last_name: 'Neri' } });
    expect(b.body.data.lead_number).toMatch(/^LEA-\d{4}-00002$/);
    ids.privateLead = b.body.id;
    const forced = await as('rep1').patch(`/records/Leads/${ids.lead}`, { data: { lead_number: 'X', converted_at: '2026-01-01T00:00:00Z' } });
    expect(forced.status).toBe(400);
    const act = await as('rep1').post('/records/Activities', {
      data: { subject: 'Richiamare', activity_type: 'Chiamata', start: '2027-01-10T09:00:00Z', lead_id: ids.lead },
    });
    expect(act.status).toBe(201);
    ids.activity = act.body.id;
  });

  it('converte il lead in azienda, contatto e opportunità', async () => {
    expect((await as('rep2').post(`/leads/${ids.lead}/convert`, {})).status).toBe(403);
    const r = await as('rep1').post(`/leads/${ids.lead}/convert`, { opportunity: { closeDate: '2027-03-31' } });
    expect(r.status).toBe(201);
    const { accountId, contactId, opportunityId } = r.body;

    const acc = await as('rep1').get(`/records/Accounts/${accountId}`);
    expect(acc.body.data).toMatchObject({
      name: 'Hotel Sole', vat_number: '01234567890', billing_city: 'Rimini', account_type: 'Prospect', email: 'info@hotelsole.test',
    });
    const con = await as('rep1').get(`/records/Contacts/${contactId}`);
    expect(con.body.label).toBe('Mario Verdi');
    expect(acc.body.data.customer_type).toBe('B2B');
    expect(con.body.data.account_id).toBe(accountId);
    const opp = await as('rep1').get(`/records/Opportunities/${opportunityId}`);
    expect(opp.body.data).toMatchObject({
      name: 'Hotel Sole - Fotovoltaico + Accumulo', account_id: accountId, contact_id: contactId, amount: 25000,
      close_date: '2027-03-31', sales_stage: 'Qualificazione', lead_source: 'Passaparola', description: 'Tetto piano 400 mq',
    });

    const lead = await as('rep1').get(`/records/Leads/${ids.lead}`);
    expect(lead.body.data).toMatchObject({
      lead_status: 'Convertito', converted_account_id: accountId, converted_contact_id: contactId, converted_opportunity_id: opportunityId,
    });
    expect(lead.body.data.converted_at).toBeTruthy();
    const act = await as('rep1').get(`/records/Activities/${ids.activity}`);
    expect(act.body.data).toMatchObject({ lead_id: ids.lead, account_id: accountId, contact_id: contactId, opportunity_id: opportunityId });

    // l'azienda mostra il lead di provenienza tra i collegati
    const rel = await as('rep1').get(`/records/Accounts/${accountId}/related`);
    expect(rel.body.find((x: any) => x.module === 'Leads').total).toBe(1);

    const again = await as('rep1').post(`/leads/${ids.lead}/convert`, {});
    expect(again.status).toBe(400);
    ids.account = accountId;
  });

  it('cliente privato senza opportunità o collegato a un\'azienda esistente', async () => {
    const r = await as('rep1').post(`/leads/${ids.privateLead}/convert`, { createOpportunity: false });
    expect(r.status).toBe(201);
    expect(r.body.opportunityId).toBeNull();
    expect((await as('rep1').get(`/records/Accounts/${r.body.accountId}`)).body.label).toBe('Neri');

    const lead = (await as('rep1').post('/records/Leads', { data: { last_name: 'Gialli', company: 'Hotel Sole' } })).body.id;
    const linked = await as('rep1').post(`/leads/${lead}/convert`, { accountId: ids.account, createOpportunity: false });
    expect(linked.status).toBe(201);
    expect(linked.body.accountId).toBe(ids.account);
    const contacts = await as('rep1').get(`/records/Accounts/${ids.account}/related`);
    expect(contacts.body.find((x: any) => x.module === 'Contacts').total).toBe(2);

    // azienda di un altro tenant o inesistente
    const bad = await as('rep1').post(`/leads/${lead}/convert`, { accountId: '00000000-0000-0000-0000-000000000000' });
    expect([400, 404]).toContain(bad.status);
  });
});

describe('viste salvate delle liste', () => {
  let v: Awaited<ReturnType<typeof provisionTenant>>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    v = await provisionTenant(pool, {
      slug: 'viste',
      name: 'Viste',
      admin: { email: 'admin@viste.test', password: PASSWORD, firstName: 'Ada', lastName: 'Viste' },
    });
    tokens.vAdmin = await login('viste', 'admin@viste.test');
    for (const u of ['rep1', 'rep2']) {
      await as('vAdmin').post('/admin/users', {
        email: `${u}@viste.test`, password: PASSWORD, firstName: u, lastName: 'Viste', roleId: v.roles.salesRep,
      });
      tokens[`v_${u}`] = await login('viste', `${u}@viste.test`);
    }
    const mk = (who: string, data: object) => as(who).post('/records/Leads', { data });
    await mk('v_rep1', { last_name: 'Alfa', lead_status: 'Nuovo', budget: 5000 });
    await mk('v_rep1', { last_name: 'Beta', lead_status: 'Da contattare', budget: 20000 });
    await mk('v_rep1', { last_name: 'Gamma', lead_status: 'Da contattare', budget: 1000 });
    await mk('vAdmin', { last_name: 'Delta', lead_status: 'Da contattare', budget: 9000 });
  });

  it('esegue una definizione con filtri, ordinamento, ricerca e assegnatario', async () => {
    const config = {
      columns: ['last_name', 'lead_status', 'budget', 'ownerId'],
      filters: [{ field: 'lead_status', op: 'eq', value: 'Da contattare' }],
      sort: { field: 'budget', dir: 'desc' },
    };
    const all = await as('vAdmin').post('/list-views/query', { module: 'Leads', config });
    expect(all.status).toBe(201);
    expect(all.body.items.map((x: any) => x.data.last_name)).toEqual(['Beta', 'Delta', 'Gamma']);
    expect(all.body.columns.map((c: any) => c.key)).toEqual(config.columns);

    const mine = await as('vAdmin').post('/list-views/query', { module: 'Leads', config, owner: 'mine' });
    expect(mine.body.items.map((x: any) => x.data.last_name)).toEqual(['Delta']);
    const others = await as('vAdmin').post('/list-views/query', { module: 'Leads', config, owner: 'others', sort: { field: 'last_name', dir: 'asc' } });
    expect(others.body.items.map((x: any) => x.data.last_name)).toEqual(['Beta', 'Gamma']);
    const search = await as('vAdmin').post('/list-views/query', { module: 'Leads', config, q: 'gam' });
    expect(search.body.total).toBe(1);

    // il commerciale vede solo i propri record anche attraverso la vista
    const rep2 = await as('v_rep2').post('/list-views/query', { module: 'Leads', config });
    expect(rep2.body.total).toBe(0);
  });

  it('salva viste personali e pubbliche e ne controlla i permessi', async () => {
    const body = {
      name: 'Da contattare',
      module: 'Leads',
      shared: true,
      config: { columns: ['last_name', 'budget'], filters: [{ field: 'lead_status', op: 'eq', value: 'Da contattare' }] },
    };
    const pub = await as('v_rep1').post('/list-views', body);
    expect(pub.status).toBe(201);
    ids.pub = pub.body.id;
    const priv = await as('v_rep1').post('/list-views', { ...body, name: 'Le mie', shared: false });
    ids.priv = priv.body.id;

    const seenBy2 = await as('v_rep2').get('/list-views?module=Leads');
    expect(seenBy2.body.map((x: any) => x.name)).toEqual(['Da contattare']);
    expect(seenBy2.body[0].canEdit).toBe(false);
    expect((await as('v_rep2').get(`/list-views/${ids.priv}`)).status).toBe(404);
    expect((await as('v_rep2').patch(`/list-views/${ids.pub}`, body)).status).toBe(403);
    expect((await as('v_rep2').del(`/list-views/${ids.pub}`)).status).toBe(403);

    const run = await as('vAdmin').post('/list-views/query', { module: 'Leads', viewId: ids.pub });
    expect(run.body.total).toBe(3);
    expect((await as('vAdmin').post('/list-views/query', { module: 'Accounts', viewId: ids.pub })).status).toBe(400);

    const bad = await as('v_rep1').post('/list-views', { ...body, config: { columns: ['nope'], filters: [] } });
    expect(bad.status).toBe(400);
    expect((await as('other').get(`/list-views/${ids.pub}`)).status).toBe(404);

    expect((await as('vAdmin').patch(`/list-views/${ids.pub}`, { ...body, name: 'Rinominata' })).body.name).toBe('Rinominata');
    expect((await as('v_rep1').del(`/list-views/${ids.priv}`)).status).toBe(200);
  });
});

describe('cliente unico B2B/B2C', () => {
  it('gestisce clienti privati (B2C) e la gerarchia dei clienti', async () => {
    const parent = await as('rep1').post('/records/Accounts', { data: { name: 'Gruppo Alberghi S.p.A.' } });
    expect(parent.body.data.customer_type).toBe('B2B');
    const child = await as('rep1').post('/records/Accounts', {
      data: { name: 'Hotel Mare', parent_account_id: parent.body.id, sdi_code: 'ABC1234', legal_rep_last_name: 'Neri' },
    });
    expect(child.status).toBe(201);
    const privato = await as('rep1').post('/records/Accounts', {
      data: { name: 'Rossi Mario', customer_type: 'B2C', first_name: 'Mario', last_name: 'Rossi', sepa_status: 'Attivo', sepa_iban: 'IT60X0542811101000000123456' },
    });
    expect(privato.status).toBe(201);
    expect((await as('rep1').post('/records/Accounts', { data: { name: 'X', sdi_code: 'TROPPOLUNGO' } })).status).toBe(400);
    const rel = await as('rep1').get(`/records/Accounts/${parent.body.id}/related`);
    expect(rel.body.find((r: any) => r.field === 'parent_account_id').total).toBe(1);
  });
});

describe('commenti sui record', () => {
  it('chi vede il record legge e scrive commenti; elimina solo i propri', async () => {
    const acc = (await as('rep1').post('/records/Accounts', { data: { name: 'Cliente con commenti' } })).body.id;
    const url = `/records/Accounts/${acc}/comments`;
    const c1 = await as('rep1').post(url, { body: 'Richiamare lunedì' });
    expect(c1.status).toBe(201);
    const c2 = await as('manager').post(url, { body: 'Ok, ci penso io' });
    expect(c2.status).toBe(201);
    expect((await as('rep1').post(url, { body: '   ' })).status).toBe(400);
    expect((await as('rep2').get(url)).status).toBe(403);
    expect((await as('rep2').post(url, { body: 'x' })).status).toBe(403);

    const list = await as('rep1').get(url);
    expect(list.body.map((c: any) => [c.body, c.canDelete])).toEqual([
      ['Richiamare lunedì', true],
      ['Ok, ci penso io', false],
    ]);
    expect((await as('rep1').del(`${url}/${c2.body.id}`)).status).toBe(403);
    expect((await as('rep1').del(`${url}/${c1.body.id}`)).status).toBe(200);
    expect((await as('admin').del(`${url}/${c2.body.id}`)).status).toBe(200);
    expect((await as('rep1').get(url)).body).toHaveLength(0);
  });
});

describe('automatismi al salvataggio', () => {
  it('imposta la probabilità e la data di annullamento', async () => {
    const acc = (await as('admin').post('/records/Accounts', { data: { name: 'Cliente automatismi' } })).body.id;
    const opp = await as('admin').post('/records/Opportunities', {
      data: { name: 'Auto', account_id: acc, close_date: '2027-01-31', sales_stage: 'Proposta', probability: 40 },
    });
    const won = await as('admin').patch(`/records/Opportunities/${opp.body.id}`, {
      data: { sales_stage: 'Chiusa vinta' },
    });
    expect(won.body.data.probability).toBe(100);
    const lost = await as('admin').patch(`/records/Opportunities/${opp.body.id}`, {
      data: { sales_stage: 'Chiusa persa' },
    });
    expect(lost.body.data.probability).toBe(0);

    const pda = (await as('admin').post('/records/SalesOrders', { data: { subject: 'Da annullare', account_id: acc } }))
      .body.id;
    const cancelled = await as('admin').patch(`/records/SalesOrders/${pda}`, { data: { status: 'Annullata' } });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.cancel_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('sostituisce la PDA precedente e aggiorna le statistiche del cliente', async () => {
    const acc = (await as('admin').post('/records/Accounts', { data: { name: 'Cliente statistiche' } })).body.id;
    const stats = async () => (await as('admin').get(`/records/Accounts/${acc}`)).body.data;

    const first = (
      await as('admin').post('/records/SalesOrders', { data: { subject: 'Prima', account_id: acc, status: 'Firmata' } })
    ).body.id;
    await as('admin').put(`/records/SalesOrders/${first}/lines`, {
      lines: [{ description: 'Impianto', quantity: 1, unitPrice: 1000, vatRate: 0 }],
    });
    await as('admin').post('/records/Opportunities', {
      data: { name: 'Aperta', account_id: acc, close_date: '2027-01-31', sales_stage: 'Proposta' },
    });
    expect(await stats()).toMatchObject({ pda_active_count: 1, pda_active_total: 1000, open_opportunities_count: 1 });
    expect((await stats()).last_pda_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const second = await as('admin').post('/records/SalesOrders', {
      data: { subject: 'Seconda', account_id: acc, status: 'Firmata', replaces_pda_id: first },
    });
    expect(second.status).toBe(201);
    expect((await as('admin').get(`/records/SalesOrders/${first}`)).body.data.status).toBe('Sostituita');
    expect(await stats()).toMatchObject({ pda_active_count: 1, pda_active_total: 0 });

    // i campi statistici non sono modificabili a mano
    expect((await as('admin').patch(`/records/Accounts/${acc}`, { data: { pda_active_count: 9 } })).status).toBe(400);
    await as('admin').del(`/records/SalesOrders/${second.body.id}`);
    expect((await stats()).pda_active_count).toBe(0);
  });
});

describe('workflow', () => {
  const flush = async () => {
    const worker = app.get(OutboxWorker);
    while ((await worker.tick()) > 0);
  };
  const mailer = () => app.get(MailerService);
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await flush();
    ids.account = (await as('admin').post('/records/Accounts', { data: { name: 'Solare Srl' } })).body.id;
    ids.contact = (
      await as('admin').post('/records/Contacts', {
        data: { first_name: 'Lia', last_name: 'Verdi', email: 'lia@cliente.test', account_id: ids.account },
      })
    ).body.id;
  });

  it('i workflow di esempio sono creati con l\'azienda e li gestisce solo l\'amministratore', async () => {
    const list = await as('admin').get('/workflows');
    expect(list.status).toBe(200);
    expect(list.body.map((w: any) => w.name)).toEqual(
      expect.arrayContaining(['Welcome Letter alla firma della PDA', 'PDA in documentazione incompleta da 7 giorni']),
    );
    expect((await as('rep1').get('/workflows')).status).toBe(403);
    const bad = await as('admin').post('/workflows', {
      name: 'Errato',
      module: 'Opportunities',
      trigger: { type: 'field_change', field: 'nope' },
      conditions: [{ field: 'boh', op: 'eq', value: 'x' }],
      actions: [
        { type: 'update_field', field: 'probability', value: '$nessuno$' },
        { type: 'send_email', to: 'field:name', subject: 'x' },
      ],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toBeDefined(); // send_email non esiste più: il CRM non invia email dai workflow
  });

  it('alla firma della PDA crea la chiamata di benvenuto e non invia nessuna email', async () => {
    const pda = await as('admin').post('/records/SalesOrders', {
      data: { subject: 'FV 6 kWp', account_id: ids.account, contact_id: ids.contact },
    });
    ids.pda = pda.body.id;
    await flush();
    await as('admin').patch(`/records/SalesOrders/${ids.pda}`, { data: { status: 'Firmata' } });
    await flush();
    expect(mailer().sentForTest).toHaveLength(0);
    // niente più email sulle schede
    expect((await as('admin').get(`/records/SalesOrders/${ids.pda}/emails`)).status).toBe(404);

    const acts = await as('admin').get(`/records/Activities?filter[sales_order_id]=${ids.pda}`);
    expect(acts.body.items.map((a: any) => a.label)).toEqual(['Chiamata di benvenuto - Solare Srl']);
    expect(acts.body.items[0].data).toMatchObject({ activity_type: 'Chiamata', account_id: ids.account, contact_id: ids.contact });
  });

  it('se lo stato cambia più volte prima dell\'elaborazione conta solo l\'ultimo cambio', async () => {
    const pda = (await as('admin').post('/records/SalesOrders', { data: { subject: 'Doppio', account_id: ids.account, contact_id: ids.contact } })).body.id;
    await as('admin').patch(`/records/SalesOrders/${pda}`, { data: { status: 'In verifica' } });
    await as('admin').patch(`/records/SalesOrders/${pda}`, { data: { status: 'Firmata' } });
    await flush();
    const acts = await as('admin').get(`/records/Activities?filter[sales_order_id]=${pda}`);
    expect(acts.body.items).toHaveLength(1);
  });

  it('aggiorna i campi, una sola volta con "la prima volta che le condizioni sono vere", e registra gli errori', async () => {
    const w1 = await as('admin').post('/workflows', {
      name: 'Descrizione automatica',
      module: 'Opportunities',
      trigger: { type: 'create' },
      actions: [{ type: 'update_field', field: 'description', value: 'Opportunità di $account_id$ creata il $today$' }],
    });
    expect(w1.status).toBe(201);
    const w2 = await as('admin').post('/workflows', {
      name: 'Grande affare',
      module: 'Opportunities',
      trigger: { type: 'first_match' },
      conditions: [{ field: 'amount', op: 'gte', value: 10000 }],
      actions: [{ type: 'update_field', field: 'probability', value: 60 }],
    });
    const w3 = await as('admin').post('/workflows', {
      name: 'Sbagliato',
      module: 'Opportunities',
      trigger: { type: 'save' },
      actions: [{ type: 'update_field', field: 'amount', value: 'tanti' }],
    });
    const opp = await as('rep1').post('/records/Opportunities', {
      data: { name: 'Impianto', account_id: ids.account, amount: 5000, close_date: '2027-03-31', sales_stage: 'Proposta' },
    });
    ids.opp = opp.body.id;
    await flush();
    let rec = (await as('rep1').get(`/records/Opportunities/${ids.opp}`)).body.data;
    expect(rec.description).toMatch(/^Opportunità di Solare Srl creata il \d{2}\/\d{2}\/\d{4}$/);
    expect(rec.probability ?? null).toBeNull();

    await as('rep1').patch(`/records/Opportunities/${ids.opp}`, { data: { amount: 12000 } });
    await flush();
    expect((await as('rep1').get(`/records/Opportunities/${ids.opp}`)).body.data.probability).toBe(60);
    await as('rep1').patch(`/records/Opportunities/${ids.opp}`, { data: { probability: 30 } });
    await as('rep1').patch(`/records/Opportunities/${ids.opp}`, { data: { amount: 13000 } });
    await flush();
    rec = (await as('rep1').get(`/records/Opportunities/${ids.opp}`)).body.data;
    expect(rec).toMatchObject({ probability: 30, amount: 13000 });

    const runs = (await as('admin').get(`/workflows/${w2.body.id}/runs`)).body;
    expect(runs).toHaveLength(1);
    const errs = (await as('admin').get(`/workflows/${w3.body.id}/runs`)).body;
    expect(errs[0]).toMatchObject({ status: 'error', recordLabel: 'Impianto' });
    expect(errs[0].message).toContain('amount');
    for (const w of [w1, w2, w3]) expect((await as('admin').del(`/workflows/${w.body.id}`)).status).toBe(200);
  });

  it('i workflow a tempo girano una sola volta per scadenza', async () => {
    const engine = app.get(WorkflowEngine);
    await as('admin').patch(`/records/SalesOrders/${ids.pda}`, { data: { status: 'Documentazione incompleta' } });
    await flush();
    const wf = (await as('admin').get('/workflows?module=SalesOrders')).body.find((w: any) => w.name.startsWith('PDA in doc'));
    const runs = async () => (await as('admin').get(`/workflows/${wf.id}/runs`)).body.length;
    await engine.runScheduled(); // altre scadenze già maturate negli altri test
    expect(await runs()).toBe(0); // non sono ancora passati 7 giorni
    const later = new Date(Date.now() + 8 * 86400_000);
    await engine.runScheduled(later);
    expect(await runs()).toBe(1);
    await engine.runScheduled(later);
    expect(await runs()).toBe(1);
    const acts = await as('admin').get(`/records/Activities?filter[sales_order_id]=${ids.pda}`);
    expect(acts.body.items.map((a: any) => a.label)).toContain(
      `Sollecitare documenti mancanti - ${(await as('admin').get(`/records/SalesOrders/${ids.pda}`)).body.data.order_number}`,
    );
    expect(mailer().sentForTest).toHaveLength(0);
    // uscita dalla documentazione incompleta, la PDA non riceve altri promemoria
    await as('admin').patch(`/records/SalesOrders/${ids.pda}`, { data: { status: 'In verifica' } });
    await engine.runScheduled(later);
    expect(await runs()).toBe(1);
  });

  it('con il flag "Crea PDA" la chiusura vinta crea la PDA con lo stesso assegnatario, una sola volta', async () => {
    const opp = (
      await as('rep1').post('/records/Opportunities', {
        data: { name: 'Con flag', account_id: ids.account, contact_id: ids.contact, close_date: '2027-03-31', sales_stage: 'Proposta', create_pda: true, description: 'Note trattativa' },
      })
    ).body;
    const pdas = async () => (await as('admin').get(`/records/SalesOrders?filter[opportunity_id]=${opp.id}`)).body.items;
    expect(await pdas()).toHaveLength(0);
    expect((await as('rep1').patch(`/records/Opportunities/${opp.id}`, { data: { sales_stage: 'Chiusa vinta' } })).status).toBe(200);
    const created = await pdas();
    expect(created).toHaveLength(1);
    expect(created[0].ownerId).toBe(opp.ownerId);
    expect(created[0].data).toMatchObject({ account_id: ids.account, contact_id: ids.contact, agent_notes: 'Note trattativa', status: 'Bozza' });
    await as('rep1').patch(`/records/Opportunities/${opp.id}`, { data: { description: 'Altro' } });
    expect(await pdas()).toHaveLength(1);
    // senza flag nessuna PDA automatica
    const plain = (
      await as('rep1').post('/records/Opportunities', { data: { name: 'Senza flag', account_id: ids.account, close_date: '2027-03-31', sales_stage: 'Chiusa vinta' } })
    ).body.id;
    expect((await as('admin').get(`/records/SalesOrders?filter[opportunity_id]=${plain}`)).body.items).toHaveLength(0);
  });

  it('i workflow manuali sono pulsanti sulla scheda per chi può modificare il record', async () => {
    const opp = (
      await as('rep1').post('/records/Opportunities', {
        data: { name: 'Accumulo', account_id: ids.account, contact_id: ids.contact, close_date: '2027-03-31', sales_stage: 'Proposta' },
      })
    ).body.id;
    const wf = await as('admin').post('/workflows', {
      name: 'Segna proposta',
      module: 'Opportunities',
      trigger: { type: 'manual', buttonLabel: 'Segna proposta' },
      actions: [{ type: 'update_field', field: 'description', value: 'Proposta inviata il $today$' }],
    });
    expect(wf.status).toBe(201);
    const buttons = (await as('rep1').get(`/records/Opportunities/${opp}/workflows`)).body;
    expect(buttons.map((b: any) => b.buttonLabel)).toEqual(['Segna proposta']);
    expect((await as('rep2').post(`/records/Opportunities/${opp}/workflows/${buttons[0].id}/run`, {})).status).toBe(403);
    const run = await as('rep1').post(`/records/Opportunities/${opp}/workflows/${buttons[0].id}/run`, {});
    expect(run.status).toBe(201);
    expect((await as('rep1').get(`/records/Opportunities/${opp}`)).body.data.description).toContain('Proposta inviata il');
    expect((await as('admin').del(`/workflows/${wf.body.id}`)).status).toBe(200);
  });
});

describe('liste aziende da contattare', () => {
  it('importa le righe come lead "Da contattare", salta duplicati e righe non valide', async () => {
    const rows = [
      { company: 'Rossi Metalli Srl', phone: '051 1234567', lead_city: 'Bologna', lead_province: 'BO', lead_region: 'emilia-romagna', vat_number: '01234567890' },
      { company: 'Bianchi Snc', mobile: '+39 333 1112223' },
      { company: 'Rossi Metalli bis', phone: '0511234567' }, // stesso numero
      { company: 'Senza telefono Spa' },
      { phone: '0612345678' }, // manca la ragione sociale
    ];
    const r = await as('cc').post('/callcenter/lists/import', { listName: 'Lista test', rows });
    expect(r.status).toBe(201);
    expect(r.body.created).toBe(2);
    expect(r.body.duplicates).toEqual([3]);
    expect(r.body.invalid.map((x: any) => x.row)).toEqual([4, 5]);
    const leads = (await as('cc').get('/records/Leads?filter[campaign]=Lista test')).body.items;
    expect(leads).toHaveLength(2);
    expect(leads[0].data).toMatchObject({ customer_type: 'B2B', lead_status: 'Da contattare', lead_source: 'Call center', cold_lead: true });
    expect(leads.find((l: any) => l.data.company === 'Rossi Metalli Srl').data.lead_region).toBe('Emilia-Romagna');
    // una seconda importazione della stessa lista non duplica nulla
    const again = await as('cc').post('/callcenter/lists/import', { listName: 'Lista test', rows: rows.slice(0, 2) });
    expect(again.body.created).toBe(0);
    expect(again.body.duplicates).toEqual([1, 2]);
    // la ricerca per zona è riservata: il centralino non può, l'admin sì (qui senza chiavi configurate)
    expect((await as('cc').post('/callcenter/lists/search', { zone: 'Bologna', type: 'capannoni', count: 5 })).status).toBe(403);
    expect((await as('cc').get('/auth/me')).body.canProspect).toBe(false);
    expect((await as('admin').get('/auth/me')).body.canProspect).toBe(true);
    expect((await as('admin').post('/callcenter/lists/search', { zone: 'Bologna', type: 'capannoni', count: 5 })).status).toBe(503);
    expect((await as('cc').post('/callcenter/lists/sheet', { url: 'https://example.com/x' })).status).toBe(400);
  });
});

describe('esito appuntamento', () => {
  const mk = async (rep: string) => {
    const repId = (await as(rep).get('/auth/me')).body.id;
    const lead = await as('admin').post('/records/Leads', { data: { last_name: 'Esito Srl', company: 'Esito Srl', customer_type: 'B2B', phone: '0511111111' } });
    expect(lead.status).toBe(201);
    const act = await as('admin').post('/records/Activities', {
      data: { subject: 'Appuntamento: Esito Srl', activity_type: 'Appuntamento', start: '2030-04-10T09:00:00Z', lead_id: lead.body.id },
      ownerId: repId,
    });
    expect(act.status).toBe(201);
    return { repId, lead: lead.body.id as string, act: act.body.id as string };
  };

  it('trattativa in corso: crea cliente e opportunità assegnati al commerciale', async () => {
    const { repId, lead, act } = await mk('rep1');
    const r = await as('rep1').patch(`/records/Activities/${act}`, { data: { appointment_outcome: 'Trattativa in corso' } });
    expect(r.status).toBe(200);
    expect(r.body.followUp.opportunityId).toBeTruthy();
    const opp = (await as('rep1').get(`/records/Opportunities/${r.body.followUp.opportunityId}`)).body;
    expect(opp.ownerId).toBe(repId);
    const acc = (await as('rep1').get(`/records/Accounts/${r.body.followUp.accountId}`)).body;
    expect(acc.ownerId).toBe(repId);
    expect(r.body.data.status).toBe('Completata');
    expect(r.body.data.opportunity_id).toBe(opp.id);
    expect((await as('admin').get(`/records/Leads/${lead}`)).body.data.lead_status).toBe('Convertito');
    // salvando di nuovo lo stesso esito non si crea nulla
    const again = await as('rep1').patch(`/records/Activities/${act}`, { data: { appointment_outcome: 'Trattativa in corso', description: 'x' } });
    expect(again.body.followUp).toBeUndefined();
  });

  it('da richiamare: nessun cliente, richiamo in agenda alla data indicata', async () => {
    const { repId, lead, act } = await mk('rep1');
    const bad = await as('rep1').patch(`/records/Activities/${act}`, { data: { appointment_outcome: 'Da richiamare agente' } });
    expect(bad.status).toBe(400);
    const r = await as('rep1').patch(`/records/Activities/${act}`, { data: { appointment_outcome: 'Da richiamare agente', callback_date: '2030-04-20T10:00:00Z' } });
    expect(r.status).toBe(200);
    expect(r.body.followUp.opportunityId).toBeUndefined();
    const cb = (await as('rep1').get(`/records/Activities/${r.body.followUp.callbackActivityId}`)).body;
    expect(cb.ownerId).toBe(repId);
    expect(cb.data).toMatchObject({ activity_type: 'Chiamata', status: 'Pianificata', lead_id: lead });
    expect(cb.data.start).toContain('2030-04-20');
    expect((await as('admin').get(`/records/Leads/${lead}`)).body.data.converted_at).toBeUndefined();
  });

  it('da richiamare call center: il richiamo torna a chi aveva preso l\'appuntamento', async () => {
    const lead = await as('cc').post('/records/Leads', { data: { last_name: 'CC Srl', company: 'CC Srl', customer_type: 'B2B', phone: '0512222222' } });
    const repId = (await as('rep1').get('/auth/me')).body.id;
    const ccId = (await as('cc').get('/auth/me')).body.id;
    const act = await as('cc').post('/records/Activities', {
      data: { subject: 'Appuntamento: CC Srl', activity_type: 'Appuntamento', start: '2030-04-11T09:00:00Z', lead_id: lead.body.id },
      ownerId: repId,
    });
    expect(act.status).toBe(201);
    const r = await as('rep1').patch(`/records/Activities/${act.body.id}`, { data: { appointment_outcome: 'Da richiamare call center', callback_date: '2030-04-25T15:00:00Z' } });
    expect(r.status).toBe(200);
    const cb = (await as('cc').get(`/records/Activities/${r.body.followUp.callbackActivityId}`)).body;
    expect(cb.ownerId).toBe(ccId);
  });

  it('non interessato: chiude l\'appuntamento senza creare il cliente', async () => {
    const { lead, act } = await mk('rep1');
    const r = await as('rep1').patch(`/records/Activities/${act}`, { data: { appointment_outcome: 'Non interessato' } });
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe('Completata');
    expect((await as('admin').get(`/records/Leads/${lead}`)).body.data.lead_status).toBe('Non qualificato');
  });
});

describe('stesso agente in tutte le fasi', () => {
  it('conversione, PDA e riassegnazioni seguono l\'agente del lead', async () => {
    const repId = (await as('rep1').get('/auth/me')).body.id;
    const rep2Id = (await as('rep2').get('/auth/me')).body.id;
    const a1 = await as('admin').post('/records/Agents', { data: { name: 'Agente Stessa Fase', user_id: repId, work_start: '09:00', work_end: '18:00', regions: ['Lombardia'] } });
    const lead = await as('admin').post('/records/Leads', { data: { last_name: 'Fase Srl', company: 'Fase Srl', customer_type: 'B2B', phone: '0513333333' }, ownerId: repId });
    const act = await as('admin').post('/records/Activities', { data: { subject: 'Richiamo', activity_type: 'Chiamata', start: '2030-05-01T09:00:00Z', lead_id: lead.body.id }, ownerId: repId });
    // convertito dall'admin: cliente, contatto e opportunità vanno all'agente del lead
    const c = await as('admin').post(`/leads/${lead.body.id}/convert`, {});
    expect(c.status).toBe(201);
    for (const [m, id] of [['Accounts', c.body.accountId], ['Contacts', c.body.contactId], ['Opportunities', c.body.opportunityId]]) {
      expect((await as('admin').get(`/records/${m}/${id}`)).body.ownerId).toBe(repId);
    }
    // PDA creata dall'admin senza assegnatario: resta all'agente dell'opportunità
    await as('admin').patch(`/records/Opportunities/${c.body.opportunityId}`, { data: { sales_stage: 'Chiusa vinta' } });
    const pda = await as('admin').post('/records/SalesOrders', { data: { subject: 'Fase - FV', account_id: c.body.accountId, opportunity_id: c.body.opportunityId } });
    expect(pda.status).toBe(201);
    expect(pda.body.ownerId).toBe(repId);
    // riassegnando l'opportunità, passa al nuovo agente anche la PDA
    await as('admin').patch(`/records/Opportunities/${c.body.opportunityId}`, { data: {}, ownerId: rep2Id });
    expect((await as('admin').get(`/records/SalesOrders/${pda.body.id}`)).body.ownerId).toBe(rep2Id);
    expect(act.status).toBe(201);
    await as('admin').del(`/records/Agents/${a1.body.id}`); // non interferisce con gli altri test
  });

  it('riassegnando un lead passano al nuovo agente anche le attività pianificate', async () => {
    const repId = (await as('rep1').get('/auth/me')).body.id;
    const rep2Id = (await as('rep2').get('/auth/me')).body.id;
    const lead = await as('admin').post('/records/Leads', { data: { last_name: 'Passa Srl', company: 'Passa Srl', customer_type: 'B2B', phone: '0514444444' }, ownerId: repId });
    const act = await as('admin').post('/records/Activities', { data: { subject: 'Richiamo', activity_type: 'Chiamata', start: '2030-05-02T09:00:00Z', lead_id: lead.body.id }, ownerId: repId });
    await as('admin').patch(`/records/Leads/${lead.body.id}`, { data: {}, ownerId: rep2Id });
    expect((await as('admin').get(`/records/Activities/${act.body.id}`)).body.ownerId).toBe(rep2Id);
  });
});

describe('lead in chiamata', () => {
  const outcomeId = async (name: string) => {
    const r = await as('admin').get('/records/CallOutcomes?pageSize=50');
    return r.body.items.find((o: any) => o.data.name === name).id as string;
  };
  it('un solo operatore alla volta: il secondo viene respinto finché il primo non libera', async () => {
    const lead = await as('cc').post('/records/Leads', { data: { last_name: 'Blocco Srl', company: 'Blocco Srl', customer_type: 'B2B', phone: '0515555555' } });
    const outcome = await outcomeId('Non risponde');
    expect((await as('cc').post(`/callcenter/lead-locks/${lead.body.id}`, {})).status).toBe(201);
    // lo stesso operatore rinnova senza problemi
    expect((await as('cc').post(`/callcenter/lead-locks/${lead.body.id}`, {})).status).toBe(201);
    // l'altro non può bloccarlo né registrare chiamate
    const other = await as('admin').post(`/callcenter/lead-locks/${lead.body.id}`, {});
    expect(other.status).toBe(409);
    expect(other.body.message).toContain('già in chiamata');
    expect((await as('admin').post('/records/Calls', { data: { lead_id: lead.body.id, outcome_id: outcome } })).status).toBe(409);
    const list = await as('admin').get('/callcenter/lead-locks');
    expect(list.body.some((l: any) => l.leadId === lead.body.id)).toBe(true);
    // liberato, passa all'altro
    expect((await as('cc').del(`/callcenter/lead-locks/${lead.body.id}`)).status).toBe(200);
    expect((await as('admin').post(`/callcenter/lead-locks/${lead.body.id}`, {})).status).toBe(201);
  });

  it('registrare la chiamata libera il lead', async () => {
    const lead = await as('cc').post('/records/Leads', { data: { last_name: 'Libera Srl', company: 'Libera Srl', customer_type: 'B2B', phone: '0516666666' } });
    await as('cc').post(`/callcenter/lead-locks/${lead.body.id}`, {});
    const call = await as('cc').post('/records/Calls', { data: { lead_id: lead.body.id, outcome_id: await outcomeId('Non risponde') } });
    expect(call.status).toBe(201);
    expect((await as('cc').get('/callcenter/lead-locks')).body.some((l: any) => l.leadId === lead.body.id)).toBe(false);
  });
});

describe('call center: lead, agenda, dati di esempio', () => {
  let agentId: string;
  const outcomeId = async (name: string) => {
    const r = await as('admin').get('/records/CallOutcomes?pageSize=50');
    return r.body.items.find((o: any) => o.data.name === name).id as string;
  };
  const drain = async () => {
    const worker = app.get(OutboxWorker);
    while ((await worker.tick()) > 0);
  };
  beforeAll(async () => {
    agentId = (await as('cc').get('/auth/me')).body.id;
  });

  it('chiama un lead: lo stato segue l\'esito e la blacklist blocca il lead', async () => {
    const lead = await as('cc').post('/records/Leads', { data: { first_name: 'Rita', last_name: 'Lead', phone: '+39 333 1112223', lead_status: 'Nuovo' } });
    expect(lead.status).toBe(201);
    const nobody = await as('cc').post('/records/Calls', { data: { outcome_id: await outcomeId('Non risponde') } });
    expect(nobody.status).toBe(400);
    const ok = await as('cc').post('/records/Calls', {
      data: { lead_id: lead.body.id, outcome_id: await outcomeId('Fissato appuntamento'), agent_id: agentId, appointment_at: '2030-02-01T09:00:00Z' },
    });
    expect(ok.status).toBe(201);
    await drain();
    const after = (await as('cc').get(`/records/Leads/${lead.body.id}`)).body.data;
    expect(after.lead_status).toBe('Appuntamento fissato');
    // l'appuntamento compare una volta sola nel calendario: o come slot in agenda o come attività, mai entrambi
    const slots = (await as('admin').get('/records/AgentSlots?pageSize=200')).body.items.filter((s: any) => s.data.call_id === ok.body.id);
    const apps = (await as('admin').get(`/records/Activities?filter[lead_id]=${lead.body.id}&pageSize=50`)).body.items.filter((a: any) => a.data.activity_type === 'Appuntamento');
    expect(apps.length).toBe(1); // attività sempre presente; il calendario unico non la duplica con lo slot
    // e compare nel calendario del CRM (dell'agente e del centralino)
    const calUrl = '/calendar?from=2030-01-25T00:00:00Z&to=2030-02-10T00:00:00Z';
    const inCal = (r: any) => r.body.items.filter((i: any) => i.data.activity_type === 'Appuntamento' && i.data.start.startsWith('2030-02-01'));
    expect(inCal(await as('admin').get(calUrl)).length).toBe(1);
    expect(inCal(await as('cc').get(calUrl)).length).toBe(1);
    expect((await as('cc').post('/records/Calls', { data: { lead_id: lead.body.id, outcome_id: await outcomeId('Blacklist') } })).status).toBe(201);
    await drain();
    expect((await as('cc').get(`/records/Leads/${lead.body.id}`)).body.data.do_not_call).toBe(true);
    expect((await as('cc').post('/records/Calls', { data: { lead_id: lead.body.id, outcome_id: await outcomeId('Non risponde') } })).status).toBe(400);
  });

  it('agenda agenti: limite giornaliero, fine dopo inizio, sola lettura', async () => {
    const admin = as('admin');
    const ag = await admin.post('/records/Agents', { data: { name: 'Agente Prova', max_daily_appointments: 1 } });
    expect(ag.status).toBe(201);
    const slot = (start: string, end: string, type = 'Appuntamento') =>
      as('cc').post('/records/AgentSlots', { data: { subject: 'S', agent_id: ag.body.id, slot_type: type, start, end } });
    expect((await slot('2030-03-01T10:00:00Z', '2030-03-01T09:00:00Z')).status).toBe(400);
    expect((await slot('2030-03-01T10:00:00Z', '2030-03-01T11:00:00Z')).status).toBe(201);
    expect((await slot('2030-03-01T14:00:00Z', '2030-03-01T15:00:00Z')).status).toBe(400);
    expect((await slot('2030-03-01T14:00:00Z', '2030-03-01T15:00:00Z', 'Trasferta')).status).toBe(201);
    await admin.patch(`/records/Agents/${ag.body.id}`, { data: { agenda_read_only: true } });
    expect((await slot('2030-03-02T10:00:00Z', '2030-03-02T11:00:00Z')).status).toBe(400);
  });

  it('i commerciali vedono solo i propri lead, il centralino e il manager vedono tutto', async () => {
    const mine = await as('rep1').post('/records/Leads', { data: { first_name: 'Solo', last_name: 'DiRep1', lead_status: 'Nuovo' } });
    expect(mine.status).toBe(201);
    expect((await as('rep2').get(`/records/Leads/${mine.body.id}`)).status).toBe(403);
    expect((await as('rep2').get('/records/Leads?pageSize=200')).body.items.some((l: any) => l.id === mine.body.id)).toBe(false);
    const seen = await as('cc').get('/records/Leads?pageSize=200');
    expect(seen.body.items.some((l: any) => l.id === mine.body.id)).toBe(true);
    expect((await as('cc').get(`/records/Leads/${mine.body.id}`)).status).toBe(200);
    // il responsabile vendite ha i permessi dei commerciali: niente TNC, ma l'agenda sì
    const mgrMods = (await as('manager').get('/modules')).body.map((m: any) => m.name);
    expect(mgrMods).toEqual(expect.arrayContaining(['Leads', 'Opportunities', 'Agents']));
    expect(mgrMods).not.toContain('Calls');
    expect((await as('manager').get(`/records/Leads/${mine.body.id}`)).status).toBe(200);
  });

  it('il responsabile indicato sull\'utente limita chi vede i suoi collaboratori; la direzione vede tutto ma non configura', async () => {
    const admin = as('admin');
    const mk = async (email: string, roleId: string, managerId?: string) =>
      (await admin.post('/admin/users', { email, password: PASSWORD, firstName: 'T', lastName: email, roleId, managerId })).body.id as string;
    const m2 = await mk('manager2@acme.test', acme.roles.salesManager);
    const m1 = (await admin.get('/admin/users')).body.find((u: any) => u.email === 'manager@acme.test').id;
    const r3 = await mk('rep3@acme.test', acme.roles.salesRep, m2);
    tokens.rep3 = await login('acme', 'rep3@acme.test');
    tokens.manager2 = await login('acme', 'manager2@acme.test');
    const lead = await as('rep3').post('/records/Leads', { data: { first_name: 'Di', last_name: 'Rep3', lead_status: 'Nuovo' } });
    expect(lead.status).toBe(201);
    expect((await as('manager2').get(`/records/Leads/${lead.body.id}`)).status).toBe(200);
    expect((await as('manager').get(`/records/Leads/${lead.body.id}`)).status).toBe(403);
    // niente cicli: il responsabile non può essere un proprio collaboratore
    expect((await admin.patch(`/admin/users/${m2}`, { managerId: r3 })).status).toBe(400);
    expect((await admin.patch(`/admin/users/${r3}`, { managerId: m1 })).status).toBe(200);
    expect((await as('manager2').get(`/records/Leads/${lead.body.id}`)).status).toBe(403);
    expect((await as('manager').get(`/records/Leads/${lead.body.id}`)).status).toBe(200);

    const dirId = await mk('dir@acme.test', acme.roles.ceo);
    // ogni utente attivo ha la sua agenda (compare in lavagna anche se non è un commerciale)
    const agentsList = (await admin.get('/records/Agents?pageSize=200')).body.items as any[];
    expect(agentsList.some((a) => a.data.user_id === dirId && a.data.active === true)).toBe(true);
    tokens.dir = await login('acme', 'dir@acme.test');
    expect((await as('dir').get(`/records/Leads/${lead.body.id}`)).status).toBe(200);
    expect((await as('dir').get('/records/Calls')).status).toBe(200);
    expect((await as('dir').post('/records/Accounts', { data: { name: 'Dalla direzione' } })).status).toBe(201);
    expect((await as('dir').post('/records/CallOutcomes', { data: { name: 'X', code: 'XX' } })).status).toBe(403);
    expect((await as('dir').get('/admin/users')).status).toBe(403);
  });

  it('slot personale del consulente: il centralino non può prenotarvi; le specifiche dell\'agente delimitano la presa', async () => {
    const rep = (await as('rep1').get('/auth/me')).body.id;
    const ag = await as('admin').post('/records/Agents', {
      data: { name: 'Consulente Uno', user_id: rep, work_start: '09:00', work_end: '18:00', regions: ['Lombardia'] },
    });
    expect(ag.status).toBe(201);
    const book = (start: string, end: string, extra: Record<string, unknown> = {}) =>
      as('cc').post('/records/AgentSlots', { data: { subject: 'App', agent_id: ag.body.id, slot_type: 'Appuntamento', start, end, ...extra } });
    // il consulente inserisce uno slot personale (martedì 2030-04-02, 11:00-13:00 ora italiana)
    const personal = (start: string, end: string, type = 'Personale') =>
      as('rep1').post('/records/AgentSlots', { data: { subject: 'Personale', agent_id: ag.body.id, slot_type: type, start, end } });
    expect((await personal('2030-04-02T09:00:00Z', '2030-04-02T11:00:00Z')).status).toBe(201);
    expect((await personal('2030-04-03T09:00:00Z', '2030-04-03T10:00:00Z', 'Appuntamento')).status).toBe(400);
    const clash = await book('2030-04-02T09:30:00Z', '2030-04-02T10:30:00Z');
    expect(clash.status).toBe(400);
    expect(clash.body.errors.start).toBe('Slot occupato: Consulente Uno ha già un impegno personale dalle 11:00 alle 13:00. Non è possibile inserire l’appuntamento in questa fascia.');
    expect((await book('2030-04-02T12:00:00Z', '2030-04-02T13:00:00Z')).status).toBe(201);
    // fuori orario (20:00 ora italiana), domenica nascosta, fuori regione
    expect((await book('2030-04-03T18:00:00Z', '2030-04-03T19:00:00Z')).status).toBe(400);
    expect((await book('2030-04-07T09:00:00Z', '2030-04-07T10:00:00Z')).status).toBe(400);
    const lead = await as('admin').post('/records/Leads', { data: { first_name: 'Fuori', last_name: 'Zona', lead_region: 'Sicilia' } });
    expect((await book('2030-04-03T09:00:00Z', '2030-04-03T10:00:00Z', { lead_id: lead.body.id })).status).toBe(400);
    // "gestisci eccezioni": il centralino può forzare i blocchi superabili con una motivazione, non le sovrapposizioni
    const blocked = await book('2030-04-09T09:00:00Z', '2030-04-09T10:00:00Z', { lead_id: lead.body.id });
    expect(blocked.status).toBe(400);
    expect(blocked.body.errors.exception_reason).toBeDefined();
    const forced = await book('2030-04-09T09:00:00Z', '2030-04-09T10:00:00Z', { lead_id: lead.body.id, exception_reason: 'Concordato con l’agente' });
    expect(forced.status).toBe(201);
    expect(forced.body.data.exception_reason).toBe('Concordato con l’agente');
    const overlap = await book('2030-04-02T09:30:00Z', '2030-04-02T10:30:00Z', { exception_reason: 'Forzo comunque' });
    expect(overlap.status).toBe(400);
    expect(overlap.body.errors.start).toContain('Slot occupato');
    expect(overlap.body.errors.exception_reason).toBeUndefined();
    expect((await book('2030-04-03T09:00:00Z', '2030-04-03T10:00:00Z')).status).toBe(201);
    // un appuntamento inserito dal consulente nel CRM (attività) occupa la fascia come uno slot
    const crmApp = await as('rep1').post('/records/Activities', {
      data: { subject: 'Visita cliente', activity_type: 'Appuntamento', start: '2030-04-10T13:00:00Z', end: '2030-04-10T14:00:00Z' },
    });
    expect(crmApp.status).toBe(201);
    const onCrm = await book('2030-04-10T13:30:00Z', '2030-04-10T14:30:00Z');
    expect(onCrm.status).toBe(400);
    expect(onCrm.body.errors.start).toContain('Slot occupato');
    expect(onCrm.body.errors.start).toContain('impegno in agenda CRM dalle 15:00 alle 16:00');
    expect((await book('2030-04-10T14:00:00Z', '2030-04-10T15:00:00Z')).status).toBe(201);
    // annullato, non blocca più
    await as('rep1').patch(`/records/Activities/${crmApp.body.id}`, { data: { status: 'Annullata' } });
    expect((await book('2030-04-10T13:30:00Z', '2030-04-10T13:45:00Z')).status).toBe(201);
    // anche l'appuntamento preso in chiamata rispetta la disponibilità dell'agenda
    const ap = await outcomeId('Fissato appuntamento');
    const l2 = await as('cc').post('/records/Leads', { data: { first_name: 'Da', last_name: 'Chiamare' } });
    const tryCall = (at: string) => as('cc').post('/records/Calls', { data: { lead_id: l2.body.id, outcome_id: ap, agent_id: rep, appointment_at: at } });
    expect((await tryCall('2030-04-02T09:30:00Z')).status).toBe(400);
    expect((await tryCall('2030-04-04T09:00:00Z')).status).toBe(201);
    const lSic = await as('cc').post('/records/Leads', { data: { first_name: 'Fuori', last_name: 'Regione', lead_region: 'Sicilia' } });
    const callSic = (extra: Record<string, unknown> = {}) =>
      as('cc').post('/records/Calls', { data: { lead_id: lSic.body.id, outcome_id: ap, agent_id: rep, appointment_at: '2030-04-11T09:00:00Z', ...extra } });
    expect((await callSic()).body.errors.exception_reason).toBeDefined();
    expect((await callSic({ exception_reason: 'Il cliente si sposta' })).status).toBe(201);
  });

  it('chiamata con appuntamento: slot creato subito, lead assegnato al venditore, personale non sovrapponibile', async () => {
    const rep = (await as('rep2').get('/auth/me')).body.id;
    const ag = await as('admin').post('/records/Agents', {
      data: { name: 'Consulente Due', user_id: rep, work_start: '09:00', work_end: '18:00', regions: ['Lombardia'] },
    });
    expect(ag.status).toBe(201);
    const ap = await outcomeId('Fissato appuntamento');
    const lead = await as('cc').post('/records/Leads', { data: { first_name: 'Slot', last_name: 'Sincrono', lead_region: 'Lombardia' } });
    const call = await as('cc').post('/records/Calls', { data: { lead_id: lead.body.id, outcome_id: ap, agent_id: rep, appointment_at: '2030-05-07T08:00:00Z' } });
    expect(call.status).toBe(201);
    // lo slot esiste già alla risposta, con call_id, e il lead è visibile al venditore
    const slots = (await as('admin').get('/records/AgentSlots?pageSize=200')).body.items.filter((x: any) => x.data.call_id === call.body.id);
    expect(slots).toHaveLength(1);
    expect((await as('rep2').get(`/records/Leads/${lead.body.id}`)).status).toBe(200);
    // il consulente non può inserire uno slot personale sopra l'appuntamento
    const over = await as('rep2').post('/records/AgentSlots', { data: { subject: 'Personale', agent_id: ag.body.id, slot_type: 'Personale', start: '2030-05-07T08:30:00Z', end: '2030-05-07T09:30:00Z' } });
    expect(over.status).toBe(400);
    // lo stesso slot non si prenota due volte (due chiamate in parallelo)
    const l2 = await as('cc').post('/records/Leads', { data: { first_name: 'Slot', last_name: 'Doppio', lead_region: 'Lombardia' } });
    const l3 = await as('cc').post('/records/Leads', { data: { first_name: 'Slot', last_name: 'Triplo', lead_region: 'Lombardia' } });
    const mk = (l: any) => as('cc').post('/records/Calls', { data: { lead_id: l.body.id, outcome_id: ap, agent_id: rep, appointment_at: '2030-05-08T08:00:00Z' } });
    const res = await Promise.all([mk(l2), mk(l3)]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 400]);
    // eliminando la chiamata sparisce anche lo slot
    expect((await as('admin').del(`/records/Calls/${call.body.id}`)).status).toBeLessThan(300);
    const after = (await as('admin').get('/records/AgentSlots?pageSize=200')).body.items.filter((x: any) => x.data.call_id === call.body.id);
    expect(after).toHaveLength(0);
  });

  it('riepilogo serale: mail agli agenti con gli appuntamenti di domani, una sola volta, solo all\'ora giusta', async () => {
    const me = (await as('rep2').get('/auth/me')).body;
    const agents = (await as('admin').get('/records/Agents?pageSize=200')).body.items;
    const ag = agents.find((a: any) => a.data.user_id === me.id);
    const mk = (subject: string, start: string, end: string) =>
      as('admin').post('/records/AgentSlots', { data: { subject, agent_id: ag.id, slot_type: 'Appuntamento', start, end, city: 'Brescia' } });
    expect((await mk('Visita Rossi', '2030-06-11T07:00:00Z', '2030-06-11T08:00:00Z')).status).toBe(201); // 09:00 Roma
    expect((await mk('Visita altro giorno', '2030-06-12T07:00:00Z', '2030-06-12T08:00:00Z')).status).toBe(201);
    const mailer = () => app.get(MailerService);
    const digest = app.get(AgentDigestService);
    const before = mailer().sentForTest.length;
    // 17:30 a Roma: troppo presto
    expect(await digest.run(new Date('2030-06-10T15:30:00Z'))).toBe(0);
    // 19:05 a Roma del 10 giugno: parte il riepilogo del giorno 11
    const sent = await digest.run(new Date('2030-06-10T17:05:00Z'));
    expect(sent).toBeGreaterThanOrEqual(1);
    const mail = mailer().sentForTest.slice(before).find((m) => m.to === me.email);
    expect(mail).toBeDefined();
    expect(mail!.subject).toContain('1');
    expect(mail!.text).toContain('09:00-10:00');
    expect(mail!.text).toContain('Visita Rossi');
    expect(mail!.text).toContain('/agenti/calendario');
    expect(mail!.text).not.toContain('altro giorno');
    // al secondo passaggio non rimanda
    const again = mailer().sentForTest.length;
    await digest.run(new Date('2030-06-10T17:35:00Z'));
    expect(mailer().sentForTest.length).toBe(again);
  });

  it('chiamate customer care: il centralino le registra e le vede, le vendite no', async () => {
    const mk = await as('cc').post('/records/CustomerCareCalls', { data: { phone: '3331112222', party_type: 'Cliente', nature: 'Collaudi', ticket: 'Si', sentiment_start: '3', sentiment_end: '6', call_at: new Date().toISOString() } });
    expect(mk.status).toBe(201);
    const bad = await as('cc').post('/records/CustomerCareCalls', { data: { phone: '3331112222', nature: 'Inventata' } });
    expect(bad.status).toBe(400);
    const list = await as('cc').get('/records/CustomerCareCalls?pageSize=50');
    expect(list.body.items.some((x: any) => x.id === mk.body.id)).toBe(true);
    expect((await as('rep1').get('/records/CustomerCareCalls?pageSize=50')).status).toBe(403);
  });

  it('il pulsante "dati di esempio" è solo per l\'amministratore e non duplica', async () => {
    expect((await as('rep1').post('/admin/sample-data', { password: 'password123' })).status).toBe(403);
    expect((await as('admin').post('/admin/sample-data', { password: 'corta' })).status).toBe(400);
    const base = (await as('admin').get('/records/Agents?pageSize=200')).body.total;
    const r1 = await as('admin').post('/admin/sample-data', { password: 'password123' });
    expect(r1.status).toBe(201);
    const n1 = (await as('admin').get('/records/Agents?pageSize=200')).body.total;
    expect(n1).toBeGreaterThanOrEqual(10);
    const r2 = await as('admin').post('/admin/sample-data', { password: 'password123' });
    expect(Object.keys(r2.body.added)).toHaveLength(0);
    expect((await as('admin').get('/records/Agents?pageSize=200')).body.total).toBe(n1);
    // eliminazione: solo i dati di esempio, non quelli inseriti a mano
    const real = await as('admin').post('/records/Accounts', { data: { name: 'Cliente vero SRL' } });
    expect((await as('rep1').del('/admin/sample-data')).status).toBe(403);
    const del = await as('admin').del('/admin/sample-data');
    expect(del.status).toBe(200);
    expect(del.body.records).toBeGreaterThan(10);
    expect((await as('admin').get('/records/Agents?pageSize=200')).body.total).toBe(base);
    expect((await as('admin').get(`/records/Accounts/${real.body.id}`)).status).toBe(200);
    const again = await as('admin').post('/admin/sample-data', { password: 'password123' });
    expect(again.status).toBe(201);
    expect((await as('admin').get('/records/Agents?pageSize=200')).body.total).toBeGreaterThanOrEqual(10);
  });

  it('i dati di esempio portano ogni modulo ad almeno 10 record', async () => {
    const tenant = (await pool.query(`SELECT id FROM tenants WHERE slug = 'acme'`)).rows[0].id;
    await topUpDemoData(pool, tenant);
    const mods = ['Accounts', 'Contacts', 'Leads', 'Opportunities', 'Activities', 'Products', 'SalesOrders', 'Calls', 'Zones', 'CallOperators', 'CallScripts', 'MessageTemplates', 'Agents', 'AgentSlots', 'CallOutcomes'];
    for (const m of mods) {
      const r = await as('admin').get(`/records/${m}?pageSize=1`);
      expect({ m, total: r.body.total >= 10 }).toEqual({ m, total: true });
    }
    const before = (await as('admin').get('/records/Leads?pageSize=1')).body.total;
    await topUpDemoData(pool, tenant);
    expect((await as('admin').get('/records/Leads?pageSize=1')).body.total).toBe(before);
  });
});

describe('pulizia completa', () => {
  it('tiene solo gli utenti @3gtrade.it, toglie tutti i record, richiede conferma e amministratore', async () => {
    const t = await provisionTenant(pool, {
      slug: 'pulizia',
      name: 'Pulizia',
      admin: { email: 'admin@3gtrade.it', password: PASSWORD, firstName: 'Ad', lastName: 'Min' },
    });
    tokens.cleanAdmin = await login('pulizia', 'admin@3gtrade.it');
    await as('cleanAdmin').post('/admin/users', { email: 'mirko@3gtrade.it', password: PASSWORD, firstName: 'Mirko', lastName: 'M', roleId: t.roles.salesRep });
    await as('cleanAdmin').post('/admin/users', { email: 'esempio@altro.it', password: PASSWORD, firstName: 'Es', lastName: 'Empio', roleId: t.roles.salesRep });
    tokens.cleanRep = await login('pulizia', 'mirko@3gtrade.it');
    await topUpDemoData(pool, t.tenantId, 'password123');
    await as('cleanAdmin').post('/records/Accounts', { data: { name: 'Altro' } });

    const prev = await as('cleanAdmin').get('/admin/cleanup');
    expect(prev.status).toBe(200);
    expect(prev.body.keepUsers).toEqual(expect.arrayContaining(['admin@3gtrade.it', 'mirko@3gtrade.it']));
    expect(prev.body.removeUsers).toContain('esempio@altro.it');
    expect(prev.body.totalRecords).toBeGreaterThan(100);

    expect((await as('cleanRep').post('/admin/cleanup', { confirm: 'ELIMINA' })).status).toBe(403);
    expect((await as('cleanAdmin').post('/admin/cleanup', {})).status).toBe(400);
    const done = await as('cleanAdmin').post('/admin/cleanup', { confirm: 'ELIMINA' });
    expect(done.status).toBe(201);
    expect(done.body.records).toBeGreaterThan(100);

    const after = await as('cleanAdmin').get('/admin/cleanup');
    expect(after.body.totalRecords).toBe(0);
    expect((await as('cleanAdmin').get('/records/CallOutcomes?pageSize=200')).body.total).toBeGreaterThanOrEqual(19);
    expect(after.body.removeUsers).toEqual([]);
    expect(after.body.keepUsers).toHaveLength(2);
    expect((await as('cleanAdmin').get('/records/Accounts')).body.total).toBe(0);
    // si può ripartire: nuovo record e nuova numerazione
    expect((await as('cleanAdmin').post('/records/Accounts', { data: { name: 'Nuovo cliente' } })).status).toBe(201);
    // dopo la pulizia il pulsante dei dati di esempio deve funzionare di nuovo
    const reload = await as('cleanAdmin').post('/admin/sample-data', { password: 'password123' });
    expect(reload.status).toBe(201);
    expect((await as('cleanAdmin').get('/records/Agents?pageSize=200')).body.total).toBeGreaterThanOrEqual(10);
    expect((await as('cleanAdmin').get('/records/Leads?pageSize=200')).body.total).toBeGreaterThanOrEqual(10);
  });
});
