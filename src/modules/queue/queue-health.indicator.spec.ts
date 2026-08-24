import { readFileSync } from 'fs';
import { join } from 'path';
import { QueueHealthIndicator } from './queue-health.indicator';
import { QUEUES } from './queue.constants';

function makeQueue(
  overrides: {
    client?: Promise<{ info: jest.Mock }>;
    isPaused?: jest.Mock;
  } = {},
) {
  return {
    client:
      overrides.client ??
      Promise.resolve({ info: jest.fn().mockResolvedValue('ok') }),
    isPaused: overrides.isPaused ?? jest.fn().mockResolvedValue(false),
  };
}

function makeIndicator(
  queues: Record<string, ReturnType<typeof makeQueue>>,
): QueueHealthIndicator {
  return new QueueHealthIndicator(
    queues[QUEUES.HOLD_EXPIRY] as never,
    queues[QUEUES.SMS] as never,
    queues[QUEUES.REMINDERS] as never,
    queues[QUEUES.PAYMENT_VERIFICATION] as never,
    queues[QUEUES.PAYOUTS] as never,
    queues[QUEUES.VANDAR_TOKEN] as never,
    queues[QUEUES.ESCROW_RELEASE] as never,
    queues[QUEUES.RECONCILIATION] as never,
    queues[QUEUES.LEADS] as never,
    queues[QUEUES.OUTCOME_DEFAULT] as never,
  );
}

function makeAllQueues(
  overrides: Partial<Record<string, ReturnType<typeof makeQueue>>> = {},
) {
  return {
    [QUEUES.HOLD_EXPIRY]: makeQueue(),
    [QUEUES.SMS]: makeQueue(),
    [QUEUES.REMINDERS]: makeQueue(),
    [QUEUES.PAYMENT_VERIFICATION]: makeQueue(),
    [QUEUES.PAYOUTS]: makeQueue(),
    [QUEUES.VANDAR_TOKEN]: makeQueue(),
    [QUEUES.ESCROW_RELEASE]: makeQueue(),
    [QUEUES.RECONCILIATION]: makeQueue(),
    [QUEUES.LEADS]: makeQueue(),
    [QUEUES.OUTCOME_DEFAULT]: makeQueue(),
    ...overrides,
  };
}

describe('QueueHealthIndicator', () => {
  it('reports redis up and every queue up when nothing is paused or unreachable', async () => {
    const indicator = makeIndicator(makeAllQueues());

    const result = await indicator.check();

    expect(result.redis).toBe('up');
    expect(Object.values(result.queues)).toEqual(
      new Array(Object.keys(QUEUES).length).fill('up'),
    );
  });

  it('reports redis down when the shared connection is unreachable', async () => {
    const queues = makeAllQueues({
      [QUEUES.HOLD_EXPIRY]: makeQueue({
        client: Promise.reject(new Error('connection refused')),
      }),
    });
    // Avoid an unhandled-rejection warning: the indicator awaits this itself,
    // but the rejected promise is also referenced here for construction.
    queues[QUEUES.HOLD_EXPIRY].client.catch(() => undefined);
    const indicator = makeIndicator(queues);

    const result = await indicator.check();

    expect(result.redis).toBe('down');
  });

  it('reports one paused queue as "paused" without affecting the others', async () => {
    const queues = makeAllQueues({
      [QUEUES.SMS]: makeQueue({ isPaused: jest.fn().mockResolvedValue(true) }),
    });
    const indicator = makeIndicator(queues);

    const result = await indicator.check();

    expect(result.queues[QUEUES.SMS]).toBe('paused');
    expect(result.queues[QUEUES.HOLD_EXPIRY]).toBe('up');
  });

  it('reports an individually unreachable queue as "down" without blanking the rest', async () => {
    const queues = makeAllQueues({
      [QUEUES.REMINDERS]: makeQueue({
        isPaused: jest.fn().mockRejectedValue(new Error('timed out')),
      }),
    });
    const indicator = makeIndicator(queues);

    const result = await indicator.check();

    expect(result.queues[QUEUES.REMINDERS]).toBe('down');
    expect(result.queues[QUEUES.SMS]).toBe('up');
  });
});

/**
 * Adding a queue to QUEUES without wiring it into the health indicator makes
 * readiness quietly stop covering it — the probe still says "ok" while a
 * queue nobody is watching is down. This is the cheapest way to make that
 * omission fail loudly instead.
 */
describe('QueueHealthIndicator coverage', () => {
  it('checks every queue declared in QUEUES', () => {
    const source = readFileSync(
      join(__dirname, 'queue-health.indicator.ts'),
      'utf-8',
    );
    for (const key of Object.keys(QUEUES)) {
      expect(source).toContain(`QUEUES.${key}`);
    }
  });
});
