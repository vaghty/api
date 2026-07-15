/**
 * Load/concurrency script (docs/roadmap.md §H): sustained throughput
 * benchmark against the unauthenticated availability endpoint — the one
 * every visitor to a provider's public page hits, repeatedly, as they flip
 * between days. Target: p95 < 200ms locally.
 *
 * A sustained run easily exceeds THROTTLE_PUBLIC_PER_IP_PER_MINUTE (default
 * 60/min) within seconds, from a single IP — at that point the reported
 * latency is measuring how fast the throttler itself rejects requests
 * (very fast) rather than the endpoint's real computation time, which
 * would silently produce a misleadingly great-looking number. This script
 * detects that condition and reports it plainly instead of a false PASS —
 * to measure the endpoint itself, restart the server with
 * THROTTLE_PUBLIC_PER_IP_PER_MINUTE set high for the duration of this run.
 *
 * Usage: `docker compose up -d` then, from backend/:
 *   yarn ts-node scripts/load/availability-sustained.load.ts
 */
import autocannon from 'autocannon';
import { DateTime } from 'luxon';
import { connect, seedApprovedProvider, seedFullWeekWorkingHours, seedService } from './db';

const BASE_URL = process.env.LOAD_BASE_URL ?? 'http://localhost:3000';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://uranium:uranium@localhost:5432/uranium';
const DURATION_SECONDS = Number(process.env.LOAD_DURATION_SECONDS ?? 30);
const CONNECTIONS = Number(process.env.LOAD_CONNECTIONS ?? 10);
const P95_TARGET_MS = 200;

async function main(): Promise<void> {
  const db = await connect(DATABASE_URL);
  let providerUsername: string;
  try {
    console.log(`Seeding a provider against ${BASE_URL} ...`);
    const provider = await seedApprovedProvider(db, 'availability');
    await seedFullWeekWorkingHours(db, provider.id);
    await seedService(db, provider.id);
    providerUsername = provider.username;
  } finally {
    await db.end();
  }

  const date = DateTime.now().setZone('Asia/Tehran').plus({ days: 5 }).toISODate();
  const url = `${BASE_URL}/api/v1/public/providers/${providerUsername}/availability?date=${date}`;

  console.log(`Running autocannon for ${DURATION_SECONDS}s at ${CONNECTIONS} connections against:\n  ${url}`);
  const result = await autocannon({
    url,
    duration: DURATION_SECONDS,
    connections: CONNECTIONS,
  });

  // autocannon's Histogram doesn't expose an exact p95 bucket (only p90 and
  // p97_5 — see @types/autocannon) — p97_5 is used as a slightly stricter
  // stand-in rather than silently mislabeling p90 as p95.
  const p95ish = result.latency.p97_5;

  const totalResponses = result['2xx'] + result.non2xx;
  const non2xxRatio = totalResponses > 0 ? result.non2xx / totalResponses : 0;
  const throttleDominated = non2xxRatio > 0.1;

  console.log('--- Result ---');
  console.log(`  requests/sec (avg): ${result.requests.average}`);
  console.log(`  latency p50 (ms):    ${result.latency.p50}`);
  console.log(`  latency p90 (ms):    ${result.latency.p90}`);
  console.log(`  latency p97.5 (ms):  ${p95ish} (stand-in for p95 — see comment above)`);
  console.log(`  latency p99 (ms):    ${result.latency.p99}`);
  console.log(`  2xx: ${result['2xx']}  non-2xx: ${result.non2xx}  errors: ${result.errors}`);

  if (throttleDominated) {
    console.log(
      `INCONCLUSIVE: ${(non2xxRatio * 100).toFixed(1)}% of responses were non-2xx — this run is almost certainly ` +
        `dominated by THROTTLE_PUBLIC_PER_IP_PER_MINUTE rejecting requests (fast to return, but not what this ` +
        `benchmark is measuring), not the endpoint's real computation time. Restart the server with ` +
        `THROTTLE_PUBLIC_PER_IP_PER_MINUTE set high (e.g. 100000) for a meaningful run.`,
    );
    process.exitCode = 2;
    return;
  }

  const pass = p95ish < P95_TARGET_MS && result.errors === 0;
  console.log(
    pass
      ? `PASS: p97.5 ${p95ish}ms < ${P95_TARGET_MS}ms target, zero errors.`
      : `FAIL (or just a slow local machine — re-run before treating as a regression): p97.5=${p95ish}ms, errors=${result.errors}.`,
  );
  process.exitCode = pass ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
