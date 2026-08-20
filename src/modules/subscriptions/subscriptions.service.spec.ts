import { SubscriptionsService } from './subscriptions.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  LedgerAccountKind,
  SubscriptionPlanCode,
  SubscriptionStatus,
} from '../../common/enums';

/**
 * Reads a posted journal entry off the ledger mock with a real type, rather
 * than indexing into `any` — which would let a typo in a property name pass
 * silently and make the assertion vacuously true.
 */
interface PostedLeg {
  kind: string;
  ownerId: string | null;
  amountRial: number;
}
interface PostedEntry {
  kind: string;
  idempotencyKey: string;
  legs: PostedLeg[];
}
function postedEntry(ledger: { post: jest.Mock }, callIndex = 0): PostedEntry {
  const call = ledger.post.mock.calls[callIndex] as unknown[];
  return call[0] as PostedEntry;
}

function makeDeps(enabled = true) {
  const em = { marker: 'em' };
  return {
    em,
    dataSource: {
      transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) => fn(em)),
    },
    subscriptions: {
      findByProvider: jest.fn().mockResolvedValue(null),
      save: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: 'sub-1', ...data }),
        ),
      update: jest.fn().mockResolvedValue(undefined),
      findDueForRenewal: jest.fn().mockResolvedValue([]),
      findLapsed: jest.fn().mockResolvedValue([]),
    },
    plans: {
      findByCode: jest.fn().mockResolvedValue({
        code: SubscriptionPlanCode.PRO,
        monthlyPriceRial: 9_900_000,
        smsCreditsPerPeriod: 300,
        visibilityCreditsPerPeriod: 1,
        active: true,
      }),
      listActive: jest.fn().mockResolvedValue([]),
    },
    credits: { grant: jest.fn().mockResolvedValue(true) },
    ledger: { post: jest.fn().mockResolvedValue(undefined) },
    config: { get: jest.fn().mockReturnValue(enabled) },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): SubscriptionsService {
  return new SubscriptionsService(
    deps.dataSource as never,
    deps.subscriptions as never,
    deps.plans as never,
    deps.credits as never,
    deps.ledger as never,
    deps.config as never,
  );
}

const NOW = new Date('2026-06-01T00:00:00Z');

describe('SubscriptionsService when the feature is off', () => {
  it('refuses to subscribe', async () => {
    await expect(
      makeService(makeDeps(false)).subscribe('p1', SubscriptionPlanCode.PRO),
    ).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
  });

  it('renews nothing on the sweep', async () => {
    const deps = makeDeps(false);
    await expect(makeService(deps).runRenewals(NOW)).resolves.toEqual({
      renewed: 0,
      insufficient_funds: 0,
      not_due: 0,
      plan_missing: 0,
    });
    expect(deps.subscriptions.findDueForRenewal).not.toHaveBeenCalled();
  });
});

describe('SubscriptionsService.subscribe', () => {
  it('charges the wallet into subscription revenue, balanced', async () => {
    const deps = makeDeps();
    await makeService(deps).subscribe('p1', SubscriptionPlanCode.PRO, NOW);

    const entry = postedEntry(deps.ledger, 0);
    expect(entry.legs).toEqual([
      expect.objectContaining({
        kind: LedgerAccountKind.PROVIDER_WALLET,
        ownerId: 'p1',
        amountRial: 9_900_000,
      }),
      expect.objectContaining({
        kind: LedgerAccountKind.REVENUE_SUBSCRIPTION,
        amountRial: -9_900_000,
      }),
    ]);
    expect(entry.legs.reduce((sum, leg) => sum + leg.amountRial, 0)).toBe(0);
  });

  it('sets a one-month period and grants the plan’s credits', async () => {
    const deps = makeDeps();
    const saved = await makeService(deps).subscribe(
      'p1',
      SubscriptionPlanCode.PRO,
      NOW,
    );
    expect(saved.periodEnd.toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect(deps.credits.grant).toHaveBeenCalledTimes(2);
    expect(deps.credits.grant).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 300 }),
    );
  });

  it('charges nothing for the free plan', async () => {
    const deps = makeDeps();
    deps.plans.findByCode.mockResolvedValue({
      code: SubscriptionPlanCode.FREE,
      monthlyPriceRial: 0,
      smsCreditsPerPeriod: 0,
      visibilityCreditsPerPeriod: 0,
      active: true,
    });
    await makeService(deps).subscribe('p1', SubscriptionPlanCode.FREE, NOW);
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });

  it('replaces the existing subscription rather than stacking a second', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({ id: 'sub-existing' });
    await makeService(deps).subscribe('p1', SubscriptionPlanCode.PRO, NOW);
    expect(deps.subscriptions.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sub-existing' }),
      deps.em,
    );
  });

  it('rejects an unknown or retired plan', async () => {
    const deps = makeDeps();
    deps.plans.findByCode.mockResolvedValue({ active: false });
    await expect(
      makeService(deps).subscribe('p1', SubscriptionPlanCode.PRO, NOW),
    ).rejects.toThrow(DomainException);
  });
});

