import { calculateSettlement, SettlementInput } from './settlement.calculator';

describe('calculateSettlement', () => {
  const startTime = new Date('2026-08-01T12:00:00.000Z');
  const base: Omit<SettlementInput, 'outcome' | 'now'> = {
    servicePriceRial: 2_000_000,
    bookingFeeRial: 500_000,
    startTime,
    cancelWindowMinutes: 240,
  };

  describe('client_cancel', () => {
    it('full refund when now is exactly at the 4-hour boundary minus one millisecond (still outside the window)', () => {
      const now = new Date(startTime.getTime() - 240 * 60_000 - 1);
      const result = calculateSettlement({ ...base, outcome: 'client_cancel', now });
      expect(result).toEqual({
        clientWalletCreditRial: 2_500_000,
        providerPayableRial: 0,
        platformFeeRial: 0,
      });
    });

    it('late-cancel split when now is exactly at the 4-hour cutoff (boundary is inclusive of "late")', () => {
      const now = new Date(startTime.getTime() - 240 * 60_000);
      const result = calculateSettlement({ ...base, outcome: 'client_cancel', now });
      expect(result).toEqual({
        clientWalletCreditRial: 200_000, // 10% of 2,000,000
        providerPayableRial: 1_800_000, // exact remainder, not re-rounded
        platformFeeRial: 500_000, // fee fully earned
      });
    });

    it('late-cancel split when now is well inside the window (e.g. 30 minutes before start)', () => {
      const now = new Date(startTime.getTime() - 30 * 60_000);
      const result = calculateSettlement({ ...base, outcome: 'client_cancel', now });
      expect(result.clientWalletCreditRial).toBe(200_000);
      expect(result.providerPayableRial).toBe(1_800_000);
      expect(result.platformFeeRial).toBe(500_000);
    });

    it('late-cancel split when now is AFTER the start time (a very late cancel / no-show-adjacent case)', () => {
      const now = new Date(startTime.getTime() + 10 * 60_000);
      const result = calculateSettlement({ ...base, outcome: 'client_cancel', now });
      expect(result.providerPayableRial).toBe(1_800_000);
    });

    it('client credit and provider payable always sum to exactly servicePriceRial, even when 10% is not a whole Rial', () => {
      const now = new Date(startTime.getTime());
      const oddPrice = 1_234_567;
      const result = calculateSettlement({
        ...base,
        servicePriceRial: oddPrice,
        outcome: 'client_cancel',
        now,
      });
      expect(result.clientWalletCreditRial + result.providerPayableRial).toBe(
        oddPrice,
      );
      expect(result.clientWalletCreditRial).toBe(Math.round(oddPrice * 0.1));
    });
  });

  it('provider_cancel: full refund regardless of timing, fee not earned', () => {
    const now = new Date(startTime.getTime() + 60_000); // even after start
    const result = calculateSettlement({ ...base, outcome: 'provider_cancel', now });
    expect(result).toEqual({
      clientWalletCreditRial: 2_500_000,
      providerPayableRial: 0,
      platformFeeRial: 0,
    });
  });

  it('no_show_provider: full refund, same shape as provider_cancel', () => {
    const now = new Date(startTime.getTime() + 60_000);
    const result = calculateSettlement({ ...base, outcome: 'no_show_provider', now });
    expect(result).toEqual({
      clientWalletCreditRial: 2_500_000,
      providerPayableRial: 0,
      platformFeeRial: 0,
    });
  });

  it('dispute_overturned: full refund, same shape as provider_cancel/no_show_provider', () => {
    const now = new Date(startTime.getTime() + 60_000);
    const result = calculateSettlement({ ...base, outcome: 'dispute_overturned', now });
    expect(result).toEqual({
      clientWalletCreditRial: 2_500_000,
      providerPayableRial: 0,
      platformFeeRial: 0,
    });
  });

  it('completed: provider gets the full service price, platform gets the full fee, client gets nothing', () => {
    const now = new Date(startTime.getTime() + 60 * 60_000);
    const result = calculateSettlement({ ...base, outcome: 'completed', now });
    expect(result).toEqual({
      clientWalletCreditRial: 0,
      providerPayableRial: 2_000_000,
      platformFeeRial: 500_000,
    });
  });

  it('no_show_client: identical math to completed — the product\'s core no-show guarantee', () => {
    const now = new Date(startTime.getTime() + 60 * 60_000);
    const result = calculateSettlement({ ...base, outcome: 'no_show_client', now });
    expect(result).toEqual({
      clientWalletCreditRial: 0,
      providerPayableRial: 2_000_000,
      platformFeeRial: 500_000,
    });
  });

  it('throws on an unrecognized outcome value (exhaustiveness guard, reachable only via an unsafe cast)', () => {
    const bogus = { ...base, outcome: 'bogus' as unknown as SettlementInput['outcome'], now: new Date() };
    expect(() => calculateSettlement(bogus)).toThrow('Unhandled settlement outcome: bogus');
  });
});
