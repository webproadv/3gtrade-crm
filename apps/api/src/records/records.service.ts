import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Tx } from '../db/database.service';
import { enqueueEvent } from '../events/outbox';
import { checkAgentSlot, checkCall } from '../callcenter/call-rules';
import { assertNotLocked } from '../callcenter/lead-lock';
import {
  FieldDef,
  FieldValidationError,
  computeLabel,
  isUuid,
  normalizeValue,
  resolveDefault,
  validateRecordData,
} from '../metadata/field-types';
import { AUTO_NUMBERS, AutoNumber } from './auto-numbers';
import { OPPORTUNITY_CLOSED, PDA_INACTIVE, beforeSave } from './automations';
import { LINE_DOCUMENTS, formatDocNumber, grandTotal } from './line-documents';
import { checkModuleRules } from './module-rules';
import { MetadataService, ModuleDef } from '../metadata/metadata.service';
import { SecurityContext, can, canAccessRecord } from '../security/security-context';

export interface ListQuery {
  q?: string;
  page?: number;
  pageSize?: number;
  sort?: string;
  dir?: 'asc' | 'desc';
  filter?: Record<string, string>;
  /** campo >= valore (date, date/ora, numeri) */
  after?: Record<string, string>;
  /** campo <= valore (date, date/ora, numeri) */
  before?: Record<string, string>;
  /** uso interno: limite massimo di righe per pagina */
  maxPageSize?: number;
  ownerId?: string;
}

export interface Row {
  id: string;
  module: string;
  label: string;
  owner_id: string;
  data: Record<string, unknown>;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const CORE_SORT: Record<string, string> = {
  label: 'lower(r.label)',
  createdAt: 'r.created_at',
  updatedAt: 'r.updated_at',
};
const NUMERIC = new Set(['integer', 'number', 'currency', 'percent']);
// date e date/ora sono salvate in ISO 8601 (UTC), quindi confrontabili come testo
const RANGE_TYPES = new Set([...NUMERIC, 'date', 'datetime']);

/** Origine dell'opportunità → provenienza della PDA. */
const PDA_SOURCE: Record<string, string> = { 'Sito web': 'Sito web', Passaparola: 'Referenza', Fiera: 'Fiera', Telefonata: 'Call center', Altro: 'Altro' };

@Injectable()
export class RecordsService {
  constructor(private readonly meta: MetadataService) {}

  private async context(tx: Tx, sec: SecurityContext, module: string, action: 'view' | 'create' | 'edit' | 'delete') {
    const mod = await this.meta.getModule(tx, module);
    if (!can(sec, module, action)) throw new ForbiddenException('Permesso negato sul modulo');
    const fields = this.meta.visibleFields(sec, await this.meta.listFields(tx, module));
    return { mod, fields };
  }

  /** Condizione SQL di visibilità dei record per l'utente. */
  visibility(sec: SecurityContext, mod: ModuleDef, params: unknown[], alias = 'r'): string {
    if (sec.isAdmin || mod.sharing !== 'private' || sec.modules[mod.name]?.viewAll) return 'TRUE';
    params.push(sec.visibleOwnerIds);
    return `${alias}.owner_id = ANY($${params.length}::uuid[])`;
  }

  private present(row: Row, fields: FieldDef[]) {
    const data: Record<string, unknown> = {};
    for (const f of fields) if (row.data[f.name] !== undefined) data[f.name] = row.data[f.name];
    return {
      id: row.id,
      module: row.module,
      label: row.label,
      ownerId: row.owner_id,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      data,
    };
  }

