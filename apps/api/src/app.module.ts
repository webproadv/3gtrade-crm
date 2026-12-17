import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AdminController, UsersController } from './admin/admin.controller';
import { AdminService } from './admin/admin.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { ErrorsFilter } from './common/errors.filter';
import { HealthController } from './common/health.controller';
import { APP_CONFIG, AppConfig } from './config';
import { DbModule } from './db/db.module';
import { EVENT_HANDLERS, LoggingHandler } from './events/event-handlers';
import { CallOutcomeHandler } from './callcenter/call-outcome.handler';
import { OutboxWorker } from './events/outbox.worker';
import { MetadataController } from './metadata/metadata.controller';
import { MetadataService } from './metadata/metadata.service';
import { CalendarController } from './records/calendar.controller';
import { CommentsController } from './records/comments.controller';
import { AppointmentOutcomeService } from './records/appointment-outcome.service';
import { LeadConversionService } from './records/lead-conversion.service';
import { LeadsController } from './records/leads.controller';
import { LeadLockController } from './callcenter/lead-lock.controller';
import { LeadListsController } from './callcenter/lead-lists.controller';
import { LinesController } from './records/lines.controller';
import { LinesService } from './records/lines.service';
import { RecordsController } from './records/records.controller';
import { RecordsService } from './records/records.service';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';
import { ScopeService } from './security/scope.service';
import { SecurityService } from './security/security.service';
import { ListViewsController } from './views/list-views.controller';
import { ListViewsService } from './views/list-views.service';
import { MailerService } from './workflows/mailer.service';
import { AgentDigestService } from './callcenter/agent-digest.service';
import { WorkflowEngine } from './workflows/workflow-engine';
import { WorkflowHandler, WorkflowScheduler } from './workflows/workflow-runtime';
import { RecordWorkflowsController, WorkflowsController } from './workflows/workflows.controller';
import { WorkflowsService } from './workflows/workflows.service';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        { module: ConfigHolder, global: true, providers: [{ provide: APP_CONFIG, useValue: config }], exports: [APP_CONFIG] },
        DbModule,
        JwtModule.register({ secret: config.jwtSecret, signOptions: { expiresIn: config.jwtExpiresIn } }),
      ],
      controllers: [
        HealthController,
        AuthController,
        MetadataController,
        RecordsController,
        CalendarController,
        LinesController,
        LeadsController,
        LeadListsController,
        LeadLockController,
        CommentsController,
        ReportsController,
        ListViewsController,
        WorkflowsController,
        RecordWorkflowsController,
        AdminController,
        UsersController,
      ],
      providers: [
        AuthService,
        SecurityService,
        ScopeService,
        MetadataService,
        RecordsService,
        LinesService,
        LeadConversionService,
        AppointmentOutcomeService,
        ReportsService,
        ListViewsService,
        AdminService,
        MailerService,
        WorkflowsService,
        WorkflowEngine,
        WorkflowScheduler,
        AgentDigestService,
        LoggingHandler,
        CallOutcomeHandler,
        WorkflowHandler,
        {
          provide: EVENT_HANDLERS,
          useFactory: (log: LoggingHandler, call: CallOutcomeHandler, wf: WorkflowHandler) => [log, call, wf],
          inject: [LoggingHandler, CallOutcomeHandler, WorkflowHandler],
        },
        OutboxWorker,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ErrorsFilter },
      ],
    };
  }
}

@Module({})
class ConfigHolder {}
