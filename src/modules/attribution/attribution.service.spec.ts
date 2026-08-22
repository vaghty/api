import { Logger } from '@nestjs/common';
import { AttributionService } from './attribution.service';
import { AttributionSource } from '../../common/enums';

/**
 * The commission decision is the only thing standing between "a provider who
 * brought their own client pays nothing" and "nobody pays anything". These
 * tests cover the boundary between those two.
 */
describe('AttributionService.decide', () => {
  const PROVIDER = 'provider-1';
  const OTHER_PROVIDER = 'provider-2';
  const CLIENT = 'client-1';

  function makeService(deeplink: { id: string; providerId: string } | null) {
    const deeplinks = {
      findActiveByToken: jest.fn().mockResolvedValue(deeplink),
    };
    const knownClients = { wasRegisteredBefore: jest.fn().mockResolvedValue(false) };
    const reservations = { hasPriorCompletedBooking: jest.fn().mockResolvedValue(false) };
    const clients = {
      findById: jest.fn().mockResolvedValue({ id: CLIENT, phone: '+989121234567' }),
    };
    const service = new AttributionService(
      knownClients as never,
      deeplinks as never,
      {} as never,
      reservations as never,
      clients as never,
    );
    // The cross-provider path warns deliberately; silence it so a passing run
    // is not full of red herrings.
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    return { service, deeplinks, knownClients, reservations };
  }

  const input = (over: Record<string, unknown> = {}) => ({
    providerId: PROVIDER,
    clientId: CLIENT,
    servicePriceRial: 1_000_000,
    commissionRateBp: 1000,
    at: new Date('2026-08-22T10:00:00Z'),
    ...over,
  });

  afterEach(() => jest.restoreAllMocks());

  it("exempts a booking that presents the booked provider's own link", async () => {
    const { service } = makeService({ id: 'link-1', providerId: PROVIDER });

    const decision = await service.decide(
      input({ deeplinkToken: 'tok' }) as never,
    );

    expect(decision.source).toBe(AttributionSource.DEEPLINK);
    expect(decision.commissionApplies).toBe(false);
    expect(decision.commissionRial).toBe(0);
    expect(decision.deeplinkId).toBe('link-1');
  });

  /**
   * 🔴 The regression this exists for.
   *
   * Deeplink tokens are public — they live in Instagram bios. Before this was
   * fixed, ANY valid token exempted ANY booking at ANY provider, so a single
   * shared link made commission optional platform-wide. It is not a
   * theoretical hole: the token is meant to be copied.
   */
  it("ignores a valid token that belongs to a DIFFERENT provider", async () => {
    const { service } = makeService({ id: 'link-1', providerId: OTHER_PROVIDER });

    const decision = await service.decide(
      input({ deeplinkToken: 'someone-elses-token' }) as never,
    );

    expect(decision.source).toBe(AttributionSource.DIRECT);
    expect(decision.commissionApplies).toBe(true);
    expect(decision.commissionRial).toBe(100_000); // 10% of 1,000,000
    // No evidence row pointing at a link that did not earn the exemption.
    expect(decision.deeplinkId).toBeNull();
  });

  it('treats an unknown or revoked token as a direct booking', async () => {
    const { service } = makeService(null);

    const decision = await service.decide(
      input({ deeplinkToken: 'revoked' }) as never,
    );

    expect(decision.source).toBe(AttributionSource.DIRECT);
    expect(decision.commissionApplies).toBe(true);
    expect(decision.deeplinkId).toBeNull();
  });

  it('still exempts a roster client when no token is presented at all', async () => {
    const { service, knownClients } = makeService(null);
    knownClients.wasRegisteredBefore.mockResolvedValue(true);

    const decision = await service.decide(input() as never);

    expect(decision.commissionApplies).toBe(false);
    expect(decision.reason).toBe('provider_roster');
  });

  it('charges commission when the provider has no claim on the client', async () => {
    const { service } = makeService(null);

    const decision = await service.decide(input() as never);

    expect(decision.commissionApplies).toBe(true);
    expect(decision.reason).toBe('first_booking_via_vaghty');
    expect(decision.commissionRial).toBe(100_000);
  });
});