  /** Risolve le etichette dei record e degli utenti referenziati. */
  async refs(tx: Tx, rows: Row[], fields: FieldDef[]) {
    const recordIds = new Set<string>();
    const userIds = new Set<string>();
    for (const row of rows) {
      userIds.add(row.owner_id);
      for (const f of fields) {
        const v = row.data[f.name];
        if (typeof v !== 'string') continue;
        if (f.type === 'relation') recordIds.add(v);
        if (f.type === 'user') userIds.add(v);
      }
    }
    const records: Record<string, { label: string; module: string }> = {};
    const users: Record<string, string> = {};
    if (recordIds.size) {
      const r = await tx.query(
        `SELECT id, label, module FROM records WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [[...recordIds]],
      );
      for (const x of r.rows) records[x.id] = { label: x.label, module: x.module };
    }
    if (userIds.size) {
      const r = await tx.query(
        `SELECT id, trim(first_name || ' ' || last_name) AS name FROM users WHERE id = ANY($1::uuid[])`,
        [[...userIds]],
      );
      for (const x of r.rows) users[x.id] = x.name;
    }
    return { records, users };
  }

  async list(tx: Tx, sec: SecurityContext, module: string, query: ListQuery) {
    const { mod, fields } = await this.context(tx, sec, module, 'view');
    const params: unknown[] = [module];
    const where = [`r.module = $1`, `r.deleted_at IS NULL`, this.visibility(sec, mod, params)];

    if (query.q?.trim()) {
      params.push(`%${query.q.trim().toLowerCase()}%`);
      where.push(`lower(r.label) LIKE $${params.length}`);
    }
    if (query.ownerId) {
      if (!isUuid(query.ownerId)) throw new BadRequestException('ownerId non valido');
      params.push(query.ownerId);
      where.push(`r.owner_id = $${params.length}`);
    }
    const byName = new Map(fields.map((f) => [f.name, f]));
    for (const [name, value] of Object.entries(query.filter ?? {})) {
      if (!byName.has(name)) throw new BadRequestException(`Filtro su campo sconosciuto: ${name}`);
      params.push(name, String(value));
      where.push(`r.data->>$${params.length - 1} = $${params.length}`);
    }
    for (const [op, values] of [['>=', query.after], ['<=', query.before]] as const) {
      for (const [name, raw] of Object.entries(values ?? {})) {
        const f = byName.get(name);
        if (!f || !RANGE_TYPES.has(f.type)) throw new BadRequestException(`Intervallo non ammesso sul campo ${name}`);
        const [value, err] = normalizeValue(f, raw);
        if (err || value === null) throw new BadRequestException(`Valore non valido per ${name}: ${err ?? 'vuoto'}`);
        params.push(name, value);
        where.push(
          NUMERIC.has(f.type)
            ? `(r.data->>$${params.length - 1})::numeric ${op} $${params.length}::numeric`
            : `r.data->>$${params.length - 1} ${op} $${params.length}`,
        );
      }
    }

    const whereSql = where.join(' AND ');
    const total = Number(
      (await tx.query(`SELECT count(*) FROM records r WHERE ${whereSql}`, params)).rows[0].count,
    );

    // il parametro dell'ordinamento va aggiunto dopo il count, che non lo usa
    let orderBy = 'r.updated_at';
    if (query.sort) {
      if (CORE_SORT[query.sort]) orderBy = CORE_SORT[query.sort];
      else {
        const f = byName.get(query.sort);
        if (!f) throw new BadRequestException(`Ordinamento su campo sconosciuto: ${query.sort}`);
        params.push(f.name);
        orderBy = NUMERIC.has(f.type) ? `(r.data->>$${params.length})::numeric` : `lower(r.data->>$${params.length})`;
      }
    }
    const dir = query.dir === 'asc' ? 'ASC' : 'DESC';
    const pageSize = Math.min(Math.max(Number(query.pageSize) || 25, 1), query.maxPageSize ?? 200);
    const page = Math.max(Number(query.page) || 1, 1);
    const rows = (
      await tx.query<Row>(
        `SELECT r.* FROM records r WHERE ${whereSql}
          ORDER BY ${orderBy} ${dir} NULLS LAST, r.id
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      )
    ).rows;

    return {
      items: rows.map((r) => this.present(r, fields)),
      total,
      page,
      pageSize,
      refs: await this.refs(tx, rows, fields),
    };
  }

  private async load(tx: Tx, module: string, id: string): Promise<Row> {
    if (!isUuid(id)) throw new NotFoundException('Record inesistente');
    const r = await tx.query<Row>(
      `SELECT * FROM records WHERE id = $1 AND module = $2 AND deleted_at IS NULL`,
      [id, module],
    );
    if (!r.rows[0]) throw new NotFoundException('Record inesistente');
    return r.rows[0];
  }

  async get(tx: Tx, sec: SecurityContext, module: string, id: string) {
    const { mod, fields } = await this.context(tx, sec, module, 'view');
    const row = await this.load(tx, module, id);
    if (!canAccessRecord(sec, mod.sharing, row.owner_id, 'read', mod.name)) throw new ForbiddenException('Record non accessibile');
    const writable = canAccessRecord(sec, mod.sharing, row.owner_id, 'write', mod.name);
    return {
      ...this.present(row, fields),
      refs: await this.refs(tx, [row], fields),
      permissions: {
        edit: writable && can(sec, module, 'edit'),
        delete: writable && can(sec, module, 'delete'),
      },
    };
  }

