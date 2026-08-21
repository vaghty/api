import { JwtService } from '@nestjs/jwt';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { PayoutsService } from '../../src/modules/payouts/payouts.service';
import { PayoutRepository } from '../../src/modules/payouts/repositories/payout.repository';
import { Payout } from '../../src/modules/payouts/entities/payout.entity';
import { PayoutLineItem } from '../../src/modules/payouts/entities/payout-line-item.entity';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { Dispute } from '../../src/modules/reservations/entities/dispute.entity';
import {
  DisputeResolution,
  DisputeStatus,
  ReservationStatus,
} from '../../src/common/enums';
import { toPayoutPeriod } from '../../src/modules/payouts/payout-period.util';

jest.setTimeout(120_000);

/**
 * The payable-set decision (docs/roadmap.md §14) is the money-correctness
 * heart of the payout system: completed and undisputed/upheld no-shows pay,
 * everything else (provider cancellations/no-shows, client cancellations,
 * open or overturned disputes) never does. Reservations are seeded directly
 * against the entities (bypassing the whole booking flow) so every status +
 * dispute combination can be constructed precisely.
 */
describe('payout aggregation — payable-set correctness', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;

  const period = toPayoutPeriod('2026-08-01', '2026-08-15');

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  let seedOffsetMinutes = 0;

  async function seedReservation(
    providerId: string,
    clientId: string,
    status: ReservationStatus,
    amountRial: number,
    /**
     * The provider's settled share. Defaults to the full amount; pass 0 for
     * an outcome that settles nothing to the provider (an early client
     * cancellation, where the four-tier policy charges no penalty).
     */
    settlementProviderPayableRial: number = amountRial,
  ): Promise<Reservation> {
    const repo = testApp.dataSource.getRepository(Reservation);
    // A small monotonic offset — every seeded reservation must land inside
    // the 14-day period (2026-08-01..2026-08-15) for findPayableInPeriod's
    // end_time filter to see it at all. None of these statuses are
    // held/confirmed, so the exclusion constraint never applies regardless
    // of overlap; the increment is only for readable, distinct timestamps.
    seedOffsetMinutes += 60;
    const startTime = new Date(
      new Date('2026-08-05T00:00:00Z').getTime() + seedOffsetMinutes * 60_000,
    );
    const endTime = new Date(startTime.getTime() + 30 * 60_000);
    return repo.save(
      repo.create({
        providerId,
        clientId,
        startTime,
        endTime,
        totalPriceRial: amountRial,
        // NOT NULL since the platform fee was introduced; this spec predates
        // it and the value is irrelevant to which rows are payable.
        bookingFeeRial: 0,
        // findPayableInPeriod requires a settled provider share. Nothing in
        // the app writes this column yet (docs/api-gap.md §2.1 — the payout
        // cron consequently finds nothing, always), so the fixture supplies
        // it directly: this spec is about WHICH rows are payable, not about
        // the settlement wiring that will populate the column in F5.
        settlementProviderPayableRial,
        totalDurationMin: 30,
        status,
      }),
    );
  }

  async function seedDispute(
    reservation: Reservation,
    clientId: string,
    status: DisputeStatus,
    resolution: DisputeResolution | null,
  ): Promise<Dispute> {
    const repo = testApp.dataSource.getRepository(Dispute);
    return repo.save(
      repo.create({
        reservationId: reservation.id,
        raisedByClientId: clientId,
        reason: 'test dispute',
        status,
        resolution,
        resolvedAt: status === DisputeStatus.RESOLVED ? new Date() : null,
      }),
    );
  }

  it('only completed / undisputed-or-upheld no-shows are payable; provider cancellations, no-shows, client cancellations, open and overturned disputes are excluded', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();

    const completed = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.COMPLETED,
      100_000,
    );
    const noShowNoDispute = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.NO_SHOW_CLIENT,
      200_000,
    );
    const noShowUpheld = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.NO_SHOW_CLIENT,
      300_000,
    );
    const noShowOverturned = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.NO_SHOW_CLIENT,
      400_000,
    );
    const noShowOpenDispute = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.NO_SHOW_CLIENT,
      500_000,
    );
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.CANCELLED_PROVIDER,
      600_000,
    );
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.CANCELLED_CLIENT,
      700_000,
      // Early cancellation: no penalty, so nothing is owed to the
      // provider. A LATE cancellation would settle a penalty and would
      // legitimately appear in a payout.
      0,
    );
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.NO_SHOW_PROVIDER,
      800_000,
    );

    await seedDispute(
      noShowUpheld,
      client.id,
      DisputeStatus.RESOLVED,
      DisputeResolution.UPHELD,
    );
    await seedDispute(
      noShowOverturned,
      client.id,
      DisputeStatus.RESOLVED,
      DisputeResolution.OVERTURNED,
    );
    await seedDispute(noShowOpenDispute, client.id, DisputeStatus.OPEN, null);

    const payoutsService = testApp.app.get(PayoutsService);
    const result = await payoutsService.runAggregation(period);

    expect(result.createdCount).toBe(1); // one provider, one new payout
    const payout = result.payouts[0];
    const payoutRepository = testApp.app.get(PayoutRepository);
    const withLineItems = await payoutRepository.findByIdWithLineItems(
      payout.id,
    );
    const payableReservationIds = (withLineItems?.lineItems ?? [])
      .map((li) => li.reservationId)
      .sort();

    expect(payableReservationIds).toEqual(
      [completed.id, noShowNoDispute.id, noShowUpheld.id].sort(),
    );
    expect(payableReservationIds).not.toContain(noShowOverturned.id);
    expect(payableReservationIds).not.toContain(noShowOpenDispute.id);
    expect(payout.totalAmountRial).toBe(100_000 + 200_000 + 300_000);
  });

  it('running aggregation twice with no new payable reservations creates nothing new (findPayableInPeriod already excludes paid-out rows)', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.COMPLETED,
      100_000,
    );

    const payoutsService = testApp.app.get(PayoutsService);
    const first = await payoutsService.runAggregation(period);
    expect(first.createdCount).toBe(1);

    // The one reservation now has a payout_line_items row, so
    // findPayableInPeriod's own NOT EXISTS clause excludes it entirely on
    // the second pass — byProvider is empty, so BOTH counters are 0, not
    // just createdCount. This is what actually makes double-paying
    // structurally impossible, not merely a same-tally coincidence.
    const second = await payoutsService.runAggregation(period);
    expect(second.createdCount).toBe(0);
    expect(second.alreadyExistingCount).toBe(0);
    expect(second.reservationsAggregated).toBe(0);
  });

  it('a NEW payable reservation for a provider who already has a payout this period is folded into the "already existing" branch, not a duplicate payout', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.COMPLETED,
      100_000,
    );

    const payoutsService = testApp.app.get(PayoutsService);
    const first = await payoutsService.runAggregation(period);
    expect(first.createdCount).toBe(1);

    // A second reservation becomes payable for the SAME provider+period
    // after the first run (e.g. recorded slightly later) — this provider
    // now has both an existing payout AND a fresh payable reservation.
    await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.COMPLETED,
      50_000,
    );

    const second = await payoutsService.runAggregation(period);
    expect(second.createdCount).toBe(0);
    expect(second.alreadyExistingCount).toBe(1);

    const payoutRepository = testApp.app.get(PayoutRepository);
    const [existingPayouts] = await payoutRepository.listByProviderPaged(
      provider.id,
      1,
      10,
    );
    expect(existingPayouts).toHaveLength(1); // never a second payout row for the same provider+period
  });

  it('a reservation forced into two payout line items violates the unique index — structurally impossible to double-pay', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    const reservation = await seedReservation(
      provider.id,
      client.id,
      ReservationStatus.COMPLETED,
      100_000,
    );

    const payoutRepository = testApp.dataSource.getRepository(Payout);
    const payoutA = await payoutRepository.save(
      payoutRepository.create({
        providerId: provider.id,
        periodStart: '2026-08-01',
        periodEnd: '2026-08-15',
        totalAmountRial: 100_000,
      }),
    );
    const payoutB = await payoutRepository.save(
      payoutRepository.create({
        providerId: provider.id,
        periodStart: '2026-09-01',
        periodEnd: '2026-09-15',
        totalAmountRial: 100_000,
      }),
    );

    const lineItemRepo = testApp.dataSource.getRepository(PayoutLineItem);
    await lineItemRepo.save(
      lineItemRepo.create({
        payoutId: payoutA.id,
        reservationId: reservation.id,
        amountRial: 100_000,
      }),
    );

    await expect(
      lineItemRepo.save(
        lineItemRepo.create({
          payoutId: payoutB.id,
          reservationId: reservation.id,
          amountRial: 100_000,
        }),
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
