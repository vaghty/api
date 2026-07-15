import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { entities } from '../../src/database/entities';
import { InitialSchema1783387893601 } from '../../src/database/migrations/1783387893601-InitialSchema';
import { AddExclusionConstraints1783387953601 } from '../../src/database/migrations/1783387953601-AddExclusionConstraints';
import { AddDisputeResolutionNote1783388013601 } from '../../src/database/migrations/1783388013601-AddDisputeResolutionNote';

/**
 * One shared testcontainers bootstrap for every integration/e2e spec that
 * needs a real Postgres + Redis (docs/roadmap.md §H: "all against
 * testcontainers Postgres + Redis"). Before this file, every spec hand-rolled
 * its own Postgres container and none provisioned Redis at all — fine for
 * DB-only constraint specs, but not for anything that exercises the real
 * BullMQ queues (hold expiry, reminders, outcome-default) or the Redis slot
 * lock, which Phase 17's integration/e2e specs need to do for real.
 *
 * Migrations are imported directly as TS classes (not glob-matched
 * dist/*.js), so specs never depend on a prior `yarn build`.
 */
export interface TestInfra {
  postgres: StartedPostgreSqlContainer;
  redis: StartedRedisContainer;
  postgresUrl: string;
  redisUrl: string;
}

export async function startTestInfra(): Promise<TestInfra> {
  // Sequential, deliberately NOT Promise.all: starting both containers
  // concurrently races on testcontainers' shared Ryuk-reaper handshake and
  // reliably deadlocks (observed directly — Ryuk connects, then neither
  // container's own start() ever resolves). Sequential costs a few extra
  // seconds; concurrent costs the whole test run hanging forever.
  const postgres = await new PostgreSqlContainer('postgres:16-alpine').start();
  const redis = await new RedisContainer('redis:7-alpine').start();

  const postgresUrl = postgres.getConnectionUri();
  const migrationDataSource = new DataSource({
    type: 'postgres',
    url: postgresUrl,
    entities,
    migrations: [
      InitialSchema1783387893601,
      AddExclusionConstraints1783387953601,
      AddDisputeResolutionNote1783388013601,
    ],
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
  });
  await migrationDataSource.initialize();
  await migrationDataSource.runMigrations();
  await migrationDataSource.destroy();

  return {
    postgres,
    redis,
    postgresUrl,
    redisUrl: redis.getConnectionUrl(),
  };
}

export async function stopTestInfra(infra: TestInfra): Promise<void> {
  await Promise.all([infra.postgres.stop(), infra.redis.stop()]);
}