  /** Verifica che riferimenti a record e utenti esistano nel tenant. */
  private async checkReferences(tx: Tx, fields: FieldDef[], data: Record<string, unknown>) {
    const errors: Record<string, string> = {};
    for (const f of fields) {
      const v = data[f.name];
      if (typeof v !== 'string') continue;
      if (f.type === 'relation') {
        const r = await tx.query(
          `SELECT 1 FROM records WHERE id = $1 AND module = $2 AND deleted_at IS NULL`,
          [v, f.options.module],
        );
        if (!r.rowCount) errors[f.name] = 'record collegato inesistente';
      } else if (f.type === 'user') {
        const r = await tx.query(`SELECT 1 FROM users WHERE id = $1 AND active`, [v]);
        if (!r.rowCount) errors[f.name] = 'utente inesistente';
      }
    }
    if (Object.keys(errors).length) throw new FieldValidationError(errors);
  }

  private checkRules(module: string, data: Record<string, unknown>) {
    const errors = checkModuleRules(module, data);
    if (Object.keys(errors).length) throw new FieldValidationError(errors);
  }

  private async checkOwner(tx: Tx, ownerId: unknown): Promise<string> {
    if (!isUuid(ownerId)) throw new FieldValidationError({ ownerId: 'assegnatario non valido' });
    const r = await tx.query(`SELECT 1 FROM users WHERE id = $1 AND active`, [ownerId]);
    if (!r.rowCount) throw new FieldValidationError({ ownerId: 'assegnatario inesistente' });
    return ownerId;
  }

  private editableSet(fields: (FieldDef & { editable: boolean })[]) {
    return new Set(fields.filter((f) => f.editable).map((f) => f.name));
  }

