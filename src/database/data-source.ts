import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import { entities } from './entities';

/**
 * Single source of truth for how the app AND the TypeORM CLI connect to
 * Postgres. Used by app.module.ts (spread into forRootAsync) and by the
 * migration scripts (-d dist/database/data-source.js).
 *
 * - SnakeNamingStrategy: entity properties are camelCase in TS, snake_case in
 *   SQL. Every raw SQL string in @Check()/migrations assumes this mapping.
 * - synchronize is ALWAYS false: migrations are the only way schema changes.
 */
const int = (value: string | undefined, fallback: number): number => {
  const parsed = parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities,
  migrations: ['dist/database/migrations/*.js'],
  migrationsTableName: 'migrations',
  namingStrategy: new SnakeNamingStrategy(),
  synchronize: false,
  logging: process.env.NODE_ENV === 'development',

  /**
   * Pool sizing and timeouts. None of this was configured, so `node-postgres`
   * used its default of **10** connections shared across every HTTP request,
   * all eight BullMQ processors and the crons — with no timeout of any kind.
   *
   * That combination is what turns a slow endpoint into an outage. The
   * `next-available` scan issues ~185 sequential queries per request
   * (measured; doc 04 P1), so a handful of concurrent calls monopolise the
   * pool and everything behind them — including payment callbacks — waits
   * forever, because without `connectionTimeoutMillis` exhaustion presents as
   * a hang rather than an error.
   *
   * `idle_in_transaction_session_timeout` is safe to enforce precisely because
   * the codebase already forbids external calls inside a transaction: the
   * transactional-outbox pattern (SettlementRequest / VandarSettlement /
   * RefundRequest carrying a `pending` status) exists so that nothing which
   * can time out ever holds a row lock.
   *
   * See docs/mvp/04-technical-debt-and-hardening.md P4.
   */
  extra: {
    max: int(process.env.DB_POOL_MAX, 20),
    // Fail fast when the pool is drained instead of queueing indefinitely.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // A query taking longer than this in this application is a bug. Killing it
    // returns the connection to the pool rather than leaking it.
    statement_timeout: int(process.env.DB_STATEMENT_TIMEOUT_MS, 10_000),
    idle_in_transaction_session_timeout: int(
      process.env.DB_IDLE_IN_TXN_TIMEOUT_MS,
      15_000,
    ),
    // Names the connection in pg_stat_activity, so a saturated pool can be
    // attributed to this service rather than guessed at.
    application_name: 'vaghty-api',
  },
};

export const AppDataSource = new DataSource(dataSourceOptions);
