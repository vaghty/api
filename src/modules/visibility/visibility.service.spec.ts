import { VisibilityService } from './visibility.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  LedgerAccountKind,
  VisibilityPlacementStatus,
  VisibilityPlacementType,
  VisibilityPricingModel,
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
    placements: {
      findEligible: jest.fn().mockResolvedValue([]),
      findById: jest.fn().mockResolvedValue(null),
      insert: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: 'place-1', ...data }),
        ),
      update: jest.fn().mockResolvedValue(undefined),
      listForProvider: jest.fn().mockResolvedValue([]),
      recordImpressions: jest.fn().mockResolvedValue(undefined),
      tryCharge: jest.fn().mockResolvedValue(true),
      markExhausted: jest.fn().mockResolvedValue(3),
    },
    ledger: { post: jest.fn().mockResolvedValue(undefined) },
    entitlements: { has: jest.fn().mockResolvedValue(true) },
    config: { get: jest.fn().mockReturnValue(enabled) },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): VisibilityService {
  return new VisibilityService(
    deps.dataSource as never,
    deps.placements as never,
    deps.ledger as never,
    deps.entitlements as never,
    deps.config as never,
  );
}

const organic = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `o${i}`, sponsored: false }));

const toItem = (placement: { id: string }) => ({
  id: placement.id,
  sponsored: true,
});

const createInput = {
  providerId: 'p1',
  type: VisibilityPlacementType.NEIGHBORHOOD_TOP,
  pricingModel: VisibilityPricingModel.TIME,
  scope: 'saadat-abad',
  startsAt: new Date('2026-06-01T00:00:00Z'),
  endsAt: new Date('2026-07-01T00:00:00Z'),
  budgetRial: 20_000_000,
  cpaRial: 0,
  flatPriceRial: 20_000_000,
};

describe('VisibilityService with the feature off', () => {
  it('returns the organic ranking untouched, so ranking can call it unconditionally', async () => {
    const deps = makeDeps(false);
    const result = await makeService(deps).rank({
      organic: organic(10),
      type: VisibilityPlacementType.CATEGORY_TOP,
      scope: null,
      toItem,
    });
    expect(result).toEqual(organic(10));
    expect(deps.placements.findEligible).not.toHaveBeenCalled();
  });

  it('refuses to sell a placement', async () => {
    await expect(
      makeService(makeDeps(false)).create(createInput),
    ).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
  });

  it('charges no conversions', async () => {
    const deps = makeDeps(false);
    await expect(
      makeService(deps).chargeConversion('place-1', 'res-1'),
    ).resolves.toBe(false);
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });
});

describe('VisibilityService.rank', () => {
  it('interleaves sponsored results under the density cap', async () => {
    const deps = makeDeps();
    deps.placements.findEligible.mockResolvedValue([
      { id: 'ad1' },
      { id: 'ad2' },
    ]);
    const result = await makeService(deps).rank({
      organic: organic(12),
      type: VisibilityPlacementType.CATEGORY_TOP,
      scope: 'nails',
      toItem,
    });

    expect(result[0].id).toBe('ad1');
    expect(result[5].id).toBe('ad2');
    expect(result.filter((r) => r.sponsored)).toHaveLength(2);
  });

  it('records an impression only for placements that were actually shown', async () => {
    // A campaign that lost the density lottery must not be billed for reach
    // it never got.
    const deps = makeDeps();
    deps.placements.findEligible.mockResolvedValue([
      { id: 'ad1' },
      { id: 'ad2' },
    ]);
    await makeService(deps).rank({
      organic: organic(3),
      type: VisibilityPlacementType.CATEGORY_TOP,
      scope: null,
      toItem,
    });
    expect(deps.placements.recordImpressions).toHaveBeenCalledWith(['ad1']);
  });

  it('does not query for placements on an empty result page', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).rank({
        organic: [],
        type: VisibilityPlacementType.BADGE,
        scope: null,
        toItem,
      }),
    ).resolves.toEqual([]);
    expect(deps.placements.findEligible).not.toHaveBeenCalled();
  });

  it('returns organic results when nothing is eligible', async () => {
    const deps = makeDeps();
    const result = await makeService(deps).rank({
      organic: organic(4),
      type: VisibilityPlacementType.BADGE,
      scope: null,
      toItem,
    });
    expect(result).toEqual(organic(4));
    expect(deps.placements.recordImpressions).not.toHaveBeenCalled();
  });
});