  async create(tx: Tx, sec: SecurityContext, module: string, body: { data?: Record<string, unknown>; ownerId?: string }) {
    const { mod, fields } = await this.context(tx, sec, module, 'create');
    const editable = this.editableSet(fields);
    // i valori predefiniti dei campi modificabili valgono come se l'utente li avesse indicati
    const input: Record<string, unknown> = { ...body.data };
    for (const f of fields) {
      if (editable.has(f.name) && input[f.name] === undefined && f.options.default !== undefined) {
        input[f.name] = resolveDefault(f.options.default);
      }
    }
    // valida solo i campi visibili: un obbligatorio nascosto all'utente non blocca la creazione
    const data = validateRecordData(fields, input, { isCreate: true, editable });
    for (const k of Object.keys(data)) if (data[k] === null) delete data[k];
    // gli altri campi (nascosti o in sola lettura) ricevono comunque il loro predefinito
    for (const f of await this.meta.listFields(tx, module)) {
      if (data[f.name] !== undefined || f.options.default === undefined) continue;
      const [v, err] = normalizeValue(f, resolveDefault(f.options.default));
      if (!err && v !== null) data[f.name] = v;
    }
    const numbering = AUTO_NUMBERS[module];
    if (numbering) data[numbering.field] = await this.nextNumber(tx, sec, module, numbering);
    const doc = LINE_DOCUMENTS[module];
    if (doc) {
      data[doc.totals.net] = 0;
      data[doc.totals.vat] = 0;
      data[doc.totals.total] = grandTotal(0, 0, data[doc.totals.adjustment]);
    }
    if (module === 'SalesOrders') await this.checkPdaSource(tx, sec, data);
    Object.assign(data, beforeSave(module, data, null));
    this.checkRules(module, data);
    await this.checkReferences(tx, fields, data);
    if (module === 'Calls') await checkCall(tx, data, sec.isAdmin || !!sec.modules.Calls?.viewAll);
    // un lead in chiamata da un altro operatore non si può lavorare
    if (module === 'Calls' && typeof data.lead_id === 'string') await assertNotLocked(tx, data.lead_id, sec.userId);
    if (module === 'AgentSlots') await checkAgentSlot(tx, data, { userId: sec.userId, privileged: sec.isAdmin || !!sec.modules.AgentSlots?.viewAll });
    let ownerId = body.ownerId ? await this.checkOwner(tx, body.ownerId) : sec.userId;
    if (module === 'SalesOrders' && !body.ownerId && typeof data.opportunity_id === 'string') {
      // la PDA resta allo stesso agente dell'opportunità
      const opp = (await tx.query(`SELECT owner_id FROM records WHERE id = $1 AND module = 'Opportunities'`, [data.opportunity_id])).rows[0];
      if (opp) ownerId = opp.owner_id;
    }
    if (module === 'AgentSlots' && !body.ownerId) {
      // lo slot appartiene al consulente dell'agenda: così lo vede (e solo lui, con il centralino) anche se lo ha inserito il centralino
      const au = (await tx.query(`SELECT data->>'user_id' AS u FROM records WHERE id = $1 AND module = 'Agents'`, [data.agent_id])).rows[0]?.u;
      if (au) ownerId = au;
    }
    const label = computeLabel(mod.labelFields, data);

    const row = (
      await tx.query<Row>(
        `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [sec.tenantId, module, label, ownerId, JSON.stringify(data), sec.userId],
      )
    ).rows[0];
    await this.history(tx, sec, row.id, 'create', data);
    if (module === 'Calls') await this.bookCallSlot(tx, sec, row.id, data);
    // registrata la chiamata, il lead torna libero
    if (module === 'Calls' && typeof data.lead_id === 'string') await tx.query(`DELETE FROM lead_locks WHERE lead_id = $1 AND user_id = $2`, [data.lead_id, sec.userId]);
    await enqueueEvent(tx, sec.tenantId, 'record.created', { module, recordId: row.id, userId: sec.userId, data, viaWorkflow: sec.viaWorkflow });
    await this.afterWrite(tx, sec, module, row.id, null, data);
    return this.get(tx, sec, module, row.id);
  }

  /**
   * La PDA nasce solo da un'opportunità Chiusa vinta (l'amministratore può crearla comunque).
   * La provenienza è quella dell'opportunità, riportata dal sistema.
   */
  private async checkPdaSource(tx: Tx, sec: SecurityContext, data: Record<string, unknown>) {
    const oppId = data.opportunity_id;
    const opp =
      typeof oppId === 'string' && isUuid(oppId)
        ? (await tx.query<Row>(`SELECT * FROM records WHERE id = $1 AND module = 'Opportunities' AND deleted_at IS NULL`, [oppId])).rows[0]
        : undefined;
    if (!sec.isAdmin && opp?.data.sales_stage !== 'Chiusa vinta') {
      throw new FieldValidationError({ opportunity_id: "La PDA si crea solo da un'opportunità Chiusa vinta" });
    }
    const src = opp ? PDA_SOURCE[String(opp.data.lead_source ?? '')] : undefined;
    if (src) data.source = src;
  }

  /**
   * Opportunità chiusa vinta con il flag "Crea PDA": crea la PDA collegata (stesso assegnatario),
   * una sola volta, nel momento in cui la condizione diventa vera.
   */
  private async autoCreatePda(
    tx: Tx,
    sec: SecurityContext,
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ) {
    const wins = (d: Record<string, unknown> | null) => d?.sales_stage === 'Chiusa vinta' && d.create_pda === true;
    if (!wins(after) || wins(before) || typeof after.account_id !== 'string') return;
    const exists = (
      await tx.query(`SELECT 1 FROM records WHERE module = 'SalesOrders' AND deleted_at IS NULL AND data->>'opportunity_id' = $1 LIMIT 1`, [id])
    ).rows[0];
    if (exists) return;
    const opp = (await tx.query<Row>(`SELECT * FROM records WHERE id = $1`, [id])).rows[0];
    const data: Record<string, unknown> = {
      subject: `PDA - ${opp.label || after.name || ''}`.trim(),
      account_id: after.account_id,
      opportunity_id: id,
    };
    if (typeof after.contact_id === 'string' && after.contact_id) data.contact_id = after.contact_id;
    if (typeof after.description === 'string' && after.description.trim()) data.agent_notes = after.description.trim();
    // la crea il sistema: non dipende dai permessi di chi chiude l'opportunità
    const system: SecurityContext = { ...sec, isAdmin: true, hiddenFields: new Set(), readonlyFields: new Set() };
    await this.create(tx, system, 'SalesOrders', { data, ownerId: opp.owner_id });
  }

  /**
   * Crea un record partendo da dati copiati da un altro record (es. conversione del lead):
   * tiene solo i campi che l'utente può valorizzare nel modulo di destinazione e i valori non vuoti.
   */
  async createFrom(
    tx: Tx,
    sec: SecurityContext,
    module: string,
    values: Record<string, unknown>,
    ownerId?: string,
  ) {
    const { fields } = await this.context(tx, sec, module, 'create');
    const editable = this.editableSet(fields);
    const data = Object.fromEntries(
      Object.entries(values).filter(([k, v]) => editable.has(k) && v !== undefined && v !== null && v !== ''),
    );
    return this.create(tx, sec, module, { data, ownerId });
  }

  /** Prossimo numero progressivo del record per l'anno in corso (contatore per azienda, modulo e anno). */
  private async nextNumber(tx: Tx, sec: SecurityContext, module: string, numbering: AutoNumber) {
    const year = new Date().getFullYear();
    const r = await tx.query(
      `INSERT INTO record_counters (tenant_id, module, year, last_value) VALUES ($1, $2, $3, 1)
       ON CONFLICT (tenant_id, module, year) DO UPDATE SET last_value = record_counters.last_value + 1
       RETURNING last_value`,
      [sec.tenantId, module, year],
    );
    return formatDocNumber(numbering.prefix, year, r.rows[0].last_value);
  }

  /** Record modificabile dall'utente (permesso sul modulo e visibilità del record), per le righe. */
  async loadWritable(tx: Tx, sec: SecurityContext, module: string, id: string) {
    const { mod } = await this.context(tx, sec, module, 'edit');
    const row = await this.load(tx, module, id);
    if (!canAccessRecord(sec, mod.sharing, row.owner_id, 'write', mod.name)) throw new ForbiddenException('Record non modificabile');
    return { mod, row };
  }

  /** Scrive campi calcolati dal sistema (es. totali delle righe) con storico ed evento. */
  async setComputed(tx: Tx, sec: SecurityContext, module: string, row: Row, values: Record<string, unknown>) {
    const next: Record<string, unknown> = { ...row.data };
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(values)) {
      const before = row.data[k] ?? null;
      if (JSON.stringify(before) === JSON.stringify(v)) continue;
      changes[k] = [before, v];
      next[k] = v;
    }
    if (!Object.keys(changes).length) return;
    await tx.query(`UPDATE records SET data = $2, updated_at = now() WHERE id = $1`, [row.id, JSON.stringify(next)]);
    await this.history(tx, sec, row.id, 'update', changes);
    await enqueueEvent(tx, sec.tenantId, 'record.updated', { module, recordId: row.id, userId: sec.userId, changes, viaWorkflow: sec.viaWorkflow });
    await this.afterWrite(tx, sec, module, row.id, row.data, next);
  }

  /** Chiamata con esito "Appuntamento": slot in agenda del consulente e lead assegnato a lui (stessa transazione della chiamata). */
  private async bookCallSlot(tx: Tx, sec: SecurityContext, callId: string, data: Record<string, unknown>) {
    if (!data.agent_id || !data.appointment_at) return;
    const outcome = (await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'CallOutcomes'`, [data.outcome_id])).rows[0];
    if (outcome?.data?.effect !== 'Appuntamento') return;
    const agent = (
      await tx.query(`SELECT id FROM records WHERE module = 'Agents' AND deleted_at IS NULL AND data->>'user_id' = $1 LIMIT 1`, [data.agent_id])
    ).rows[0];
    if (!agent) return;
    const who = (await tx.query(`SELECT label FROM records WHERE id = $1`, [data.lead_id ?? data.contact_id])).rows[0]?.label ?? 'contatto';
    const start = new Date(String(data.appointment_at));
    const slot = {
      subject: `Appuntamento: ${who}`,
      agent_id: agent.id,
      slot_type: 'Appuntamento',
      start: start.toISOString(),
      end: new Date(start.getTime() + 3600 * 1000).toISOString(),
      ...(data.lead_id ? { lead_id: data.lead_id } : {}),
      call_id: callId,
    };
    const slotRow = (
      await tx.query<Row>(
        `INSERT INTO records (tenant_id, module, label, owner_id, data, created_by) VALUES ($1, 'AgentSlots', $2, $3, $4, $5) RETURNING id`,
        [sec.tenantId, slot.subject, data.agent_id, JSON.stringify(slot), sec.userId],
      )
    ).rows[0];
    await this.history(tx, sec, slotRow.id, 'create', slot);
    if (data.lead_id) {
      const lead = (await tx.query(`SELECT owner_id FROM records WHERE id = $1 AND module = 'Leads'`, [data.lead_id])).rows[0];
      if (lead && lead.owner_id !== data.agent_id) {
        await tx.query(`UPDATE records SET owner_id = $2, updated_at = now() WHERE id = $1`, [data.lead_id, data.agent_id]);
        await this.history(tx, sec, String(data.lead_id), 'update', { ownerId: [lead.owner_id, data.agent_id] });
        await this.cascadeOwner(tx, sec, 'Leads', String(data.lead_id), lead.owner_id, String(data.agent_id));
      }
    }
  }

