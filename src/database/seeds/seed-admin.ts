import 'reflect-metadata';
import { AppDataSource } from '../data-source';
import { Admin } from '../../modules/admin/entities/admin.entity';

/**
 * Standalone script (run via `yarn seed:admin`) — bypasses Nest DI entirely
 * and talks to Postgres through the same AppDataSource the migration CLI
 * uses. Doubles as a smoke test that data-source.ts works outside the Nest
 * bootstrap path.
 *
 * Idempotent by construction: looks up by phone before inserting, so running
 * this on every deploy never creates a second admin row for the same phone.
 */
async function seedAdmin(): Promise<void> {
  const phone = process.env.ADMIN_SEED_PHONE ?? '+989000000000';
  const name = process.env.ADMIN_SEED_NAME ?? 'Uranium Admin';

  await AppDataSource.initialize();

  try {
    const repo = AppDataSource.getRepository(Admin);
    const existing = await repo.findOne({ where: { phone } });

    if (existing) {
      console.log(
        `[seed:admin] already exists — phone=${phone} id=${existing.id}`,
      );
      return;
    }

    const admin = await repo.save(repo.create({ phone, name, active: true }));
    console.log(`[seed:admin] created — phone=${phone} id=${admin.id}`);
  } finally {
    await AppDataSource.destroy();
  }
}

seedAdmin()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('[seed:admin] failed:', error);
    process.exit(1);
  });
