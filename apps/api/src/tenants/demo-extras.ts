/**
 * Dati di esempio (inventati) per provare tutti i moduli, call center compreso.
 * `topUpDemoData` porta ogni modulo ad almeno 10 record, senza toccare quelli già presenti:
 * si può rilanciare senza duplicare. I nomi, i numeri e le email sono di fantasia (domini .example).
 */
import * as bcrypt from 'bcryptjs';
import { seedCallOutcomes } from '../callcenter/outcomes';
import { Pool } from 'pg';
import { computeLabel } from '../metadata/field-types';
import { STANDARD_MODULES } from '../metadata/standard-modules';
import { formatDocNumber } from '../records/line-documents';

export const MIN_DEMO_RECORDS = 10;

const FIRST = ['Marco', 'Giulia', 'Luca', 'Elena', 'Davide', 'Chiara', 'Simone', 'Francesca', 'Matteo', 'Valentina', 'Andrea', 'Sara', 'Paolo', 'Martina', 'Fabio'];
const LAST = ['Rossi', 'Bianchi', 'Ferrari', 'Esposito', 'Romano', 'Colombo', 'Ricci', 'Marino', 'Greco', 'Bruno', 'Gallo', 'Conti', 'De Luca', 'Mancini', 'Costa'];
const PLACES: [string, string, string][] = [
  ['Milano', 'MI', 'Lombardia'], ['Bologna', 'BO', 'Emilia-Romagna'], ['Torino', 'TO', 'Piemonte'], ['Verona', 'VR', 'Veneto'],
  ['Firenze', 'FI', 'Toscana'], ['Roma', 'RM', 'Lazio'], ['Napoli', 'NA', 'Campania'], ['Bari', 'BA', 'Puglia'],
  ['Palermo', 'PA', 'Sicilia'], ['Genova', 'GE', 'Liguria'], ['Ancona', 'AN', 'Marche'], ['Perugia', 'PG', 'Umbria'],
];
const COMPANIES = ['Officine Rossi', 'Termoidraulica Bianchi', 'Alimentari Ferrari', 'Logistica Esposito', 'Tessitura Romano', 'Carpenteria Colombo', 'Autotrasporti Ricci', 'Cantine Marino', 'Plastica Greco', 'Edilizia Bruno', 'Ceramiche Gallo', 'Hotel Conti'];
const LEGAL = ['S.r.l.', 'S.p.A.', 'S.n.c.', 'S.a.s.'];
const PRODUCTS = ['Fotovoltaico', 'Accumulo', 'Pompa di calore', 'Climatizzazione', 'Infissi', 'Luce', 'Gas'];
const SOURCES = ['Call center', 'Sito web', 'Social', 'Fiera', 'Campagna', 'Agente'];
const CAMPAIGNS = ['Fotovoltaico Inverno', 'Bonus Casa', 'Industria 5.0', 'Pompe di calore', 'Accumulo Smart'];

const pick = <T>(a: T[], i: number) => a[i % a.length];
const pad = (n: number, w = 4) => String(n).padStart(w, '0');
const phone = (i: number) => `+39 3${20 + (i % 70)} ${pad(1000000 + i * 7919 + 123456, 7).slice(0, 7)}`;
const at = (days: number, hour: number, minute = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
};