  /**
   * Tutte le fasi di lavorazione seguono lo stesso agente: quando cambia l'assegnatario di un lead o di un'opportunità,
   * passano a lui anche i record collegati che erano ancora del vecchio assegnatario
   * (attività pianificate, cliente/contatto/opportunità nati dal lead, PDA dell'opportunità).
   */
  private async cascadeOwner(tx: Tx, sec: SecurityContext, module: string, id: string, oldOwner: string, newOwner: string, data?: Record<string, unknown>) {
    if (module !== 'Leads' && module !== 'Opportunities') return;
    const move = async (where: string, params: unknown[]) => {
      const rows = (
        await tx.query<{ id: string; module: string }>(
          `UPDATE records SET owner_id = $1, updated_at = now() WHERE deleted_at IS NULL AND owner_id = $2 AND ${where} RETURNING id, module`,
          [newOwner, oldOwner, ...params],
        )
      ).rows;
      for (const r of rows) await this.history(tx, sec, r.id, 'update', { ownerId: [oldOwner, newOwner] });
      return rows;
    };
    const d = data ?? ((await tx.query(`SELECT data FROM records WHERE id = $1`, [id])).rows[0]?.data as Record<string, unknown>) ?? {};
    if (module === 'Leads') {
      await move(`module = 'Activities' AND data->>'lead_id' = $3 AND data->>'status' = 'Pianificata'`, [id]);
      const linked = ['converted_account_id', 'converted_contact_id', 'converted_opportunity_id'].map((k) => d[k]).filter((v): v is string => typeof v === 'string');
      if (linked.length) {
        await move(`id = ANY($3::uuid[]) AND module IN ('Accounts','Contacts','Opportunities')`, [linked]);
        if (typeof d.converted_opportunity_id === 'string') await this.cascadeOwner(tx, sec, 'Opportunities', d.converted_opportunity_id, oldOwner, newOwner);
      }
    } else {
      await move(`module = 'SalesOrders' AND data->>'opportunity_id' = $3`, [id]);
      await move(`module = 'Activities' AND data->>'opportunity_id' = $3 AND data->>'status' = 'Pianificata'`, [id]);
    }
  }

