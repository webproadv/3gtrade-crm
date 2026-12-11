import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { DatabaseService, Tx } from '../db/database.service';
import { MailerService } from '../workflows/mailer.service';

const MAX_ATTEMPTS = 3;
const WINDOW_HOURS = 4; // se il server era spento alle 19, recupera fino alle 23

type SlotRow = { start: string; end: string; subject: string; city: string; notes: string; lead: string; phone: string; lead_city: string };

const rome = (iso: string) =>
  new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });

/** Ogni sera invia a ogni agente la mail con gli appuntamenti del giorno dopo e il link al calendario. */
@Injectable()
export class AgentDigestService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('AgentDigest');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly mailer: MailerService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.workerEnabled || this.config.digestHour < 0) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.run();
    } catch (err) {
      this.logger.error(`riepilogo agenti fallito: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Invia i riepiloghi dovuti (se è l'ora giusta). Restituisce quante mail sono partite. */
  async run(now = new Date()): Promise<number> {
    if (!this.mailer.configured || this.config.digestHour < 0) return 0;
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Rome' }).format(now),
    ) % 24;
    if (hour < this.config.digestHour || hour >= this.config.digestHour + WINDOW_HOURS) return 0;
    const tenants = (await this.db.query<{ id: string }>(`SELECT id FROM tenants`)).rows;
    let sent = 0;
    for (const t of tenants) sent += await this.db.withTenant(t.id, (tx) => this.runTenant(tx, t.id, now));
    return sent;
  }

  private async runTenant(tx: Tx, tenantId: string, now: Date): Promise<number> {
    const day = (
      await tx.query<{ d: string }>(`SELECT ((($1::timestamptz) AT TIME ZONE 'Europe/Rome')::date + 1)::text AS d`, [now.toISOString()])
    ).rows[0].d;
    const agents = (
      await tx.query<{ id: string; label: string; email: string }>(
        `SELECT a.id, a.label, u.email
           FROM records a JOIN users u ON u.id::text = a.data->>'user_id' AND u.active
          WHERE a.module = 'Agents' AND a.deleted_at IS NULL AND coalesce((a.data->>'active')::boolean, true)
            AND NOT EXISTS (SELECT 1 FROM agent_digest_log g WHERE g.agent_id = a.id AND g.for_date = $1::date
                             AND (g.status IN ('sent','skipped') OR g.attempts >= $2))`,
        [day, MAX_ATTEMPTS],
      )
    ).rows;
    let sent = 0;
    for (const a of agents) {
      const slots = (
        await tx.query<SlotRow>(
          `SELECT s.data->>'start' AS start, s.data->>'end' AS end, s.data->>'subject' AS subject,
                  coalesce(s.data->>'city','') AS city, coalesce(s.data->>'notes','') AS notes,
                  coalesce(l.label,'') AS lead, coalesce(nullif(l.data->>'mobile',''), l.data->>'phone', '') AS phone,
                  coalesce(l.data->>'lead_city','') AS lead_city
             FROM records s LEFT JOIN records l ON l.id::text = s.data->>'lead_id' AND l.deleted_at IS NULL
            WHERE s.module = 'AgentSlots' AND s.deleted_at IS NULL AND s.data->>'agent_id' = $1::text
              AND s.data->>'slot_type' = 'Appuntamento'
              AND ((s.data->>'start')::timestamptz AT TIME ZONE 'Europe/Rome')::date = $2::date
            ORDER BY (s.data->>'start')::timestamptz`,
          [a.id, day],
        )
      ).rows;
      if (!slots.length) {
        await this.log(tx, tenantId, a.id, day, 'skipped', 0);
        continue;
      }
      try {
        await this.mailer.send(a.email, this.subject(day, slots.length), this.body(a.label, day, slots));
        await this.log(tx, tenantId, a.id, day, 'sent', 1);
        sent++;
      } catch (err) {
        this.logger.warn(`riepilogo a ${a.email}: ${(err as Error).message}`);
        await this.log(tx, tenantId, a.id, day, 'failed', 1, (err as Error).message);
      }
    }
    return sent;
  }

  private subject(day: string, n: number) {
    return `Appuntamenti di ${this.longDay(day)}: ${n}`;
  }

  private longDay(day: string) {
    return new Date(`${day}T12:00:00Z`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Rome' });
  }

  private body(name: string, day: string, slots: SlotRow[]) {
    const lines = slots.map((s) => {
      const where = [s.city || s.lead_city].filter(Boolean).join('');
      const parts = [`${rome(s.start)}-${rome(s.end)}  ${s.lead || s.subject}`];
      if (where) parts.push(`   Luogo: ${where}`);
      if (s.phone) parts.push(`   Telefono: ${s.phone}`);
      if (s.notes) parts.push(`   Note: ${s.notes.replace(/\s+/g, ' ').slice(0, 300)}`);
      return parts.join('\n');
    });
    return [
      `Ciao ${name},`,
      '',
      `domani, ${this.longDay(day)}, hai ${slots.length} ${slots.length === 1 ? 'appuntamento' : 'appuntamenti'}:`,
      '',
      lines.join('\n\n'),
      '',
      `Apri il calendario: ${this.config.publicUrl}/agenti/calendario`,
      '',
      '— 3G Trade CRM (messaggio automatico)',
    ].join('\n');
  }

  private async log(tx: Tx, tenant: string, agentId: string, day: string, status: string, attempt: number, error?: string) {
    await tx.query(
      `INSERT INTO agent_digest_log (tenant_id, agent_id, for_date, status, attempts, error, sent_at)
       VALUES ($1, $2, $3::date, $4, $5, $6, CASE WHEN $4 = 'sent' THEN now() END)
       ON CONFLICT (tenant_id, agent_id, for_date) DO UPDATE
         SET status = EXCLUDED.status, attempts = agent_digest_log.attempts + $5, error = EXCLUDED.error, sent_at = EXCLUDED.sent_at`,
      [tenant, agentId, day, status, attempt, error ?? null],
    );
  }
}
