import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { SettlementService } from '../../src/modules/reservations/settlement.service';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  RemainderStatus,
  ReservationStatus,
} from '../../src/common/enums';

jest.setTimeout(180_000);

/**
 * Row-by-row conformance with the money table in
 * docs/سند-مدل-درآمدی-Vaghty.md §3.4 and §6.6, against a real database.
 *
 * Reservations are seeded directly rather than booked through HTTP: the
 * subject here is what each OUTCOME does to the money, and driving six
 * bookings through availability and checkout would only add ways for the test
 * to fail for reasons that have nothing to do with settlement.
 *
 * The worked example throughout: a 5,000,000 Rial service, a 30% floor
 * (1,500,000), a 3% guarantee fee (150,000).
 */
describe('settlement — the money table', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let ledger: LedgerService;
  let settlement: SettlementService;

  const platform = { ownerType: LedgerOwnerType.PLATFORM, ownerId: null };
  const SERVICE = 5_000_000;
  const FLOOR = 1_500_000;
  const FEE = 150_000;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
    ledger = testApp.app.get(LedgerService);
    settlement = testApp.app.get(SettlementService);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  beforeEach(async () => {
    await testApp.truncateAll();
  });

  /**
   * Seed a confirmed booking with `depositRial` already captured into escrow,
   * mirroring what a real capture would have left behind.
   */
  async function booked(options: {
    depositRial: number;
    startsInHours: number;
    commissionApplies?: boolean;
  }) {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    const startTime = new Date(Date.now() + options.startsInHours * 3_600_000);

    const reservation = await testApp.dataSource
      .getRepository(Reservation)
      .save({
        id: randomUUID(),
        providerId: provider.id,
        clientId: client.id,
        startTime,
        endTime: new Date(startTime.getTime() + 30 * 60_000),
        totalPriceRial: SERVICE,
        bookingFeeRial: 0,
        totalDurationMin: 30,
        status: ReservationStatus.CONFIRMED,
        holdExpiresAt: null,
        depositFloorBp: 3_000,
        depositRial: options.depositRial,
        guaranteeFeeRial: FEE,
        remainderRial: SERVICE - options.depositRial,
        remainderStatus: RemainderStatus.PENDING,
        commissionRateBp: 1_000,
        commissionApplies: options.commissionApplies ?? true,
        cancelFarHours: 48,
        cancelNearHours: 24,
        cancelMidPenaltyBp: 5_000,
        disputeWindowHours: 24,
        providerCompensationRateBp: 1_000,
      });

    // The capture entry a real booking would have posted.
    await ledger.postStandalone({
      kind: LedgerTransactionKind.BOOKING_CAPTURE,
      idempotencyKey: `capture:${reservation.id}`,
      reservationId: reservation.id,
      legs: [
        {
          kind: LedgerAccountKind.CASH_VANDAR,
          ...platform,
          amountRial: options.depositRial + FEE,
        },
        {
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: reservation.id,
          amountRial: -options.depositRial,
        },
        {
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
          amountRial: -FEE,
        },
      ],
    });

    return { provider, client, reservation };
  }

  const clientBalance = (id: string) =>
    ledger.getWalletBalance(LedgerAccountKind.CLIENT_WALLET, id);
  const providerBalance = (id: string) =>
    ledger.getWalletBalance(LedgerAccountKind.PROVIDER_WALLET, id);
  const commissionRevenue = () =>
    ledger.getBalance({
      kind: LedgerAccountKind.REVENUE_COMMISSION,
      ...platform,
    });
  const feeRevenue = () =>
    ledger.getBalance({
      kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
      ...platform,
    });
  const escrowOf = (reservationId: string) =>
    ledger.getBalance({
      kind: LedgerAccountKind.ESCROW,
      ownerType: LedgerOwnerType.RESERVATION,
      ownerId: reservationId,
    });

  function settle(
    reservation: Reservation,
    outcome: never | string,
    now = new Date(),
  ) {
    return testApp.dataSource.transaction((em) =>
      settlement.settle(reservation, outcome as never, now, em),
    );
  }

  describe('the provider earns it', () => {
    it('completed: provider gets the escrow less commission', async () => {
      const { provider, client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: -2,
      });

      await settle(reservation, 'completed');

      // 10% of the 5,000,000 SERVICE price, not of the deposit (§4.3).
      await expect(commissionRevenue()).resolves.toBe(500_000);
      await expect(providerBalance(provider.id)).resolves.toBe(2_000_000);
      await expect(clientBalance(client.id)).resolves.toBe(0);
      await expect(escrowOf(reservation.id)).resolves.toBe(0);
      // The fee was earned at capture and stays earned.
      await expect(feeRevenue()).resolves.toBe(FEE);
    });

    it('client no-show pays the provider exactly like a completed visit', async () => {
      const { provider, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: -2,
      });

      await settle(reservation, 'no_show_client');

      expect(await providerBalance(provider.id)).toBe(2_000_000);
      expect(await commissionRevenue()).toBe(500_000);
    });

    it('takes no commission from a repeat or deeplink client', async () => {
      const { provider, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: -2,
        commissionApplies: false,
      });

      await settle(reservation, 'completed');

      await expect(providerBalance(provider.id)).resolves.toBe(2_500_000);
      await expect(commissionRevenue()).resolves.toBe(0);
    });
  });

  describe('the four cancellation tiers (§3.4)', () => {
    it('more than 48h out: everything back, guarantee fee included', async () => {
      const { provider, client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: 72,
      });

      await settle(reservation, 'client_cancel');

      await expect(clientBalance(client.id)).resolves.toBe(2_500_000 + FEE);
      await expect(providerBalance(provider.id)).resolves.toBe(0);
      // The fee refund reverses the revenue recognised at capture.
      await expect(feeRevenue()).resolves.toBe(0);
    });

    it('24–48h out: half the floor to the provider, fee consumed', async () => {
      const { provider, client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: 36,
      });

      await settle(reservation, 'client_cancel');

      // 50% of the 1,500,000 floor — the doc's 75,000 Toman.
      await expect(providerBalance(provider.id)).resolves.toBe(750_000);
      await expect(clientBalance(client.id)).resolves.toBe(1_750_000);
      await expect(feeRevenue()).resolves.toBe(FEE);
    });

    it('under 24h: the whole floor to the provider', async () => {
      const { provider, client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: 6,
      });

      await settle(reservation, 'client_cancel');

      await expect(providerBalance(provider.id)).resolves.toBe(FLOOR);
      await expect(clientBalance(client.id)).resolves.toBe(1_000_000);
    });

    it('a full prepayer loses only 15% cancelling at 30 hours', async () => {
      // §3.3's worked comparison: the old policy took 50% here.
      const { provider, client, reservation } = await booked({
        depositRial: SERVICE,
        startsInHours: 30,
      });

      await settle(reservation, 'client_cancel');

      await expect(providerBalance(provider.id)).resolves.toBe(750_000);
      await expect(clientBalance(client.id)).resolves.toBe(SERVICE - 750_000);
    });

    it('every Rial above the floor comes back even on the harshest tier', async () => {
      const { client, reservation } = await booked({
        depositRial: SERVICE,
        startsInHours: 1,
      });

      await settle(reservation, 'client_cancel');

      await expect(clientBalance(client.id)).resolves.toBe(SERVICE - FLOOR);
    });
  });

  describe('provider fault (§6.6)', () => {
    it('refunds everything and charges compensation to the PROVIDER', async () => {
      const { provider, client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: 12,
      });

      await settle(reservation, 'provider_cancel');

      // Deposit + fee + 10% compensation, all to the client.
      await expect(clientBalance(client.id)).resolves.toBe(
        2_500_000 + FEE + 500_000,
      );
      // The compensation comes out of the salon, never out of Vaghty — which
      // is what stops a free cancellation making the guarantee a lie (§4.1).
      await expect(providerBalance(provider.id)).resolves.toBe(-500_000);
      await expect(feeRevenue()).resolves.toBe(0);
    });

    it('lets the provider balance go negative rather than refusing the refund', async () => {
      const { provider, reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: 12,
      });

      await settle(reservation, 'no_show_provider');

      const balance = await providerBalance(provider.id);
      expect(balance).toBeLessThan(0);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('an overturned dispute refunds the client in full', async () => {
      const { client, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: -48,
      });

      await settle(reservation, 'dispute_overturned');

      await expect(clientBalance(client.id)).resolves.toBe(2_500_000 + FEE);
    });
  });

  describe('idempotency and invariants', () => {
    it('settling twice moves the money once', async () => {
      const { provider, reservation } = await booked({
        depositRial: 2_500_000,
        startsInHours: -2,
      });

      const first = await settle(reservation, 'completed');
      const second = await settle(reservation, 'completed');

      expect(first).toBe(true);
      expect(second).toBe(false);
      await expect(providerBalance(provider.id)).resolves.toBe(2_000_000);
    });

    it('records when it settled, which is what makes the second call a no-op', async () => {
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
      });

      await settle(reservation, 'completed');

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: reservation.id });
      expect(saved.settlementSettledAt).not.toBeNull();
      expect(saved.settlementProviderPayableRial).toBe(FLOOR - 500_000);
    });

    it('leaves the ledger balanced after every outcome', async () => {
      for (const outcome of [
        'completed',
        'no_show_client',
        'client_cancel',
        'provider_cancel',
        'no_show_provider',
        'dispute_overturned',
      ]) {
        const { reservation } = await booked({
          depositRial: 2_500_000,
          startsInHours: 36,
        });
        await settle(reservation, outcome);
      }

      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        globalPostingSumRial: 0,
        unbalancedTransactionIds: [],
        driftedAccounts: [],
        healthy: true,
      });
    });

    it('empties escrow for every terminal reservation', async () => {
      const a = await booked({ depositRial: 2_500_000, startsInHours: -2 });
      const b = await booked({ depositRial: 1_500_000, startsInHours: 72 });

      await settle(a.reservation, 'completed');
      await settle(b.reservation, 'client_cancel');

      await expect(escrowOf(a.reservation.id)).resolves.toBe(0);
      await expect(escrowOf(b.reservation.id)).resolves.toBe(0);
    });
  });
});
