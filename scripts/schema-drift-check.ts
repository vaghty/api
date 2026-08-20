import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import { entities } from '../src/database/entities';

/**
 * Compares what the entities declare against what the migrated database
 * actually has. Run against a freshly migrated database.
 */
async function main() {
  const ds = new DataSource({
    type: 'postgres',
    url: process.env.DATABASE_URL,
    entities,
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
  });
  await ds.initialize();

  let problems = 0;
  for (const meta of ds.entityMetadatas) {
    const rows: Array<{ column_name: string }> = await ds.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1`,
      [meta.tableName],
    );
    const actual = new Set(rows.map((r) => r.column_name));
    if (actual.size === 0) {
      console.log(`MISSING TABLE  ${meta.tableName}`);
      problems++;
      continue;
    }
    const declared = meta.columns.map((c) => c.databaseName);
    const missing = declared.filter((c) => !actual.has(c));
    if (missing.length) {
      console.log(`${meta.tableName}: missing ${missing.join(', ')}`);
      problems += missing.length;
    }
  }
  console.log(problems === 0 ? 'SCHEMA MATCHES ENTITIES' : `TOTAL DRIFT: ${problems}`);
  await ds.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