describe('VisibilityService.create', () => {
  it('charges a time-based campaign up front and records it as spent', async () => {
    const deps = makeDeps();
    await makeService(deps).create(createInput);

    const entry = postedEntry(deps.ledger, 0);
    expect(entry.idempotencyKey).toBe('visibility:place-1');
    expect(entry.legs).toEqual([
      expect.objectContaining({
        kind: LedgerAccountKind.PROVIDER_WALLET,
        amountRial: 20_000_000,
      }),
      expect.objectContaining({
        kind: LedgerAccountKind.REVENUE_VISIBILITY,
        amountRial: -20_000_000,
      }),
    ]);
    expect(deps.placements.update).toHaveBeenCalledWith(
      'place-1',
      { spentRial: 20_000_000 },
      deps.em,
    );
  });

  it('does not charge a CPA campaign at creation time', async () => {
    const deps = makeDeps();
    await makeService(deps).create({
      ...createInput,
      pricingModel: VisibilityPricingModel.CPA,
      cpaRial: 150_000,
      flatPriceRial: 0,
    });
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });

  it('starts the placement active rather than draft', async () => {
    const deps = makeDeps();
    await makeService(deps).create(createInput);
    expect(deps.placements.insert).toHaveBeenCalledWith(
      expect.objectContaining({ status: VisibilityPlacementStatus.ACTIVE }),
      deps.em,
    );
  });

  it('refuses a provider whose plan does not include placements', async () => {
    const deps = makeDeps();
    deps.entitlements.has.mockResolvedValue(false);
    await expect(makeService(deps).create(createInput)).rejects.toMatchObject({
      code: 'ENTITLEMENT_REQUIRED',
    });
  });

  it('rejects a window that ends before it starts', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).create({
        ...createInput,
        endsAt: new Date('2026-05-01T00:00:00Z'),
      }),
    ).rejects.toThrow(DomainException);
  });
});

describe('VisibilityService.chargeConversion', () => {
  const cpaPlacement = {
    id: 'place-1',
    providerId: 'p1',
    pricingModel: VisibilityPricingModel.CPA,
    cpaRial: 150_000,
  };

  it('charges the provider wallet for a booking the placement produced', async () => {
    const deps = makeDeps();
    deps.placements.findById.mockResolvedValue(cpaPlacement);
    await expect(
      makeService(deps).chargeConversion('place-1', 'res-1'),
    ).resolves.toBe(true);

    const entry = postedEntry(deps.ledger, 0);
    expect(entry.idempotencyKey).toBe('visibility-cpa:res-1:place-1');
    expect(entry.legs[0].amountRial).toBe(150_000);
  });

  it('lets the booking stand when the campaign is out of budget', async () => {
    // The booking is real. Failing it because an ad budget ran out would
    // punish the client for the salon's spending decision.
    const deps = makeDeps();
    deps.placements.findById.mockResolvedValue(cpaPlacement);
    deps.placements.tryCharge.mockResolvedValue(false);

    await expect(
      makeService(deps).chargeConversion('place-1', 'res-1'),
    ).resolves.toBe(false);
    expect(deps.ledger.post).not.toHaveBeenCalled();
  });

  it('never charges a time-based placement per booking', async () => {
    const deps = makeDeps();
    deps.placements.findById.mockResolvedValue({
      ...cpaPlacement,
      pricingModel: VisibilityPricingModel.TIME,
    });
    await expect(
      makeService(deps).chargeConversion('place-1', 'res-1'),
    ).resolves.toBe(false);
  });

  it('ignores a placement that has vanished', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).chargeConversion('gone', 'res-1'),
    ).resolves.toBe(false);
  });
});

describe('VisibilityService.retireExhausted', () => {
  it('sweeps spent campaigns out of the eligible pool', async () => {
    await expect(makeService(makeDeps()).retireExhausted()).resolves.toBe(3);
  });

  it('does nothing while the feature is off', async () => {
    const deps = makeDeps(false);
    await expect(makeService(deps).retireExhausted()).resolves.toBe(0);
    expect(deps.placements.markExhausted).not.toHaveBeenCalled();
  });
});
