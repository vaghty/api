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
export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities,
  migrations: ['dist/database/migrations/*.js'],
  migrationsTableName: 'migrations',
  namingStrategy: new SnakeNamingStrategy(),
  synchronize: false,
  logging: process.env.NODE_ENV === 'development',
};

export const AppDataSource = new DataSource(dataSourceOptions);
