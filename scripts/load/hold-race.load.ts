/**
 * Load/concurrency script (docs/roadmap.md §H): fires 50 simultaneous holds
 * at the identical slot against a REAL running server (docker compose, not
 * testcontainers) — the Jest race spec proves this against an in-process
 * app; this script proves the same guarantee holds over a real network
 * stack (real sockets, a real reverse-proxy-free Fastify listener) under
 * load. Exactly one request must succeed; every other must be a graceful
 * 409, never a 500.
 *
 * Usage: `docker compose up -d` then, from backend/:
 *   yarn ts-node scripts/load/hold-race.load.ts
 */
import { DateTime } from 'luxon';
import { connect, seedApprovedProvider, seedClients, seedFullWeekWorkingHours, seedService } from './db';
import { mintAccessToken } from './jwt';

const BASE_URL = process.env.LOAD_BASE_URL ?? 'http://localhost:3000';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://uranium:uranium@localhost:5432/uranium';
const JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET;
const CONCURRENCY = 50;

async function main(): Promise<void> {
  if (!JWT_ACCESS_SECRET) {
    throw new Error('JWT_ACCESS_SECRET must be set (same value the running API uses).');
  }

  const db = await connect(DATABASE_URL);
  try {
    console.log(`Seeding a provider + ${CONCURRENCY} clients against ${BASE_URL} ...`);
    const provider = await seedApprovedProvider(db, 'hold-race');
    await seedFullWeekWorkingHours(db, provider.id);
    const service = await seedService(db, provider.id);
    const clients = await seedClients(db, CONCURRENCY);

    const startTime = DateTime.now()
      .setZone('Asia/Tehran')
      .plus({ days: 5 })
      .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toISO();

    const tokens = clients.map((c) =>
      mintAccessToken(JWT_ACCESS_SECRET, { sub: c.id, role: 'client', phone: c.phone }),
    );

    console.log(`Firing ${CONCURRENCY} concurrent POST /api/v1/reservations at the same slot...`);
    const results = await Promise.allSettled(
      tokens.map((token) =>
        fetch(`${BASE_URL}/api/v1/reservations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            providerUsername: provider.username,
            serviceIds: [service.id],
            startTime,
          }),
        }),
      ),
    );

    const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.status : -1));
    const successes = statuses.filter((s) => s === 201).length;
    const conflicts = statuses.filter((s) => s === 409).length;
    const serverErrors = statuses.filter((s) => s >= 500).length;
    const other = statuses.length - successes - conflicts - serverErrors;

    console.log('--- Result ---');
    console.log(`  201 (success):       ${successes}`);
    console.log(`  409 (conflict):      ${conflicts}`);
    console.log(`  5xx (server error):  ${serverErrors}`);
    console.log(`  other:               ${other}`);

    const pass = successes === 1 && serverErrors === 0;
    console.log(pass ? 'PASS: exactly one booking won the race, no server errors.' : 'FAIL: see counts above.');
    process.exitCode = pass ? 0 : 1;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
