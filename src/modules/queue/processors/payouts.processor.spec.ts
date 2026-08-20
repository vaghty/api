import { PayoutsProcessor } from './payouts.processor';
import { computeClosedPayoutPeriod } from '../../payouts/payout-period.util';

function makeDeps() {
  const payoutsService = {
    runAggregation: jest.fn().mockResolvedValue({
      payouts: [],
      createdCount: 0,
      alreadyExistingCount: 0,
      reservationsAggregated: 0,
    }),
  };
  return { payoutsService };
}

describe('PayoutsProcessor', () => {
  afterEach(() => jest.useRealTimers());

  it("computes the closed period from 'now' and delegates to PayoutsService.runAggregation", async () => {
    jest.useFakeTimers();
    const fakeNow = new Date('2026-08-15T03:00:00Z');
    jest.setSystemTime(fakeNow);

    const deps = makeDeps();
    const processor = new PayoutsProcessor(deps.payoutsService as never);

    await processor.process();

    const expectedPeriod = computeClosedPayoutPeriod(fakeNow);
    expect(deps.payoutsService.runAggregation).toHaveBeenCalledWith(
      expectedPeriod,
    );
  });

  it('never throws even when the aggregation result is empty', async () => {
    const deps = makeDeps();
    const processor = new PayoutsProcessor(deps.payoutsService as never);
    await expect(processor.process()).resolves.toBeUndefined();
  });
});