  /** Regole sugli slot dell'agenda: il centralino gestisce gli appuntamenti, il consulente solo i propri slot personali. */
  private slotActor(sec: SecurityContext) {
    return { userId: sec.userId, privileged: sec.isAdmin || !!sec.modules.AgentSlots?.viewAll };
  }
  private assertSlotEditable(sec: SecurityContext, slotType: unknown) {
    if (sec.isAdmin) return;
    const priv = !!sec.modules.AgentSlots?.viewAll;
    if (slotType === 'Personale' && priv) throw new ForbiddenException('Slot personale del consulente: solo lui può modificarlo o eliminarlo');
    if (slotType !== 'Personale' && !priv) throw new ForbiddenException('Gli appuntamenti sono gestiti dal centralino');
  }

  async update(
    tx: Tx,
    sec: SecurityContext,
    module: string,
    id: string,
    body: { data?: Record<string, unknown>; ownerId?: string },
  ) {
    const { mod, fields } = await this.context(tx, sec, module, 'edit');
    const row = await this.load(tx, module, id);
    if (!canAccessRecord(sec, mod.sharing, row.owner_id, 'write', mod.name)) throw new ForbiddenException('Record non modificabile');

    const patch = validateRecordData(fields, body.data ?? {}, { isCreate: false, editable: this.editableSet(fields) });
    await this.checkReferences(tx, fields, patch);
    const next: Record<string, unknown> = { ...row.data };
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [k, v] of Object.entries(patch)) {
      const before = row.data[k] ?? null;
      if (JSON.stringify(before) === JSON.stringify(v)) continue;
      changes[k] = [before, v];
      if (v === null) delete next[k];
      else next[k] = v;
    }
    const doc = LINE_DOCUMENTS[module];
    if (doc && doc.totals.adjustment in changes) {
      const t = doc.totals;
      const total = grandTotal(Number(next[t.net] ?? 0), Number(next[t.vat] ?? 0), next[t.adjustment]);
      if (total !== (row.data[t.total] ?? null)) changes[t.total] = [row.data[t.total] ?? null, total];
      next[t.total] = total;
    }
    for (const [k, v] of Object.entries(beforeSave(module, next, row.data))) {
      if (JSON.stringify(next[k] ?? null) === JSON.stringify(v)) continue;
      changes[k] = [row.data[k] ?? null, v];
      next[k] = v;
    }
    this.checkRules(module, next);
    if (module === 'AgentSlots') {
      this.assertSlotEditable(sec, row.data.slot_type);
      if (['start', 'end', 'agent_id', 'slot_type', 'lead_id'].some((k) => k in changes)) await checkAgentSlot(tx, { ...next, exception_reason: body.data?.exception_reason }, this.slotActor(sec), id);
    }
    if (module === 'Calls' && ['outcome_id', 'agent_id', 'appointment_at', 'callback_at', 'lead_id', 'contact_id'].some((k) => k in changes)) {
      throw new FieldValidationError({ outcome_id: 'esito, data e agente di una chiamata registrata non si modificano: registra una nuova chiamata o sposta lo slot in agenda' });
    }
    let ownerId = row.owner_id;
    if (body.ownerId && body.ownerId !== row.owner_id) {
      ownerId = await this.checkOwner(tx, body.ownerId);
      changes.ownerId = [row.owner_id, ownerId];
    }
    if (!Object.keys(changes).length) return this.get(tx, sec, module, id);

