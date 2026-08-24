import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES } from './queue.constants';

const CHECK_TIMEOUT_MS = 2_000;

export type DependencyStatus = 'up' | 'down';

export interface QueueHealthResult {
  redis: DependencyStatus;
  queues: Record<string, DependencyStatus | 'paused'>;
}

/** Races a promise against a timeout so one hung dependency can never hang the readiness probe. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error('health check timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The health indicator named explicitly in docs/roadmap.md's Phase 10 notes
 * ("a QueueHealthIndicator (Redis ping + per-queue counts) plugs into
 * /health in §G"). Reuses BullMQ's own Redis connection (via any registered
 * Queue's `.client`) rather than opening a third, redundant ioredis client —
 * SlotLockService already has its own dedicated connection for slot locks;
 * this indicator only needs to prove Redis-the-service and each queue are
 * reachable, which BullMQ's existing connection already tells us.
 */
@Injectable()
export class QueueHealthIndicator {
  constructor(
    @InjectQueue(QUEUES.HOLD_EXPIRY) private readonly holdExpiryQueue: Queue,
    @InjectQueue(QUEUES.SMS) private readonly smsQueue: Queue,
    @InjectQueue(QUEUES.REMINDERS) private readonly remindersQueue: Queue,
    @InjectQueue(QUEUES.PAYMENT_VERIFICATION)
    private readonly paymentVerificationQueue: Queue,
    @InjectQueue(QUEUES.PAYOUTS) private readonly payoutsQueue: Queue,
    @InjectQueue(QUEUES.VANDAR_TOKEN)
    private readonly vandarTokenQueue: Queue,
    @InjectQueue(QUEUES.ESCROW_RELEASE)
    private readonly escrowReleaseQueue: Queue,
    @InjectQueue(QUEUES.RECONCILIATION)
    private readonly reconciliationQueue: Queue,
    @InjectQueue(QUEUES.LEADS) private readonly leadsQueue: Queue,
    @InjectQueue(QUEUES.OUTCOME_DEFAULT)
    private readonly outcomeDefaultQueue: Queue,
  ) {}

  private get queues(): Record<string, Queue> {
    return {
      [QUEUES.HOLD_EXPIRY]: this.holdExpiryQueue,
      [QUEUES.SMS]: this.smsQueue,
      [QUEUES.REMINDERS]: this.remindersQueue,
      [QUEUES.PAYMENT_VERIFICATION]: this.paymentVerificationQueue,
      [QUEUES.PAYOUTS]: this.payoutsQueue,
      [QUEUES.OUTCOME_DEFAULT]: this.outcomeDefaultQueue,
      [QUEUES.VANDAR_TOKEN]: this.vandarTokenQueue,
      [QUEUES.ESCROW_RELEASE]: this.escrowReleaseQueue,
      [QUEUES.RECONCILIATION]: this.reconciliationQueue,
      [QUEUES.LEADS]: this.leadsQueue,
    };
  }

  async check(): Promise<QueueHealthResult> {
    const redis = await this.checkRedis();
    const queues = await this.checkQueues();
    return { redis, queues };
  }

  /**
   * Reachability through any one queue's connection — all six share the
   * same BullMQ Redis connection options (app.module.ts). BullMQ's
   * IRedisClient abstraction (adapter-agnostic: ioredis, node-redis, Bun)
   * doesn't declare PING, so INFO is used instead — it's a real
   * round-trip that requires an active connection, and we only care that
   * it resolves, not its contents.
   */
  private async checkRedis(): Promise<DependencyStatus> {
    try {
      const [, firstQueue] = Object.entries(this.queues)[0];
      const client = await withTimeout(firstQueue.client, CHECK_TIMEOUT_MS);
      await withTimeout(client.info(), CHECK_TIMEOUT_MS);
      return 'up';
    } catch {
      return 'down';
    }
  }

  /** Each queue checked independently so one down/unreachable queue doesn't blank out the rest of the readiness report. */
  private async checkQueues(): Promise<
    Record<string, DependencyStatus | 'paused'>
  > {
    const entries = await Promise.all(
      Object.entries(this.queues).map(async ([name, queue]) => {
        try {
          const paused = await withTimeout(queue.isPaused(), CHECK_TIMEOUT_MS);
          return [name, paused ? ('paused' as const) : ('up' as const)];
        } catch {
          return [name, 'down' as const];
        }
      }),
    );
    return Object.fromEntries(entries) as Record<
      string,
      DependencyStatus | 'paused'
    >;
  }
}
