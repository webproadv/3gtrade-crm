import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { NextFunction, Request, Response } from 'express';
import { existsSync } from 'fs';
import { join, resolve } from 'path';
import { Pool } from 'pg';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { assertRlsEnforced, migrate } from './db/migrator';
import { DEMO_USERS, seedDemo } from './tenants/demo';
import { topUpDemoData } from './tenants/demo-extras';
import { ensureStandardModules, provisionFromEnv } from './tenants/provisioning';

async function prepareDatabase(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await assertRlsEnforced(pool, process.env.NODE_ENV === 'production', (m) => Logger.warn(m, 'Database'));
    if (process.env.MIGRATE_ON_START !== 'false') {
      await migrate(pool, (m) => Logger.log(m, 'Migrations'));
      for (const a of await ensureStandardModules(pool)) Logger.log(`aggiunto ${a}`, 'Metadata');
    }
    // INIT_*: al primo avvio online crea l'azienda reale con il suo amministratore
    const created = await provisionFromEnv(pool, process.env);
    if (created) Logger.log(`creata l'azienda "${created}" con il suo amministratore`, 'Init');
    // SEED_DEMO=true: al primo avvio crea l'azienda dimostrativa "demo"
    if (process.env.SEED_DEMO === 'true') {
      if (await seedDemo(pool, { password: process.env.SEED_PASSWORD })) {
        Logger.log(`creata l'azienda demo: ${DEMO_USERS.map(([e]) => e).join(', ')}`, 'Demo');
      } else {
        // azienda demo già esistente: ogni modulo viene riportato ad almeno 10 record di esempio (senza duplicare)
        const demo = (await pool.query(`SELECT id FROM tenants WHERE slug = 'demo'`)).rows[0];
        if (demo) {
          const n = await topUpDemoData(pool, demo.id);
          if (Object.keys(n).length) Logger.log(`dati di esempio aggiunti: ${JSON.stringify(n)}`, 'Demo');
        }
      }
    }
  } finally {
    await pool.end();
  }
}

async function bootstrap() {
  const config = loadConfig();
  await prepareDatabase(config.databaseUrl);

  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config));
  app.setGlobalPrefix('api');
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(',') ?? true });
  app.enableShutdownHooks();
  // dietro il proxy dell'hosting: IP reale del client (limite ai tentativi di accesso)
  app.set('trust proxy', 1);

  // Se è presente la build dell'interfaccia, la serve dallo stesso processo:
  // un solo indirizzo e una sola porta per tutto il CRM.
  const webDir = resolve(process.env.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist'));
  if (existsSync(join(webDir, 'index.html'))) {
    app.useStaticAssets(webDir, { index: false, maxAge: '1h' });
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(join(webDir, 'index.html'));
    });
    Logger.log(`interfaccia servita da ${webDir}`, 'Bootstrap');
  }

  await app.listen(config.port);
  Logger.log(`CRM in ascolto su http://localhost:${config.port}`, 'Bootstrap');
}

void bootstrap();
