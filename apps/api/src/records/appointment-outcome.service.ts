import { Injectable } from '@nestjs/common';
import { Tx } from '../db/database.service';
import { FieldValidationError } from '../metadata/field-types';
import { SecurityContext } from '../security/security-context';
import { LeadConversionService } from './lead-conversion.service';
import { RecordsService, Row } from './records.service';

export const OUTCOME_NOT_INTERESTED = 'Non interessato';
export const OUTCOME_CALLBACK_CC = 'Da richiamare call center';
export const OUTCOME_CALLBACK_AGENT = 'Da richiamare agente';
export const OUTCOME_DEAL = 'Trattativa in corso';

const addDays = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export interface OutcomeResult {
  outcome: string;
  accountId?: string;
  opportunityId?: string;
  callbackActivityId?: string;
}

/**
 * Esito di un appuntamento (attività "Appuntamento") registrato dal commerciale:
 * - Trattativa in corso → cliente e opportunità, sempre assegnati al commerciale;
 * - Da richiamare (call center o agente) → nessun cliente, richiamo telefonico in agenda alla data indicata,
 *   assegnato al call center (chi aveva preso l'appuntamento) o al commerciale;
 * - Non interessato → l'appuntamento si chiude e il lead risulta non qualificato.
 * Parte solo quando l'esito cambia, quindi un secondo salvataggio non crea doppioni.
 */
@Injectable()
export class AppointmentOutcomeService {
  constructor(
    private readonly records: RecordsService,
    private readonly conversion: LeadConversionService,
  ) {}

  /** Prima del salvataggio: i richiami richiedono la data. */
  async validate(tx: Tx, id: string, patch: Record<string, unknown> | undefined) {
    if (!patch || !('appointment_outcome' in patch || 'callback_date' in patch)) return;
    const row = (await tx.query<Row>(`SELECT data FROM records WHERE id = $1 AND module = 'Activities'`, [id])).rows[0];
    const merged = { ...(row?.data ?? {}), ...patch };
    if ([OUTCOME_CALLBACK_CC, OUTCOME_CALLBACK_AGENT].includes(String(merged.appointment_outcome ?? '')) && !merged.callback_date) {
      throw new FieldValidationError({ callback_date: 'Indica la data prevista del richiamo' });
    }
  }

  async apply(tx: Tx, sec: SecurityContext, id: string, beforeOutcome: unknown): Promise<OutcomeResult | null> {
    const act = (await tx.query<Row>(`SELECT * FROM records WHERE id = $1 AND module = 'Activities' AND deleted_at IS NULL`, [id])).rows[0];
    if (!act) return null;
    const outcome = String(act.data.appointment_outcome ?? '');
    if (!outcome || outcome === beforeOutcome) return null;
    const system: SecurityContext = { ...sec, isAdmin: true, hiddenFields: new Set(), readonlyFields: new Set() };
    const agentId = act.owner_id as string;
    const d = act.data;
    const result: OutcomeResult = { outcome };
    const leadId = typeof d.lead_id === 'string' ? d.lead_id : undefined;
    const lead = leadId ? (await tx.query<Row>(`SELECT * FROM records WHERE id = $1 AND module = 'Leads' AND deleted_at IS NULL`, [leadId])).rows[0] : undefined;

    if (outcome === OUTCOME_DEAL) {
      let accountId = typeof d.account_id === 'string' ? d.account_id : undefined;
      let opportunityId = typeof d.opportunity_id === 'string' ? d.opportunity_id : undefined;
      if (!opportunityId) {
        if (lead && !lead.data.converted_at) {
          const r = await this.conversion.convert(tx, system, leadId!, { ownerId: agentId });
          accountId = r.accountId;
          opportunityId = r.opportunityId ?? undefined;
        } else if (lead?.data.converted_opportunity_id) {
          accountId = (lead.data.converted_account_id as string) ?? accountId;
          opportunityId = lead.data.converted_opportunity_id as string;
        } else if (accountId) {
          const account = (await tx.query<Row>(`SELECT label FROM records WHERE id = $1`, [accountId])).rows[0];
          const opp = await this.records.createFrom(
            tx,
            system,
            'Opportunities',
            {
              name: account?.label ?? d.subject,
              account_id: accountId,
              contact_id: d.contact_id,
              close_date: addDays(30),
              sales_stage: 'Qualificazione',
              description: d.description,
            },
            agentId,
          );
          opportunityId = opp.id;
        }
      }
      const fresh = (await tx.query<Row>(`SELECT * FROM records WHERE id = $1`, [id])).rows[0];
      await this.records.setComputed(tx, system, 'Activities', fresh, {
        status: 'Completata',
        ...(accountId ? { account_id: accountId } : {}),
        ...(opportunityId ? { opportunity_id: opportunityId } : {}),
      });
      result.accountId = accountId;
      result.opportunityId = opportunityId;
    } else if (outcome === OUTCOME_NOT_INTERESTED) {
      await this.records.setComputed(tx, system, 'Activities', act, { status: 'Completata' });
      if (lead && !lead.data.converted_at) await this.records.setComputed(tx, system, 'Leads', lead, { lead_status: 'Non qualificato' });
    } else if (outcome === OUTCOME_CALLBACK_CC || outcome === OUTCOME_CALLBACK_AGENT) {
      const toCallCenter = outcome === OUTCOME_CALLBACK_CC;
      // al call center torna chi aveva preso l'appuntamento (creatore dell'attività), altrimenti resta al commerciale
      const owner = toCallCenter && act.created_by && act.created_by !== agentId ? (act.created_by as string) : agentId;
      const who = String(lead?.label ?? d.subject ?? '').replace(/^Appuntamento:\s*/, '');
      const callback = await this.records.create(tx, system, 'Activities', {
        data: {
          subject: `Richiamare: ${who}`,
          activity_type: 'Chiamata',
          status: 'Pianificata',
          priority: 'Media',
          start: d.callback_date,
          ...(d.lead_id ? { lead_id: d.lead_id } : {}),
          ...(d.account_id ? { account_id: d.account_id } : {}),
          ...(d.contact_id ? { contact_id: d.contact_id } : {}),
          description: [`Esito appuntamento: ${outcome}.`, d.description].filter(Boolean).join('\n'),
        },
        ownerId: owner,
      });
      result.callbackActivityId = callback.id;
      await this.records.setComputed(tx, system, 'Activities', act, { status: 'Completata' });
    }
    return result;
  }
}
