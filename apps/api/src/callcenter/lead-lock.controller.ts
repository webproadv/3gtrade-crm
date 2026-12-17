import { ConflictException, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { AuthInfo } from '../auth/auth.types';
import { Auth } from '../auth/decorators';
import { ScopeService } from '../security/scope.service';
import { RecordsService } from '../records/records.service';
import { LOCK_SECONDS, foreignLock } from './lead-lock';

/** Lead in chiamata: prende o rinnova il blocco, lo rilascia, elenca i blocchi attivi (per la dashboard). */
@Controller('callcenter/lead-locks')
export class LeadLockController {
  constructor(
    private readonly scope: ScopeService,
    private readonly records: RecordsService,
  ) {}

  @Get()
  list(@Auth() auth: AuthInfo) {
    return this.scope.run(auth, async (tx) => {
      const r = await tx.query(
        `SELECT l.lead_id AS "leadId", l.user_id AS "userId",
                coalesce(nullif(trim(coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')), ''), u.email) AS "userName"
           FROM lead_locks l JOIN users u ON u.id = l.user_id
          WHERE l.locked_at > now() - make_interval(secs => $1)`,
        [LOCK_SECONDS],
      );
      return r.rows;
    });
  }

  @Post(':id')
  lock(@Auth() auth: AuthInfo, @Param('id') id: string) {
    return this.scope.run(auth, async (tx, sec) => {
      await this.records.get(tx, sec, 'Leads', id); // il lead deve esistere ed essere accessibile
      const other = await foreignLock(tx, id, sec.userId);
      if (other) throw new ConflictException(`Lead già in chiamata da ${other.userName}`);
      await tx.query(
        `INSERT INTO lead_locks (tenant_id, lead_id, user_id, locked_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (tenant_id, lead_id) DO UPDATE SET user_id = EXCLUDED.user_id, locked_at = now()`,
        [sec.tenantId, id, sec.userId],
      );
      return { ok: true };
    });
  }

  @Delete(':id')
  unlock(@Auth() auth: AuthInfo, @Param('id') id: string) {
    return this.scope.run(auth, async (tx, sec) => {
      await tx.query(`DELETE FROM lead_locks WHERE lead_id = $1 AND (user_id = $2 OR $3::boolean)`, [id, sec.userId, sec.isAdmin]);
      return { ok: true };
    });
  }
}
