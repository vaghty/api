import { EntitlementsService, ENTITLEMENTS } from './entitlements.service';
import { SubscriptionPlanCode, SubscriptionStatus } from '../../common/enums';

function makeDeps(enabled = true) {
  return {
    subscriptions: { findByProvider: jest.fn().mockResolvedValue(null) },
    plans: {
      findByCode: jest.fn().mockImplementation((code: SubscriptionPlanCode) =>
        Promise.resolve(
          code === SubscriptionPlanCode.PRO
            ? {
                code,
                entitlements: {
                  [ENTITLEMENTS.MARKETING_SMS]: true,
                  [ENTITLEMENTS.STAFF_CALENDARS]: 5,
                },
              }
            : {
                code,
                entitlements: {
                  [ENTITLEMENTS.MARKETING_SMS]: false,
                  [ENTITLEMENTS.STAFF_CALENDARS]: 1,
                },
              },
        ),
      ),
    },
    config: { get: jest.fn().mockReturnValue(enabled) },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): EntitlementsService {
  return new EntitlementsService(
    deps.subscriptions as never,
    deps.plans as never,
    deps.config as never,
  );
}

const future = new Date(Date.now() + 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe('EntitlementsService with the feature off', () => {
  it('grants every capability, so shipping dark changes nothing', async () => {
    const service = makeService(makeDeps(false));
    await expect(service.has('p1', ENTITLEMENTS.MARKETING_SMS)).resolves.toBe(
      true,
    );
    await expect(
      service.has('p1', ENTITLEMENTS.VISIBILITY_PLACEMENTS),
    ).resolves.toBe(true);
  });

  it('reports numeric limits as unlimited', async () => {
    await expect(
      makeService(makeDeps(false)).limit('p1', ENTITLEMENTS.STAFF_CALENDARS),
    ).resolves.toBe(Number.POSITIVE_INFINITY);
  });

  it('does not even read the plan', async () => {
    const deps = makeDeps(false);
    await makeService(deps).has('p1', ENTITLEMENTS.MARKETING_SMS);
    expect(deps.plans.findByCode).not.toHaveBeenCalled();
  });
});

describe('EntitlementsService with the feature on', () => {
  it('falls back to free for a provider with no subscription', async () => {
    const deps = makeDeps();
    await expect(makeService(deps).effectivePlanCode('p1')).resolves.toBe(
      SubscriptionPlanCode.FREE,
    );
  });

  it('honours an active paid plan', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({
      planCode: SubscriptionPlanCode.PRO,
      status: SubscriptionStatus.ACTIVE,
      periodEnd: future,
    });
    await expect(
      makeService(deps).has('p1', ENTITLEMENTS.MARKETING_SMS),
    ).resolves.toBe(true);
  });

  it('treats a trial as live', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({
      planCode: SubscriptionPlanCode.PRO,
      status: SubscriptionStatus.TRIALING,
      periodEnd: future,
    });
    await expect(makeService(deps).effectivePlanCode('p1')).resolves.toBe(
      SubscriptionPlanCode.PRO,
    );
  });

  it('drops to free the moment the period has passed, without waiting for a sweep', async () => {
    // Otherwise a provider keeps paid capabilities for however long it takes
    // the nightly job to notice — which is exactly the window someone would
    // learn to exploit.
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({
      planCode: SubscriptionPlanCode.PRO,
      status: SubscriptionStatus.ACTIVE,
      periodEnd: past,
    });
    await expect(makeService(deps).effectivePlanCode('p1')).resolves.toBe(
      SubscriptionPlanCode.FREE,
    );
    await expect(
      makeService(deps).has('p1', ENTITLEMENTS.MARKETING_SMS),
    ).resolves.toBe(false);
  });

  it('drops to free for a suspended subscription inside its period', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({
      planCode: SubscriptionPlanCode.PRO,
      status: SubscriptionStatus.SUSPENDED,
      periodEnd: future,
    });
    await expect(makeService(deps).effectivePlanCode('p1')).resolves.toBe(
      SubscriptionPlanCode.FREE,
    );
  });

  it('reads a numeric limit from the plan', async () => {
    const deps = makeDeps();
    deps.subscriptions.findByProvider.mockResolvedValue({
      planCode: SubscriptionPlanCode.PRO,
      status: SubscriptionStatus.ACTIVE,
      periodEnd: future,
    });
    await expect(
      makeService(deps).limit('p1', ENTITLEMENTS.STAFF_CALENDARS),
    ).resolves.toBe(5);
  });

  it('denies a capability the plan does not mention at all', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).has('p1', ENTITLEMENTS.ADVANCED_ANALYTICS),
    ).resolves.toBe(false);
    await expect(
      makeService(deps).limit('p1', ENTITLEMENTS.ADVANCED_ANALYTICS),
    ).resolves.toBe(0);
  });

  it('treats a zero limit as not entitled', async () => {
    const deps = makeDeps();
    deps.plans.findByCode.mockResolvedValue({
      entitlements: { [ENTITLEMENTS.STAFF_CALENDARS]: 0 },
    });
    await expect(
      makeService(deps).has('p1', ENTITLEMENTS.STAFF_CALENDARS),
    ).resolves.toBe(false);
  });

  it('survives a plan row that has gone missing', async () => {
    const deps = makeDeps();
    deps.plans.findByCode.mockResolvedValue(null);
    await expect(
      makeService(deps).has('p1', ENTITLEMENTS.MARKETING_SMS),
    ).resolves.toBe(false);
  });
});
