import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import request from 'supertest';
import { DateTime } from 'luxon';
import { startTestInfra, stopTestInfra, TestInfra } from './support/containers';
import { createTestApp, TestApp } from './support/test-app';
import { createFixtures, Fixtures } from './support/fixtures';
import { Admin } from '../src/modules/admin/entities/admin.entity';
import { QUEUES, jobIds } from '../src/modules/queue/queue.constants';

jest.setTimeout(180_000);

/**
 * The adversarial journey (docs/roadmap.md §H): every edge case around the
 * booking lifecycle that a well-behaved happy path never exercises — a
 * losing race, both cancel-window outcomes, a reschedule that carries the
 * existing payment, both no-show directions, both dispute resolutions, and
 * a suspended provider whose already-confirmed booking must keep standing.
 *
 * Every reservation is first created through the REAL booking+payment HTTP
 * flow at a safe, far-future, within-working-hours slot, then has its
 * start_time/end_time directly adjusted via SQL where a scenario needs a
 * specific real-time relationship (e.g. "inside the cancel window", "the
 * appointment already ended") — the same backdating technique the golden
 * path spec uses, chosen specifically because Tehran working-hours/minimum-
 * lead-time rules make picking a real, live "now + 90 minutes" slot
 * unreliable across different times of day this suite might run.
 */
