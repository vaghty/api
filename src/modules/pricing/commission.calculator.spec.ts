import { decideCommission, CommissionInput } from './commission.calculator';
import { AttributionSource } from '../../common/enums';

const SERVICE = 5_000_000;

function input(overrides: Partial<CommissionInput> = {}): CommissionInput {
  return {
    servicePriceRial: SERVICE,
    commissionRateBp: 1_000,
    attributionSource: AttributionSource.CATALOG,
    clientIsOnProviderRoster: false,
    clientHasPriorCompletedBooking: false,
    ...overrides,
  };
}

describe('commission calculator', () => {
  describe('when Vaghty brought the client', () => {
    it('charges 10% of the service price on a first catalog booking', () => {
      // 500,000 Toman service ⇒ 50,000 Toman commission (§1.2).
      expect(decideCommission(input())).toEqual({
        applies: true,
        reason: 'first_booking_via_vaghty',
        amountRial: 500_000,
      });
    });

    it('treats a direct visit to the provider’s page as Vaghty-sourced', () => {
      // A provider who wants this exempted has two explicit mechanisms.
      expect(
        decideCommission(input({ attributionSource: AttributionSource.DIRECT }))
          .applies,
      ).toBe(true);
    });

    it('treats a shared link as Vaghty-sourced', () => {
      expect(
        decideCommission(input({ attributionSource: AttributionSource.SHARED }))
          .applies,
      ).toBe(true);
    });
  });

  describe('exemptions', () => {
    it('charges nothing on a deeplink booking — the 0% sales weapon', () => {
      expect(
        decideCommission(
          input({ attributionSource: AttributionSource.DEEPLINK }),
        ),
      ).toEqual({ applies: false, reason: 'deeplink', amountRial: 0 });
    });

    it('charges nothing when the provider booked it themselves', () => {
      expect(
        decideCommission(
          input({ attributionSource: AttributionSource.PROVIDER_MANUAL }),
        ),
      ).toEqual({ applies: false, reason: 'provider_manual', amountRial: 0 });
    });

    it('charges nothing for a client already on the provider’s roster', () => {
      expect(
        decideCommission(input({ clientIsOnProviderRoster: true })),
      ).toEqual({ applies: false, reason: 'provider_roster', amountRial: 0 });
    });

    it('charges nothing on a repeat booking — commission is first-visit only', () => {
      expect(
        decideCommission(input({ clientHasPriorCompletedBooking: true })),
      ).toEqual({ applies: false, reason: 'repeat_client', amountRial: 0 });
    });
  });

  describe('reason precedence', () => {
    it('reports the deeplink ahead of the roster', () => {
      expect(
        decideCommission(
          input({
            attributionSource: AttributionSource.DEEPLINK,
            clientIsOnProviderRoster: true,
          }),
        ).reason,
      ).toBe('deeplink');
    });

    it('reports provenance ahead of booking history', () => {
      expect(
        decideCommission(
          input({
            attributionSource: AttributionSource.DEEPLINK,
            clientHasPriorCompletedBooking: true,
          }),
        ).reason,
      ).toBe('deeplink');
    });

    it('reports the roster ahead of booking history', () => {
      expect(
        decideCommission(
          input({
            clientIsOnProviderRoster: true,
            clientHasPriorCompletedBooking: true,
          }),
        ).reason,
      ).toBe('provider_roster');
    });

    it('reports provider_manual ahead of the roster', () => {
      expect(
        decideCommission(
          input({
            attributionSource: AttributionSource.PROVIDER_MANUAL,
            clientIsOnProviderRoster: true,
          }),
        ).reason,
      ).toBe('provider_manual');
    });
  });

  describe('rate configuration', () => {
    it('honours an admin changing the rate', () => {
      expect(
        decideCommission(input({ commissionRateBp: 500 })).amountRial,
      ).toBe(250_000);
    });

    it('collects nothing when the rate is switched off', () => {
      const decision = decideCommission(input({ commissionRateBp: 0 }));
      // Still "applies" — the booking was commissionable, the rate is simply zero.
      expect(decision.applies).toBe(true);
      expect(decision.amountRial).toBe(0);
    });

    it('charges nothing on a free booking', () => {
      expect(decideCommission(input({ servicePriceRial: 0 })).amountRial).toBe(
        0,
      );
    });
  });

  describe('the take-rate story the model depends on', () => {
    it('never exceeds the deposit floor, so escrow always covers it', () => {
      // The platform minimum floor is 30% and commission is 10%; escrow
      // therefore always holds enough to pay the commission out of it.
      const commission = decideCommission(input()).amountRial;
      const minimumFloor = SERVICE * 0.3;
      expect(commission).toBeLessThan(minimumFloor);
    });
  });
});