export async function topUpDemoData(pool: Pool, tenantId: string, password = 'demo1234'): Promise<Record<string, number>> {
  const client = await pool.connect();
  const added: Record<string, number> = {};
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const labelFields = Object.fromEntries(STANDARD_MODULES.map((m) => [m.name, m.labelFields]));
    const users = (await client.query(`SELECT id, first_name, last_name FROM users WHERE active ORDER BY created_at`)).rows;
    const owner = (i: number) => users[i % users.length].id as string;
    // esiti chiamata e parametri del call center sono configurazione: se mancano (es. cancellati) si ripristinano
    if (users.length && (await client.query(`SELECT 1 FROM modules WHERE name = 'CallOutcomes'`)).rowCount) {
      await seedCallOutcomes(client as never, tenantId, users[0].id);
    }
    const count = async (m: string) => (await client.query(`SELECT count(*)::int AS n FROM records WHERE module = $1 AND deleted_at IS NULL`, [m])).rows[0].n as number;
    const ids = async (m: string) => (await client.query(`SELECT id FROM records WHERE module = $1 AND deleted_at IS NULL ORDER BY created_at`, [m])).rows.map((r) => r.id as string);
    const rec = async (module: string, ownerId: string, data: Record<string, unknown>) => {
      const id: string = (
        await client.query(
          `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, $2, $3, $4, $5, $4) RETURNING id`,
          [tenantId, module, computeLabel(labelFields[module], data), ownerId, JSON.stringify({ ...data, _sample: true })],
        )
      ).rows[0].id;
      added[module] = (added[module] ?? 0) + 1;
      return id;
    };
    /** Aggiunge record finché il modulo arriva a MIN_DEMO_RECORDS; i = progressivo dell'esempio. */
    const fill = async (module: string, make: (i: number) => [string, Record<string, unknown>] | Promise<[string, Record<string, unknown>]>) => {
      const have = await count(module);
      for (let i = have; i < MIN_DEMO_RECORDS; i++) {
        const [o, data] = await make(i);
        await rec(module, o, data);
      }
    };
    const moduleExists = async (m: string) => !!(await client.query(`SELECT 1 FROM modules WHERE name = $1`, [m])).rowCount;
    const year = new Date().getFullYear();

    // ---- CRM di base ----
    await fill('Accounts', (i) => {
      const [city, prov] = pick(PLACES, i);
      return [owner(i), {
        name: `${pick(COMPANIES, i)} ${pick(LEGAL, i)}`,
        account_type: pick(['Cliente', 'Prospect', 'Partner'], i),
        industry: pick(['Manifattura', 'Commercio', 'Servizi', 'Edilizia', 'Energia', 'Trasporti'], i),
        vat_number: `0${pad(1234567 + i * 311, 7)}${pad(i * 7 + 11, 3)}`.slice(0, 11),
        phone: `+39 0${2 + (i % 7)} ${pad(1200000 + i * 4561, 7)}`,
        email: `info@azienda${i + 1}.example`,
        billing_city: city, billing_province: prov, billing_country: 'Italia',
        employees: 12 + i * 9, annual_revenue: 800000 + i * 450000,
      }];
    });
    const accounts = await ids('Accounts');
    await fill('Contacts', (i) => [owner(i), {
      first_name: pick(FIRST, i), last_name: pick(LAST, i + 3), account_id: pick(accounts, i),
      job_title: pick(['Titolare', 'Direttore tecnico', 'Acquisti', 'Amministrazione', 'Responsabile energia'], i),
      email: `${pick(FIRST, i).toLowerCase()}.${pick(LAST, i + 3).toLowerCase().replace(' ', '')}@contatto${i + 1}.example`,
      phone: phone(i), mobile: phone(i + 40), mailing_city: pick(PLACES, i)[0],
    }]);
    const contacts = await ids('Contacts');
    await fill('Opportunities', (i) => [owner(i), {
      name: `${pick(['Impianto fotovoltaico', 'Accumulo', 'Pompa di calore', 'Relamping LED', 'Contratto energia'], i)} ${pick(COMPANIES, i + 2)}`,
      account_id: pick(accounts, i + 1), contact_id: pick(contacts, i),
      amount: 8000 + i * 14500, close_date: at(20 + i * 12, 12).slice(0, 10),
      sales_stage: pick(['Qualificazione', 'Proposta', 'Negoziazione', 'Qualificazione', 'Proposta'], i),
      probability: 20 + (i % 5) * 15, lead_source: pick(['Fiera', 'Sito web', 'Referenza', 'Call center'], i),
    }]);
    const opps = await ids('Opportunities');
    await fill('Products', (i) => [owner(0), {
      name: pick(['Modulo fotovoltaico 430 W', 'Inverter ibrido 6 kW', 'Batteria 10 kWh', 'Pompa di calore 12 kW', 'Wallbox 7 kW', 'Colonnina 22 kW', 'Ottimizzatore di potenza', 'Quadro di protezione', 'Sopralluogo tecnico', 'Manutenzione annuale'], i) + (i >= 10 ? ` v${i}` : ''),
      product_code: `PRD-${pad(i + 1, 3)}`, product_type: i >= 8 ? 'Servizio' : 'Prodotto', category: pick(PRODUCTS, i),
      unit: 'pz', unit_price: 90 + i * 230, vat_rate: i % 3 === 0 ? 22 : 10, active: true,
    }]);
    await fill('Leads', (i) => {
      const [city, prov, region] = pick(PLACES, i + 1);
      return [owner(i), {
        lead_number: formatDocNumber('LEA', year, 100 + i),
        first_name: pick(FIRST, i + 5), last_name: pick(LAST, i + 1), customer_type: i % 3 === 0 ? 'B2B' : 'B2C',
        phone: phone(i + 10), mobile: phone(i + 20), email: `lead${i + 1}@esempio.example`,
        lead_status: pick(['Nuovo', 'Da contattare', 'Contattato'], i), lead_source: pick(SOURCES, i),
        campaign: pick(CAMPAIGNS, i), commercial_lever: pick(['Bonus fiscale', 'Risparmio in bolletta', 'Incentivo GSE'], i),
        arrived_at: at(-(i % 6) * 2, 9 + (i % 8)), product_interest: [pick(PRODUCTS, i)],
        lead_city: city, lead_province: prov, lead_region: region, description: i % 2 ? 'Richiamare in orario pomeridiano.' : 'Richiesta da modulo web.',
      }];
    });
    const leads = await ids('Leads');
    await fill('Activities', (i) => [owner(i), {
      subject: pick(['Inviare offerta', 'Sopralluogo', 'Telefonata di follow-up', 'Preparare preventivo', 'Riunione tecnica'], i) + ` #${i + 1}`,
      activity_type: pick(['Compito', 'Appuntamento', 'Chiamata', 'Email'], i), status: 'Pianificata', priority: pick(['Alta', 'Media', 'Bassa'], i),
      start: at(i - 3, 9 + (i % 8)), account_id: pick(accounts, i), contact_id: pick(contacts, i + 2),
    }]);
    if (await moduleExists('SalesOrders')) {
      await fill('SalesOrders', async (i) => {
        const net = 6000 + i * 2300;
        const vat = Math.round(net * 0.1 * 100) / 100;
        const n = i + 1 + 50;
        return [owner(i), {
          subject: `PDA ${pick(['impianto fotovoltaico', 'accumulo', 'pompa di calore', 'climatizzazione'], i)} ${pick(LAST, i)}`,
          order_number: formatDocNumber('', year, n), order_date: at(-i * 3, 10).slice(0, 10),
          account_id: pick(accounts, i), contact_id: pick(contacts, i), opportunity_id: pick(opps, i),
          status: pick(['Firmata', 'In verifica', 'Approvata'], i), product_category: pick(PRODUCTS, i), source: pick(SOURCES, i),
          payment_type: pick(['Bonifico', 'Finanziamento'], i), subtotal: net, vat_total: vat, adjustment: 0, grand_total: net + vat,
        }];
      });
    }

    // ---- call center ----
    if (await moduleExists('Calls')) {
      await fill('Zones', (i) => {
        const [, , region] = pick(PLACES, i);
        return [owner(0), { name: `Zona ${region}`, description: `Province di ${region}`, outbound_prefix: String(100 + i), regions: [region], provinces: pick(PLACES, i)[1], excluded_provinces: '' }];
      });
      const zones = await ids('Zones');
      await fill('CallScripts', (i) => [owner(0), {
        name: pick(['Primo contatto B2C', 'Primo contatto B2B', 'Richiamo cliente', 'Verifica appuntamento', 'Fotovoltaico residenziale', 'Pompa di calore', 'Accumulo', 'Industria 5.0', 'Lead freddo', 'Lead caldo'], i),
        script_type: pick(['B2C', 'B2B', 'Richiamo', 'Generale'], i), active: true,
        description: 'Buongiorno, sono del team 3G Trade. Ha richiesto informazioni: posso farle due domande per capire le sue esigenze e proporle un sopralluogo gratuito?',
      }]);
      const outcomes = (await client.query(`SELECT id, label, data FROM records WHERE module = 'CallOutcomes' AND deleted_at IS NULL`)).rows;
      await fill('MessageTemplates', (i) => [owner(0), {
        name: pick(['Conferma appuntamento', 'Promemoria appuntamento', 'Richiamo mancato', 'Grazie per il contatto', 'Offerta fotovoltaico', 'Bonus casa', 'Sopralluogo gratuito', 'Documenti necessari', 'Auguri', 'Riprogrammazione'], i),
        channel: pick(['SMS', 'WhatsApp', 'Email'], i), subject: i % 3 === 2 ? 'Il tuo appuntamento con 3G Trade' : undefined,
        body: 'Buongiorno {nome} {cognome}, le confermiamo l’appuntamento del {data} con {agente}. 3G Trade.',
        applies_rpo: true, cadence_days: i % 4, active: true, outcome_id: i < 3 ? pick(outcomes, i * 2).id : undefined,
      }]);
      await fill('Agents', (i) => {
        const [city, , region] = pick(PLACES, i);
        return [owner(0), {
          name: `${pick(FIRST, i + 2)} ${pick(LAST, i + 7)}`, phone: phone(i + 60), start_city: city, regions: [region],
          zone_id: pick(zones, i), active: true, work_start: '09:00', work_end: '18:00', max_daily_appointments: 3 + (i % 3),
          notes: 'Agente di esempio.',
        }];
      });
      // ogni agente demo ha il suo utente consulente (commerciale), così ha una propria agenda e riceve gli appuntamenti
      const repRole = (await client.query(`SELECT id FROM roles WHERE name = 'Commerciale' LIMIT 1`)).rows[0]?.id as string | undefined;
      if (repRole) {
        const need = (await client.query(`SELECT count(*)::int AS n FROM records WHERE module = 'Agents' AND deleted_at IS NULL AND NOT (data ? 'user_id')`)).rows[0].n as number;
        const free = (await client.query(
          `SELECT u.id, u.first_name, u.last_name FROM users u WHERE u.role_id = $1 AND u.active AND NOT EXISTS (
             SELECT 1 FROM records r WHERE r.module = 'Agents' AND r.deleted_at IS NULL AND r.data->>'user_id' = u.id::text) ORDER BY u.created_at`,
          [repRole],
        )).rows as { id: string; first_name: string; last_name: string }[];
        const hash = await bcrypt.hash(password, 10);
        for (let i = free.length; i < need; i++) {
          const first = pick(FIRST, i + 3), last = pick(LAST, i + 5);
          const email = `consulente${pad(i + 1, 2)}@3gtrade.local`;
          const row = (await client.query(
            `INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role_id) VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT DO NOTHING RETURNING id, first_name, last_name`,
            [tenantId, email, hash, first, last, repRole],
          )).rows[0];
          if (row) free.push(row);
        }
        const orphans = (await client.query(`SELECT id FROM records WHERE module = 'Agents' AND deleted_at IS NULL AND NOT (data ? 'user_id') ORDER BY created_at`)).rows;
        for (let i = 0; i < orphans.length && i < free.length; i++) {
          const u = free[i];
          await client.query(
            `UPDATE records SET data = data || jsonb_build_object('user_id', $2::text, 'name', $3::text), label = $3 WHERE id = $1`,
            [orphans[i].id, u.id, `${u.first_name} ${u.last_name}`],
          );
        }
      }
      const agents = await ids('Agents');
      await fill('CallOperators', (i) => [owner(0), {
        name: `${pick(FIRST, i + 4)} ${pick(LAST, i + 2)}`, user_id: i < users.length ? users[i].id : undefined, badge: `OP${pad(i + 1, 3)}`,
        zone_id: i % 2 ? pick(zones, i) : undefined, enabled: true, can_see_b2b: true, can_see_b2c: true,
        included_regions: i % 4 === 1 ? [pick(PLACES, i)[2]] : [], excluded_sources: i % 5 === 3 ? 'Social' : '',
      }]);
      // chiamate (con lead) e richiami pianificati, così dashboard e riepilogo mostrano dati
      const repliedOutcomes = [
        ['Fissato appuntamento', {}], ['Ha risposto, da richiamare', { callback_at: at(1, 15) }], ['Non risponde', {}],
        ['Non interessato', {}], ['Appuntamento telefonico', {}], ['Non idoneo', { reason: 'Fuori zona' }],
      ] as const;
      await fill('Calls', (i) => {
        const [label, extra] = repliedOutcomes[i % repliedOutcomes.length];
        const o = outcomes.find((x) => x.label === label) ?? outcomes[0];
        const lead = pick(leads, i);
        const isApp = o.data.effect === 'Appuntamento';
        return [owner(i), {
          subject: `Chiamata ${i + 1}`, lead_id: lead, contact_type: i % 3 === 0 ? 'B2B' : 'B2C', outcome_id: o.id, direction: 'Uscita',
          call_start: at(-(i % 4), 9 + (i % 8), (i * 7) % 60), duration_sec: 60 + i * 37,
          ...(isApp ? { agent_id: users[(i + 1) % users.length].id, appointment_at: at(2 + (i % 5), 10 + (i % 6)), product: pick(PRODUCTS, i) } : {}),
          notes: 'Chiamata di esempio.', ...extra,
        }];
      });
      await fill('AgentSlots', (i) => {
        const type = pick(['Appuntamento', 'Appuntamento', 'Trasferta', 'Affiancamento', 'Personale'], i);
        const monday = (new Date().getDay() + 6) % 7; // lunedì di questa settimana: gli impegni cadono nella settimana visibile
        const start = at(-monday + (i % 5), 9 + ((i * 2) % 8));
        return [owner(i), {
          subject: type === 'Appuntamento' ? `Sopralluogo ${pick(LAST, i)}` : type === 'Personale' ? 'Impegno personale' : type, agent_id: pick(agents, i), slot_type: type, start,
          end: new Date(new Date(start).getTime() + 3600000).toISOString(), city: pick(PLACES, i)[0],
          ...(type === 'Affiancamento' ? { pairing_open: i % 2 === 0 } : {}), lead_id: type === 'Appuntamento' ? pick(leads, i) : undefined,
        }];
      });
      // richiami già in agenda per l'operatore (dashboard "da richiamare" / "non rispondono")
      const plannedCalls = (await client.query(`SELECT count(*)::int AS n FROM records WHERE module = 'Activities' AND deleted_at IS NULL AND data->>'activity_type' = 'Chiamata' AND data->>'subject' ~ '^(Richiamare|Non risponde):'`)).rows[0].n as number;
      for (let i = plannedCalls; i < MIN_DEMO_RECORDS; i++) {
        const lead = (await client.query(`SELECT id, label FROM records WHERE id = $1`, [pick(leads, i)])).rows[0];
        await rec('Activities', owner(i), {
          subject: `${i % 2 ? 'Non risponde' : 'Richiamare'}: ${lead.label}`, activity_type: 'Chiamata', status: 'Pianificata', priority: 'Media',
          start: at(0, 9 + (i % 9)), lead_id: lead.id,
        });
      }
    }
    // gli slot dei dati di esempio appartengono al consulente dell'agenda (come quelli presi dal centralino)
    await client.query(
      `UPDATE records s SET owner_id = (a.data->>'user_id')::uuid FROM records a
        WHERE s.module = 'AgentSlots' AND a.module = 'Agents' AND a.id::text = s.data->>'agent_id'
          AND a.data->>'user_id' IS NOT NULL AND s.owner_id <> (a.data->>'user_id')::uuid`,
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return added;
}

/** Elimina i record di esempio (marcati `_sample`) e disattiva i consulenti di prova; i dati reali non si toccano. */
export async function removeSampleData(pool: Pool, tenantId: string): Promise<{ records: number; users: number }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const r = await client.query(`UPDATE records SET deleted_at = now() WHERE deleted_at IS NULL AND data->>'_sample' = 'true'`);
    const u = await client.query(`UPDATE users SET active = false WHERE active AND email ~ '^consulente[0-9]+@3gtrade\\.local$'`);
    await client.query('COMMIT');
    return { records: r.rowCount ?? 0, users: u.rowCount ?? 0 };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