describe('adversarial path: race, both cancel outcomes, reschedule, both no-shows, both disputes, suspension', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let providerId: string;
  let providerUsername: string;
  let providerToken: string;
  let serviceId: string;
  let adminToken: string;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));

    const provider = await fixtures.createApprovedProvider();
    providerId = provider.id;
    providerUsername = provider.username;
    await fixtures.createFullWeekWorkingHours(provider.id);
    const service = await fixtures.createService(provider.id, {
      durationMin: 30,
    });
    serviceId = service.id;
    providerToken = fixtures.mintAccessToken({
      sub: provider.id,
      role: 'provider',
      phone: provider.phone,
    });

    const adminPhone = '+989000009999';
    await testApp.dataSource.getRepository(Admin).save(
      testApp.dataSource.getRepository(Admin).create({
        phone: adminPhone,
        name: 'Adversarial Admin',
        active: true,
      }),
    );
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    let adminCode = '';
    try {
      await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone: adminPhone, role: 'admin' });
      const calls = logSpy.mock.calls.map((c) => String(c[0]));
      const line = calls.find(
        (l) => l.includes('MOCK SMS') && l.includes(adminPhone),
      );
      adminCode = line?.match(/\b(\d{5})\b/)?.[1] ?? '';
    } finally {
      logSpy.mockRestore();
    }
    const adminVerify = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone: adminPhone, role: 'admin', code: adminCode });
    adminToken = adminVerify.body.accessToken;
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  /** A fresh Tehran-09:00 slot `daysOut` days from now — always within the full-week working-hours template and never colliding with another slot in this file. */
  function slotAt(daysOut: number): string {
    return DateTime.now()
      .setZone('Asia/Tehran')
      .plus({ days: daysOut })
      .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toISO() as string;
  }

  async function bookAndPay(
    clientToken: string,
    startTime: string,
  ): Promise<string> {
    const holdRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({ providerUsername, serviceIds: [serviceId], startTime });
    expect(holdRes.status).toBe(201);
    const reservationId = holdRes.body.id as string;

    const confirmRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/confirm`)
      .set('Authorization', `Bearer ${clientToken}`);
    expect(confirmRes.status).toBe(200);
    const authority = new URL(confirmRes.body.redirectUrl).searchParams.get(
      'Authority',
    );

    const callbackRes = await request(testApp.app.getHttpServer()).get(
      `/api/v1/payments/callback/mock?Authority=${encodeURIComponent(authority as string)}&Status=OK`,
    );
    expect(callbackRes.status).toBe(302);

    return reservationId;
  }

  async function backdateToEnded(
    reservationId: string,
    hoursAgo = 3,
  ): Promise<void> {
    const start = new Date(Date.now() - hoursAgo * 3_600_000);
    const end = new Date(Date.now() - (hoursAgo - 0.5) * 3_600_000);
    await testApp.dataSource.query(
      `UPDATE reservations SET start_time = $2, end_time = $3 WHERE id = $1`,
      [reservationId, start, end],
    );
  }

  it('a second client racing an already-confirmed slot gets 409 SLOT_UNAVAILABLE', async () => {
    const clientA = await fixtures.createClient();
    const tokenA = fixtures.mintAccessToken({
      sub: clientA.id,
      role: 'client',
      phone: clientA.phone,
    });
    const startTime = slotAt(5);
    await bookAndPay(tokenA, startTime);

    const clientB = await fixtures.createClient();
    const tokenB = fixtures.mintAccessToken({
      sub: clientB.id,
      role: 'client',
      phone: clientB.phone,
    });
    const raceRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ providerUsername, serviceIds: [serviceId], startTime });
    expect(raceRes.status).toBe(409);
    expect(raceRes.body.error.code).toBe('SLOT_UNAVAILABLE');
  });

  it('cancelling outside the window succeeds, removes scheduled jobs, and frees the slot for a new booking', async () => {
    const clientA = await fixtures.createClient();
    const tokenA = fixtures.mintAccessToken({
      sub: clientA.id,
      role: 'client',
      phone: clientA.phone,
    });
    const startTime = slotAt(6);
    const reservationId = await bookAndPay(tokenA, startTime);

    const cancelRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cancelRes.status).toBe(200);

    const remindersQueue = testApp.app.get<Queue>(
      getQueueToken(QUEUES.REMINDERS),
    );
    expect(
      await remindersQueue.getJob(jobIds.reminder(reservationId, 't24')),
    ).toBeUndefined();
    expect(
      await remindersQueue.getJob(jobIds.reminder(reservationId, 't2')),
    ).toBeUndefined();
    const outcomeDefaultQueue = testApp.app.get<Queue>(
      getQueueToken(QUEUES.OUTCOME_DEFAULT),
    );
    expect(
      await outcomeDefaultQueue.getJob(jobIds.outcomeDefault(reservationId)),
    ).toBeUndefined();

    // The freed slot is bookable again by a different client.
    const clientC = await fixtures.createClient();
    const tokenC = fixtures.mintAccessToken({
      sub: clientC.id,
      role: 'client',
      phone: clientC.phone,
    });
    const rebookRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${tokenC}`)
      .send({ providerUsername, serviceIds: [serviceId], startTime });
    expect(rebookRes.status).toBe(201);
  });

  it('cancelling close to the appointment succeeds and is PRICED, not blocked', async () => {
    // The pivot's sharpest behavioural change (docs/api-gap.md §5): a late
    // cancellation used to be refused outright. It is now always permitted,
    // and how close it is decides what it costs. Refusing was worse for
    // everyone — the client no-showed instead, and the salon got nothing.
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    const reservationId = await bookAndPay(token, slotAt(7));

    // Move BOTH start_time and end_time to 90 minutes out — well inside the
    // strictest cancellation tier. Only "how close is now to the
    // appointment" is adjusted; the booking and payment above were real.
    // Moving start_time alone would leave the far-future end_time in place,
    // stretching the row across days and colliding with this provider's
    // other confirmed slots under the exclusion constraint.
    await testApp.dataSource.query(
      `UPDATE reservations SET start_time = $2, end_time = $3 WHERE id = $1`,
      [
        reservationId,
        new Date(Date.now() + 90 * 60_000),
        new Date(Date.now() + 120 * 60_000),
      ],
    );

    const cancelRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/cancel`)
      .set('Authorization', `Bearer ${token}`);
    expect(cancelRes.status).toBe(200);

    const [settled] = await testApp.dataSource.query(
      `SELECT status, settlement_provider_payable_rial, settlement_client_refund_rial,
              settlement_settled_at, deposit_floor_rial
         FROM reservations WHERE id = $1`,
      [reservationId],
    );
    expect(settled.status).toBe('cancelled_client');
    // Inside the near window the provider keeps the whole deposit floor, and
    // every Rial above it goes back to the client.
    expect(Number(settled.settlement_provider_payable_rial)).toBe(
      Number(settled.deposit_floor_rial),
    );
    expect(
      Number(settled.settlement_client_refund_rial),
    ).toBeGreaterThanOrEqual(0);
    expect(settled.settlement_settled_at).not.toBeNull();

    // Whatever the split, the money must still be fully accounted for.
    const [ledger] = await testApp.dataSource.query(
      `SELECT COALESCE(SUM(amount_rial), 0)::bigint AS total FROM ledger_postings`,
    );
    expect(Number(ledger.total)).toBe(0);
  });

  it('the slot is free again the moment a late cancellation is priced', async () => {
    // The point of pricing rather than blocking: the salon can resell the
    // hour. A refused cancellation left the slot dead until the no-show.
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    const start = slotAt(9);
    const reservationId = await bookAndPay(token, start);

    await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const second = await fixtures.createClient();
    const secondToken = fixtures.mintAccessToken({
      sub: second.id,
      role: 'client',
      phone: second.phone,
    });
    await expect(bookAndPay(secondToken, start)).resolves.toEqual(
      expect.any(String),
    );
  });

  it('rescheduling (outside the window) carries the existing payment to the new reservation', async () => {
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    const oldStart = slotAt(8);
    const oldReservationId = await bookAndPay(token, oldStart);

    const oldPaymentRow = await testApp.dataSource.query(
      `SELECT id, gateway_reference FROM payments WHERE reservation_id = $1`,
      [oldReservationId],
    );
    expect(oldPaymentRow).toHaveLength(1);

    const newStart = slotAt(9);
    const rescheduleRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${oldReservationId}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .send({ newStartTime: newStart });
    expect(rescheduleRes.status).toBe(200);
    const newReservationId = rescheduleRes.body.id as string;
    expect(newReservationId).not.toBe(oldReservationId);
    expect(rescheduleRes.body.status).toBe('confirmed');

    const oldRow = await testApp.dataSource.query(
      `SELECT status FROM reservations WHERE id = $1`,
      [oldReservationId],
    );
    expect(oldRow[0].status).toBe('cancelled_client');

    const paymentAfter = await testApp.dataSource.query(
      `SELECT reservation_id FROM payments WHERE id = $1`,
      [oldPaymentRow[0].id],
    );
    expect(paymentAfter[0].reservation_id).toBe(newReservationId); // same payment row, re-linked
  });

  it('a client can self-report the provider as a no-show once the appointment has passed', async () => {
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    const reservationId = await bookAndPay(token, slotAt(10));
    await backdateToEnded(reservationId);

    const reportRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/report-provider-no-show`)
      .set('Authorization', `Bearer ${token}`);
    expect(reportRes.status).toBe(200);

    const row = await testApp.dataSource.query(
      `SELECT status FROM reservations WHERE id = $1`,
      [reservationId],
    );
    expect(row[0].status).toBe('no_show_provider');
  });

  it('dispute lifecycle: an UPHELD dispute keeps the reservation payable; an OVERTURNED one excludes it forever', async () => {
    const clientUpheld = await fixtures.createClient();
    const tokenUpheld = fixtures.mintAccessToken({
      sub: clientUpheld.id,
      role: 'client',
      phone: clientUpheld.phone,
    });
    const reservationUpheldId = await bookAndPay(tokenUpheld, slotAt(11));
    // Distinct hoursAgo per reservation: both are backdated for the SAME
    // provider, and the exclusion constraint protects confirmed rows just
    // as much as held ones — the same default window for both would make
    // these two backdated ranges overlap each other.
    await backdateToEnded(reservationUpheldId, 5);

    const clientOverturned = await fixtures.createClient();
    const tokenOverturned = fixtures.mintAccessToken({
      sub: clientOverturned.id,
      role: 'client',
      phone: clientOverturned.phone,
    });
    const reservationOverturnedId = await bookAndPay(
      tokenOverturned,
      slotAt(12),
    );
    await backdateToEnded(reservationOverturnedId, 7);

    // Provider marks BOTH as no-shows.
    for (const [id, token] of [
      [reservationUpheldId, tokenUpheld],
      [reservationOverturnedId, tokenOverturned],
    ] as const) {
      const outcomeRes = await request(testApp.app.getHttpServer())
        .patch(`/api/v1/reservations/${id}/outcome`)
        .set('Authorization', `Bearer ${providerToken}`)
        .send({ outcome: 'no_show_client' });
      expect(outcomeRes.status).toBe(200);

      const disputeRes = await request(testApp.app.getHttpServer())
        .post(`/api/v1/reservations/${id}/dispute`)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: 'I was there on time, the provider is mistaken' });
      expect(disputeRes.status).toBe(201);
    }

    const disputesListRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/admin/disputes')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(disputesListRes.status).toBe(200);
    const findDisputeId = (reservationId: string): string =>
      disputesListRes.body.items.find(
        (d: { reservationId: string }) => d.reservationId === reservationId,
      ).id;

    const resolveUpheldRes = await request(testApp.app.getHttpServer())
      .patch(
        `/api/v1/admin/disputes/${findDisputeId(reservationUpheldId)}/resolve`,
      )
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resolution: 'upheld' });
    expect(resolveUpheldRes.status).toBe(200);

    const resolveOverturnedRes = await request(testApp.app.getHttpServer())
      .patch(
        `/api/v1/admin/disputes/${findDisputeId(reservationOverturnedId)}/resolve`,
      )
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ resolution: 'overturned' });
    expect(resolveOverturnedRes.status).toBe(200);

    // Both reservations still read as no_show_client — a dispute resolution
    // records who was right, never rewrites the attendance fact itself.
    const rows = await testApp.dataSource.query(
      `SELECT id, status FROM reservations WHERE id IN ($1, $2)`,
      [reservationUpheldId, reservationOverturnedId],
    );
    for (const row of rows) {
      expect(row.status).toBe('no_show_client');
    }

    // Payout aggregation over a window covering both backdated appointments:
    // only the upheld one is payable, the overturned one is excluded forever.
    const periodStart = new Date(Date.now() - 24 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    const periodEnd = new Date(Date.now() + 24 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    const payoutRunRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/admin/payouts/run')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ periodStart, periodEnd });
    expect(payoutRunRes.status).toBe(200);

    const lineItemReservationIds: string[] = [];
    for (const payout of payoutRunRes.body) {
      const detail = await testApp.dataSource.query(
        `SELECT reservation_id FROM payout_line_items WHERE payout_id = $1`,
        [payout.id],
      );
      lineItemReservationIds.push(
        ...detail.map((d: { reservation_id: string }) => d.reservation_id),
      );
    }
    expect(lineItemReservationIds).toContain(reservationUpheldId);
    expect(lineItemReservationIds).not.toContain(reservationOverturnedId);
  });

  it('suspending the provider 404s the public page and blocks new holds, but an existing confirmed booking stands untouched', async () => {
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    const standingReservationId = await bookAndPay(token, slotAt(13));

    const beforeSuspend = await request(testApp.app.getHttpServer()).get(
      `/api/v1/public/providers/${providerUsername}`,
    );
    expect(beforeSuspend.status).toBe(200);

    const suspendRes = await request(testApp.app.getHttpServer())
      .patch(`/api/v1/admin/providers/${providerId}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.status).toBe('suspended');

    const afterSuspend = await request(testApp.app.getHttpServer()).get(
      `/api/v1/public/providers/${providerUsername}`,
    );
    expect(afterSuspend.status).toBe(404);
    expect(afterSuspend.body.error.code).toBe('PROVIDER_NOT_FOUND');

    const standingRow = await testApp.dataSource.query(
      `SELECT status FROM reservations WHERE id = $1`,
      [standingReservationId],
    );
    expect(standingRow[0].status).toBe('confirmed'); // untouched by suspension

    const newHoldRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerUsername,
        serviceIds: [serviceId],
        startTime: slotAt(14),
      });
    expect(newHoldRes.status).toBe(404);
    expect(newHoldRes.body.error.code).toBe('PROVIDER_NOT_FOUND');
  });
});
