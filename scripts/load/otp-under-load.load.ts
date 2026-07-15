/**
 * Load/concurrency script (docs/roadmap.md §H): hammers the OTP endpoint —
 * the one route an attacker would target to run up an SMS bill or harass a
 * phone number — well past both configured caps, and proves the actual
 * count of codes sent never exceeds them despite request concurrency.
 *
 * Usage: `docker compose up -d` then, from backend/:
 *   yarn ts-node scripts/load/otp-under-load.load.ts
 */
import { connect, countOtpCodesForPhone } from './db';

const BASE_URL = process.env.LOAD_BASE_URL ?? 'http://localhost:3000';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://uranium:uranium@localhost:5432/uranium';
const PER_PHONE_LIMIT = Number(process.env.THROTTLE_OTP_PER_PHONE_PER_HOUR ?? 5);
const PER_IP_LIMIT = Number(process.env.THROTTLE_OTP_PER_IP_PER_HOUR ?? 20);

async function requestOtp(phone: string): Promise<number> {
  const res = await fetch(`${BASE_URL}/api/v1/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, role: 'client' }),
  });
  return res.status;
}

/** Groups settled results by HTTP status so an unexpected code (e.g. 400 from a malformed test phone) is visible instead of silently bucketed as "not 201". */
function statusCounts(results: PromiseSettledResult<number>[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of results) {
    const key = r.status === 'fulfilled' ? String(r.value) : 'rejected';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function main(): Promise<void> {
  const db = await connect(DATABASE_URL);
  try {
    // Phase 1: hammer ONE phone number well past PER_PHONE_LIMIT.
    const samePhone = `+989${String(Date.now()).slice(-9)}`;
    const samePhoneAttempts = PER_PHONE_LIMIT * 3;
    console.log(`Firing ${samePhoneAttempts} concurrent OTP requests for one phone (limit: ${PER_PHONE_LIMIT}/hour)...`);
    const samePhoneResults = await Promise.allSettled(
      Array.from({ length: samePhoneAttempts }, () => requestOtp(samePhone)),
    );
    const codesForPhone = await countOtpCodesForPhone(db, samePhone);

    // Phase 2: hammer MANY distinct phones from this one script (one IP) well past PER_IP_LIMIT.
    const distinctPhoneAttempts = PER_IP_LIMIT * 3;
    console.log(`Firing ${distinctPhoneAttempts} concurrent OTP requests across distinct phones from one IP (limit: ${PER_IP_LIMIT}/hour)...`);
    const distinctResults = await Promise.allSettled(
      Array.from({ length: distinctPhoneAttempts }, () =>
        requestOtp(`+989${String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-9)}`),
      ),
    );
    const distinctStatusCounts = statusCounts(distinctResults);
    const distinctSuccessCount = distinctStatusCounts['201'] ?? 0;

    console.log('--- Result ---');
    console.log(`  Same-phone status codes:     ${JSON.stringify(statusCounts(samePhoneResults))}`);
    console.log(`  Same-phone: ${codesForPhone} OTP code row(s) actually created (cap: ${PER_PHONE_LIMIT})`);
    console.log(`  Distinct-phone status codes:  ${JSON.stringify(distinctStatusCounts)}`);
    console.log(`  Distinct-phone: ${distinctSuccessCount} succeeded out of ${distinctPhoneAttempts} (per-IP cap: ${PER_IP_LIMIT})`);

    const phoneOk = codesForPhone <= PER_PHONE_LIMIT;
    const ipOk = distinctSuccessCount <= PER_IP_LIMIT;
    const pass = phoneOk && ipOk;
    console.log(pass ? 'PASS: both throttle layers held under concurrent load.' : 'FAIL: a throttle layer was exceeded — see counts above.');
    process.exitCode = pass ? 0 : 1;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
