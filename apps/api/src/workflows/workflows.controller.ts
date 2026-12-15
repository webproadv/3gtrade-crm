import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { assertAdmin } from '../admin/admin.service';
import { AuthInfo } from '../auth/auth.types';
import { Auth } from '../auth/decorators';
import { parseBody } from '../common/validation';
import { isUuid } from '../metadata/field-types';
import { RecordsService } from '../records/records.service';
import { ScopeService } from '../security/scope.service';
import { WorkflowBodySchema } from './workflow-config';
import { WorkflowEngine } from './workflow-engine';
import { WorkflowsService } from './workflows.service';

/** Definizione dei workflow: solo amministratori. */
@Controller('workflows')
export class WorkflowsController {
  constructor(
    private readonly scope: ScopeService,
    private readonly workflows: WorkflowsService,
    private readonly engine: WorkflowEngine,
  ) {}

  @Get()
  list(@Auth() auth: AuthInfo, @Query('module') module?: string) {
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.list(tx, module || undefined);
    });
  }

  @Post()
  create(@Auth() auth: AuthInfo, @Body() body: unknown) {
    const b = parseBody(WorkflowBodySchema, body);
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.create(tx, sec, b);
    });
  }

  /** Esegue subito i controlli a tempo (di norma girano ogni pochi minuti). */
  @Post('run-scheduled')
  async runScheduled(@Auth() auth: AuthInfo) {
    await this.scope.run(auth, async (_tx, sec) => assertAdmin(sec));
    return { runs: await this.engine.runScheduled() };
  }

  @Get(':id')
  get(@Auth() auth: AuthInfo, @Param('id') id: string) {
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.get(tx, id);
    });
  }

  @Patch(':id')
  update(@Auth() auth: AuthInfo, @Param('id') id: string, @Body() body: unknown) {
    const b = parseBody(WorkflowBodySchema, body);
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.update(tx, sec, id, b);
    });
  }

  @Delete(':id')
  remove(@Auth() auth: AuthInfo, @Param('id') id: string) {
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.remove(tx, id);
    });
  }

  @Get(':id/runs')
  runs(@Auth() auth: AuthInfo, @Param('id') id: string) {
    return this.scope.run(auth, (tx, sec) => {
      assertAdmin(sec);
      return this.workflows.runs(tx, id);
    });
  }
}

const EmailBody = z.object({
  to: z.string().trim().max(320).default(''),
  subject: z.string().trim().max(300).default(''),
  body: z.string().max(20000).default(''),
});

const presentEmail = (e: any) => ({
  id: e.id,
  to: e.to_address,
  subject: e.subject,
  body: e.body,
  toCustomer: e.to_customer,
  status: e.status,
  error: e.error,
  workflowName: e.workflow_name ?? null,
  createdAt: e.created_at,
  sentAt: e.sent_at,
  sentByName: e.sent_by_name ?? null,
});

/**
 * Sulla scheda: pulsanti dei workflow manuali.
 */
@Controller('records/:module/:id')
export class RecordWorkflowsController {
  constructor(
    private readonly scope: ScopeService,
    private readonly records: RecordsService,
    private readonly engine: WorkflowEngine,
      ) {}

  @Get('workflows')
  manual(@Auth() auth: AuthInfo, @Param('module') module: string, @Param('id') id: string) {
    return this.scope.run(auth, async (tx, sec) => {
      await this.records.get(tx, sec, module, id);
      const r = await tx.query(
        `SELECT id, name, description, trigger FROM workflows
          WHERE active AND module = $1 AND trigger->>'type' = 'manual' ORDER BY lower(name)`,
        [module],
      );
      return r.rows.map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
        buttonLabel: w.trigger.buttonLabel || w.name,
      }));
    });
  }

  @Post('workflows/:wid/run')
  run(@Auth() auth: AuthInfo, @Param('module') module: string, @Param('id') id: string, @Param('wid') wid: string) {
    if (!isUuid(wid)) throw new NotFoundException('Workflow inesistente');
    return this.scope.run(auth, (tx, sec) => this.engine.runManual(tx, sec, module, id, wid));
  }
}
