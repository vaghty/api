/**
 * Runbook tool (docs/runbook.md "Replay a failed payment verification"):
 * manually re-enqueues a gateway verify retry for one payment after BullMQ's
 * automatic backoff (queue.module.ts: 6 attempts, exponential from 60s) has
 * been exhausted without the gateway ever confirming.
 *
 * Deliberately NOT importing from `src/` or `dist/` (same standalone-tooling
 * convention as scripts/load/db.ts) — the queue name and jobId shape below
 * are a direct copy of src/modules/queue/queue.constants.ts's `QUEUES.PAYMENT_VERIFICATION`
 * and `jobIds.paymentVerify`, kept in sync by hand rather than imported, so
 * this script never drags in the app's Nest/TypeORM module graph just to add
 * one Redis job.
 *
 * BullMQ dedupes by jobId, so re-running this for the same payment while a
 * retry is still queued/active is a safe no-op — and the processor itself is
 * idempotent against the payment's current DB state, so a replay that arrives
 * after the payment already resolved one way or another is also a no-op.
 *
 * Usage (from backend/): yarn ops:replay-payment-verification <paymentId>
 */
import { Queue } from 'bullmq';

const QUEUE_NAME = 'payment-verification';
const buildJobId = (paymentId: string): string => `payverify-${paymentId}`;

function parseRedisUrl(redisUrl: string): {
  host: string;
  port: number;
  password: string | undefined;
  db: number | undefined;
} {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    password: url.password || undefined,
    db: url.pathname && url.pathname !== '/' ? Number(url.pathname.slice(1)) : undefined,
  };
}

async function main(): Promise<void> {
  const paymentId = process.argv[2];
  if (!paymentId) {
    console.error('Usage: yarn ops:replay-payment-verification <paymentId>');
    process.exitCode = 1;
    return;
  }

  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const queue = new Queue(QUEUE_NAME, { connection: parseRedisUrl(redisUrl) });

  try {
    const jobId = buildJobId(paymentId);
    const job = await queue.add('verify-payment', { paymentId }, { jobId });
    console.log(
      `Enqueued '${QUEUE_NAME}' job '${jobId}' (BullMQ job.id=${job.id}) for payment ${paymentId}.`,
    );
    console.log(
      'If a retry for this payment was already queued or in flight, BullMQ deduped this call by jobId — nothing was duplicated.',
    );
  } finally {
    await queue.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