describe('SubscriptionsService.renew', () => {
  const due = {
    id: 'sub-1',
    providerId: 'p1',
    planCode: SubscriptionPlanCode.PRO,
    periodEnd: new Date('2026-06-01T00:00:00Z'),
  };

  it('extends from the old period end, never from "now"', async () => {
    // Renewing from the run time would silently shorten every period by
    // however late the sweep happened to fire.
    const deps = makeDeps();
    await makeService(deps).renew(
      due as never,
      new Date('2026-06-03T09:00:00Z'),
    );
    expect(deps.subscriptions.update).toHaveBeenCalledWith(
      'sub-1',
      expect.objectContaining({
        periodStart: due.periodEnd,
        periodEnd: new Date('2026-07-01T00:00:00Z'),
      }),
      deps.em,
    );
  });

  it('does nothing for a period that has not ended', async () => {
    const deps = makeDeps();
    const outcome = await makeService(deps).renew(
      { ...due, periodEnd: new Date('2026-07-01T00:00:00Z') } as never,
      NOW,
    );
    expect(outcome).toBe('not_due');
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });

  it('drops to expired instead of accruing a debt the platform must chase', async () => {
    const deps = makeDeps();
    deps.ledger.post.mockRejectedValue(
      new DomainException('INSUFFICIENT_WALLET_BALANCE'),
    );
    const outcome = await makeService(deps).renew(due as never, NOW);

    expect(outcome).toBe('insufficient_funds');
    expect(deps.subscriptions.update).toHaveBeenCalledWith('sub-1', {
      status: SubscriptionStatus.EXPIRED,
    });
  });

  it('lets an unexpected failure surface rather than silently expiring a paying salon', async () => {
    const deps = makeDeps();
    deps.ledger.post.mockRejectedValue(new Error('connection reset'));
    await expect(makeService(deps).renew(due as never, NOW)).rejects.toThrow(
      'connection reset',
    );
  });

  it('reports a vanished plan without throwing', async () => {
    const deps = makeDeps();
    deps.plans.findByCode.mockResolvedValue(null);
    await expect(makeService(deps).renew(due as never, NOW)).resolves.toBe(
      'plan_missing',
    );
  });
});

describe('SubscriptionsService.runRenewals', () => {
  it('keeps going after one salon’s empty wallet', async () => {
    const deps = makeDeps();
    deps.subscriptions.findDueForRenewal.mockResolvedValue([
      {
        id: 's1',
        providerId: 'p1',
        planCode: SubscriptionPlanCode.PRO,
        periodEnd: NOW,
      },
      {
        id: 's2',
        providerId: 'p2',
        planCode: SubscriptionPlanCode.PRO,
        periodEnd: NOW,
      },
    ]);
    deps.ledger.post
      .mockRejectedValueOnce(new DomainException('INSUFFICIENT_WALLET_BALANCE'))
      .mockResolvedValueOnce(undefined);

    await expect(makeService(deps).runRenewals(NOW)).resolves.toEqual({
      renewed: 1,
      insufficient_funds: 1,
      not_due: 0,
      plan_missing: 0,
    });
  });

  it('expires subscriptions that asked not to renew', async () => {
    const deps = makeDeps();
    deps.subscriptions.findLapsed.mockResolvedValue([{ id: 'sub-9' }]);
    await makeService(deps).runRenewals(NOW);
    expect(deps.subscriptions.update).toHaveBeenCalledWith('sub-9', {
      status: SubscriptionStatus.EXPIRED,
    });
  });
});

describe('SubscriptionsService.cancel', () => {
  it('stops auto-renewal but honours the paid period', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({ id: 'sub-1' });
    await makeService(deps).cancel('p1');
    expect(deps.subscriptions.update).toHaveBeenCalledWith(
      'sub-1',
      expect.objectContaining({ autoRenew: false }),
    );
    const [, patch] = deps.subscriptions.update.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    // Cancelling must not expire the period the provider already paid for.
    expect(patch).not.toHaveProperty('status');
  });

  it('rejects cancelling what was never subscribed', async () => {
    await expect(makeService(makeDeps()).cancel('p1')).rejects.toThrow(
      DomainException,
    );
  });
});
