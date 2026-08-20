import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { VersioningType } from '@nestjs/common';
import { I18nValidationPipe } from 'nestjs-i18n';
import { DataSource } from 'typeorm';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppModule } from '../../src/app.module';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { TestInfra } from './containers';

/**
 * Boots the REAL AppModule (every real module/provider, including QueueModule
 * against a real Redis) wired to a testcontainers Postgres+Redis pair,
 * mirroring main.ts's request-pipeline setup exactly (global prefix,
 * multipart/static, I18nValidationPipe, AllExceptionsFilter, URI versioning)
 * so route behavior in tests matches production. SMS/payment stay on their
 * `mock` adapters — that's the config default (.env.example), not a
 * test-only override, so the real DI graph is exercised end to end.
 *
 * `truncateAll()` gives every integration/e2e spec real per-test isolation
 * (docs/roadmap.md §H: "per-test truncation") instead of the
 * incrementing-counter workaround earlier specs used to dodge collisions —
 * that workaround doesn't scale to a multi-step journey spec with many
 * interdependent rows.
 */
export interface TestApp {
  app: NestFastifyApplication;
  dataSource: DataSource;
  uploadDir: string;
  truncateAll(): Promise<void>;
  close(): Promise<void>;
}

const savedEnv: Record<string, string | undefined> = {};

function overrideEnv(vars: Record<string, string>): void {
  for (const [key, value] of Object.entries(vars)) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    process.env[key] = value;
  }
}

function restoreEnv(): void {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

export interface TestAppOptions {
  /** Per-suite env overrides layered on top of the shared test defaults below (e.g. a short HOLD_TTL_SECONDS). */
  env?: Record<string, string>;
  /**
   * Replace a provider in the real DI graph — for the handful of
   * collaborators a test genuinely cannot exercise, like a payment gateway
   * that would move real money. Everything else stays real.
   */
  overrideProviders?: Array<{ token: unknown; useValue: unknown }>;
}

export async function createTestApp(
  infra: TestInfra,
  options: TestAppOptions = {},
): Promise<TestApp> {
  const uploadDir = mkdtempSync(join(tmpdir(), 'vaghty-test-uploads-'));

  overrideEnv({
    DATABASE_URL: infra.postgresUrl,
    REDIS_URL: infra.redisUrl,
    JWT_ACCESS_SECRET: 'test-access-secret-not-real-0123456789',
    JWT_REFRESH_SECRET: 'test-refresh-secret-not-real-0123456789',
    OTP_PEPPER: 'test-otp-pepper-not-real-0123456789',
    NODE_ENV: 'test',
    UPLOAD_DIR: uploadDir,
    SMS_PROVIDER: 'mock',
    PAYMENT_PROVIDER: 'mock',
    // On by default here, unlike production: an integration harness exists to
    // exercise the real booking-and-money path, and with payments disabled
    // every non-free hold is refused with 503 before the flow even starts.
    // A spec that wants the disabled behaviour overrides this explicitly.
    PAYMENTS_ENABLED: 'true',
    // Cron string still needs to parse even though no test waits for the
    // repeatable payout job to fire on its own schedule.
    PAYOUT_CRON: '0 3 1,15 * *',
    ...options.env,
  });

  const builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of options.overrideProviders ?? []) {
    builder.overrideProvider(override.token).useValue(override.useValue);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );

  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    throwFileSizeLimit: false,
  });
  await app.register(fastifyStatic, {
    root: uploadDir,
    prefix: '/uploads/',
    decorateReply: false,
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new I18nValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  await app.init();
  // Bind a real ephemeral port up front rather than leaving supertest to
  // implicitly .listen() on the first request: under real concurrency
  // (the 20-parallel-holds race spec), many simultaneous first requests
  // against a not-yet-listening server race on that implicit listen() and
  // several sockets get ECONNRESET — observed directly. Listening once,
  // here, before any test fires a request, avoids the race entirely.
  await app.listen(0);

  const dataSource = moduleRef.get(DataSource);

  /**
   * TRUNCATE every app table except `migrations` (which must survive so the
   * schema stays intact). RESTART IDENTITY + CASCADE keeps FK ordering a
   * non-issue and resets any serial sequences between tests.
   */
  async function truncateAll(): Promise<void> {
    const tables: Array<{ tablename: string }> = await dataSource.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename != 'migrations'`,
    );
    if (tables.length === 0) return;
    const names = tables.map((t) => `"${t.tablename}"`).join(', ');
    await dataSource.query(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`);
  }

  async function close(): Promise<void> {
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
    restoreEnv();
  }

  return { app, dataSource, uploadDir, truncateAll, close };
}