    await tx.query(
      `UPDATE records SET data = $2, label = $3, owner_id = $4, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(next), computeLabel(mod.labelFields, next), ownerId],
    );
    await this.history(tx, sec, id, 'update', changes);
    await enqueueEvent(tx, sec.tenantId, 'record.updated', { module, recordId: id, userId: sec.userId, changes, viaWorkflow: sec.viaWorkflow });
    await this.afterWrite(tx, sec, module, id, row.data, next);
    if (ownerId !== row.owner_id) await this.cascadeOwner(tx, sec, module, id, row.owner_id, ownerId, next);
    return this.get(tx, sec, module, id);
  }

  async remove(tx: Tx, sec: SecurityContext, module: string, id: string) {
    const { mod } = await this.context(tx, sec, module, 'delete');
    const row = await this.load(tx, module, id);
    if (!canAccessRecord(sec, mod.sharing, row.owner_id, 'write', mod.name)) throw new ForbiddenException('Record non eliminabile');
    if (module === 'AgentSlots') this.assertSlotEditable(sec, row.data.slot_type);
    await tx.query(`UPDATE records SET deleted_at = now() WHERE id = $1`, [id]);
    if (module === 'Calls') {
      // l'appuntamento preso con questa chiamata torna libero in agenda
      await tx.query(`UPDATE records SET deleted_at = now() WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'call_id' = $1`, [id]);
    }
    await this.history(tx, sec, id, 'delete', {});
    await enqueueEvent(tx, sec.tenantId, 'record.deleted', { module, recordId: id, userId: sec.userId, viaWorkflow: sec.viaWorkflow });
    await this.afterWrite(tx, sec, module, id, row.data, null);
    return { ok: true };
  }

  /**
   * Automatismi dopo il salvataggio (eseguiti dal sistema, nella stessa transazione):
   * - una PDA che ne sostituisce un'altra porta quella vecchia allo stato "Sostituita";
   * - PDA e opportunità aggiornano le statistiche del cliente collegato.
   */
  private async afterWrite(
    tx: Tx,
    sec: SecurityContext,
    module: string,
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ) {
    if (module !== 'SalesOrders' && module !== 'Opportunities') return;
    if (module === 'Opportunities' && after) await this.autoCreatePda(tx, sec, id, before, after);
    const accounts = new Set<string>();
    for (const d of [before, after]) if (d && typeof d.account_id === 'string') accounts.add(d.account_id);

    const replaced = after?.replaces_pda_id;
    if (
      module === 'SalesOrders' &&
      typeof replaced === 'string' &&
      replaced !== before?.replaces_pda_id &&
      replaced !== id
    ) {
      const old = (
        await tx.query<Row>(`SELECT * FROM records WHERE id = $1 AND module = 'SalesOrders' AND deleted_at IS NULL`, [
          replaced,
        ])
      ).rows[0];
      if (old && old.data.status !== 'Sostituita') {
        await this.setComputed(tx, sec, 'SalesOrders', old, { status: 'Sostituita' });
      }
    }
    for (const accountId of accounts) await this.refreshAccountStats(tx, sec, accountId);
  }

  /** Statistiche del cliente (come il blocco "Statistici" di vtenext), ricalcolate dal sistema. */
  private async refreshAccountStats(tx: Tx, sec: SecurityContext, accountId: string) {
    const account = (
      await tx.query<Row>(`SELECT * FROM records WHERE id = $1 AND module = 'Accounts' AND deleted_at IS NULL`, [
        accountId,
      ])
    ).rows[0];
    if (!account) return;
    const fields = new Set((await this.meta.listFields(tx, 'Accounts')).map((f) => f.name));
    if (!fields.has('pda_active_count')) return;
    const s = (
      await tx.query(
        `SELECT
           count(*) FILTER (WHERE r.module = 'SalesOrders' AND NOT (coalesce(r.data->>'status', '') = ANY($2))) AS pda_active,
           sum((r.data->>'grand_total')::numeric) FILTER (WHERE r.module = 'SalesOrders' AND NOT (coalesce(r.data->>'status', '') = ANY($2))) AS pda_total,
           max(r.data->>'order_date') FILTER (WHERE r.module = 'SalesOrders') AS last_pda,
           count(*) FILTER (WHERE r.module = 'Opportunities' AND NOT (coalesce(r.data->>'sales_stage', '') = ANY($3))) AS opp_open
         FROM records r
        WHERE r.module IN ('SalesOrders', 'Opportunities') AND r.deleted_at IS NULL AND r.data->>'account_id' = $1`,
        [accountId, PDA_INACTIVE, OPPORTUNITY_CLOSED],
      )
    ).rows[0];
    await this.setComputed(tx, sec, 'Accounts', account, {
      pda_active_count: Number(s.pda_active),
      pda_active_total: s.pda_total === null ? 0 : Number(s.pda_total),
      last_pda_date: s.last_pda ?? null,
      open_opportunities_count: Number(s.opp_open),
    });
  }

  /** Liste correlate: record di altri moduli che puntano a questo tramite un campo relazione. */
  async related(tx: Tx, sec: SecurityContext, module: string, id: string) {
    await this.get(tx, sec, module, id); // verifica accesso
    const allFields = await this.meta.listFields(tx);
    const relFields = allFields.filter((f) => f.type === 'relation' && f.options.module === module);
    const out = [];
    for (const rf of relFields) {
      if (!can(sec, rf.module, 'view') || sec.hiddenFields.has(rf.id)) continue;
      const res = await this.list(tx, sec, rf.module, { filter: { [rf.name]: id }, pageSize: 50 });
      const mod = await this.meta.getModule(tx, rf.module);
      out.push({ module: rf.module, label: mod.label, field: rf.name, fieldLabel: rf.label, ...res });
    }
    return out;
  }

  async historyOf(tx: Tx, sec: SecurityContext, module: string, id: string) {
    await this.get(tx, sec, module, id); // verifica accesso
    const r = await tx.query(
      `SELECT h.id, h.action, h.changes, h.created_at, trim(u.first_name || ' ' || u.last_name) AS user_name
         FROM record_history h LEFT JOIN users u ON u.id = h.user_id
        WHERE h.record_id = $1 ORDER BY h.created_at DESC, h.id DESC LIMIT 100`,
      [id],
    );
    const { fields } = await this.context(tx, sec, module, 'view');
    const fieldNames = new Set(fields.map((f) => f.name).concat('ownerId'));
    return r.rows.map((h) => ({
      id: h.id,
      action: h.action,
      userName: h.user_name,
      createdAt: h.created_at,
      changes: Object.fromEntries(Object.entries(h.changes ?? {}).filter(([k]) => fieldNames.has(k))),
    }));
  }

  private async history(tx: Tx, sec: SecurityContext, recordId: string, action: string, changes: object) {
    await tx.query(
      `INSERT INTO record_history (tenant_id, record_id, user_id, action, changes) VALUES ($1, $2, $3, $4, $5)`,
      [sec.tenantId, recordId, sec.userId, action, JSON.stringify(changes)],
    );
  }
}
