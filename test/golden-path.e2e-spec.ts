import { Logger } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import request from 'supertest';
import { startTestInfra, stopTestInfra, TestInfra } from './support/containers';
import { createTestApp, TestApp } from './support/test-app';
import { Admin } from '../src/modules/admin/entities/admin.entity';
import { QUEUES, jobIds } from '../src/modules/queue/queue.constants';
import { normalizeIranPhone } from '../src/common/utils/phone.util';

jest.setTimeout(180_000);

/**
 * The golden-path journey (docs/roadmap.md §H): provider signup through a
 * completed, paid-out booking, entirely through real HTTP against the real
 * app — mock SMS/payment adapters only, everything else (Postgres, Redis,
 * BullMQ, the state machine, the queue) is the real thing. This is the
 * single scenario that proves every phase's pieces actually fit together.
 *
 * The reservation's start/end time is deliberately backdated via a direct
 * SQL update AFTER a real booking+payment flow completes, rather than
 * either faking the process clock (risky alongside real I/O/timers) or
 * really waiting out the OUTCOME window in wall-clock time (impractically
 * slow) — the booking and payment are 100% real; only "time has passed
 * since the appointment" is short-circuited.
 */
describe('golden path: signup -> booking -> payment -> outcome -> payout', () => {
  let infra: TestInfra;
  let testApp: TestApp;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  async function requestAndScrapeOtp(
    phone: string,
    role: string,
  ): Promise<string> {
    const logged: string[] = [];
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message) => {
        logged.push(String(message));
      });
    try {
      const res = await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone, role });
      expect(res.status).toBe(201);
    } finally {
      logSpy.mockRestore();
    }
    // Filtered by phone too, not just "MOCK SMS": an unrelated queued send
    // (e.g. a provider_approved notification processed asynchronously by
    // the real BullMQ worker) can land in this same capture window and
    // would otherwise be picked up by a phone-blind .find() first. The log
    // line carries the E.164-normalized phone, not whatever local format
    // the caller passed to the OTP endpoint.
    const normalizedPhone = normalizeIranPhone(phone);
    const smsLine = logged.find(
      (line) => line.includes('MOCK SMS') && line.includes(normalizedPhone),
    );
    const match = smsLine?.match(/\b(\d{5})\b/);
    if (!match) {
      throw new Error(
        `Could not scrape OTP for ${phone}/${role} from: ${JSON.stringify(logged)}`,
      );
    }
    return match[1];
  }

  it('runs the full arc end to end', async () => {
    // 1. Provider signs up via OTP.
    const providerPhone = '09121110001';
    const providerCode = await requestAndScrapeOtp(providerPhone, 'provider');
    const providerVerify = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone: providerPhone, role: 'provider', code: providerCode });
    expect(providerVerify.status).toBe(201);
    expect(providerVerify.body.profileComplete).toBe(false);
    const providerToken = providerVerify.body.accessToken as string;

    // 2. Provider completes their profile: username, a service, full-week hours.
    const username = `golden_sara_${Date.now()}`;
    const usernameRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/providers/me/username')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ username });
    expect(usernameRes.status).toBe(200);

    const serviceRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/providers/me/services')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ name: "Men's Haircut", durationMin: 30, priceRial: 500_000 });
    expect(serviceRes.status).toBe(201);
    const serviceId = serviceRes.body.id as string;

    const workingHoursRes = await request(testApp.app.getHttpServer())
      .put('/api/v1/providers/me/working-hours')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({
        ranges: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          dayOfWeek,
          startTime: '09:00',
          endTime: '20:00',
        })),
      });
    expect(workingHoursRes.status).toBe(200);

    const meRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/providers/me')
      .set('Authorization', `Bearer ${providerToken}`);
    expect(meRes.status).toBe(200);
    const providerId = meRes.body.id as string;

    // 3. Admin (seeded directly — no self-signup) approves the provider.
    const adminPhone = '+989000001234';
    await testApp.dataSource.getRepository(Admin).save(
      testApp.dataSource.getRepository(Admin).create({
        phone: adminPhone,
        name: 'Golden Path Admin',
        active: true,
      }),
    );
    const adminCode = await requestAndScrapeOtp(adminPhone, 'admin');
    const adminVerify = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone: adminPhone, role: 'admin', code: adminCode });
    expect(adminVerify.status).toBe(201);
    const adminToken = adminVerify.body.accessToken as string;

    const approveRes = await request(testApp.app.getHttpServer())
      .patch(`/api/v1/admin/providers/${providerId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('approved');

    const approvalNotificationCount = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE recipient_id = $1 AND template = 'provider_approved'`,
      [providerId],
    );
    expect(approvalNotificationCount[0].count).toBe(1);

    // 4. Client signs up via OTP.
    const clientPhone = '09123330001';
    const clientCode = await requestAndScrapeOtp(clientPhone, 'client');
    const clientVerify = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone: clientPhone, role: 'client', code: clientCode });
    expect(clientVerify.status).toBe(201);
    const clientToken = clientVerify.body.accessToken as string;
    const clientMeRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/clients/me')
      .set('Authorization', `Bearer ${clientToken}`);
    const clientId = clientMeRes.body.id as string;

    // 5. Client browses the now-public profile + availability.
    const profileRes = await request(testApp.app.getHttpServer()).get(
      `/api/v1/public/providers/${username}`,
    );
    expect(profileRes.status).toBe(200);
    expect(
      profileRes.body.services.some((s: { id: string }) => s.id === serviceId),
    ).toBe(true);

    const targetDate = new Date(Date.now() + 5 * 24 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    const availabilityRes = await request(testApp.app.getHttpServer()).get(
      `/api/v1/public/providers/${username}/availability?date=${targetDate}`,
    );
    expect(availabilityRes.status).toBe(200);
    expect(availabilityRes.body.free.length).toBeGreaterThan(0);

    // 6. Client holds the slot.
    const startTime = new Date(`${targetDate}T06:00:00.000Z`).toISOString(); // 09:30 Tehran
    const holdRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({ providerUsername: username, serviceIds: [serviceId], startTime });
    expect(holdRes.status).toBe(201);
    const reservationId = holdRes.body.id as string;

    const holdExpiryQueue = testApp.app.get<Queue>(
      getQueueToken(QUEUES.HOLD_EXPIRY),
    );
    const holdExpiryJob = await holdExpiryQueue.getJob(
      jobIds.holdExpiry(reservationId),
    );
    expect(holdExpiryJob).toBeDefined();

    // 7. Client confirms (creates a payment session) and pays via the mock gateway.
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
    expect(callbackRes.headers.location).toContain('/payment/success');

    // 8. Both sides are notified, both reminders + the outcome-default job scheduled.
    const reservationRow = await testApp.dataSource.query(
      `SELECT status, provider_id, client_id FROM reservations WHERE id = $1`,
      [reservationId],
    );
    expect(reservationRow[0].status).toBe('confirmed');

    const confirmedNotifCount = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE recipient_id IN ($1, $2) AND template = 'reservation_confirmed'`,
      [clientId, providerId],
    );
    expect(confirmedNotifCount[0].count).toBe(2);

    const remindersQueue = testApp.app.get<Queue>(
      getQueueToken(QUEUES.REMINDERS),
    );
    expect(
      await remindersQueue.getJob(jobIds.reminder(reservationId, 't24')),
    ).toBeDefined();
    expect(
      await remindersQueue.getJob(jobIds.reminder(reservationId, 't2')),
    ).toBeDefined();

    const outcomeDefaultQueue = testApp.app.get<Queue>(
      getQueueToken(QUEUES.OUTCOME_DEFAULT),
    );
    expect(
      await outcomeDefaultQueue.getJob(jobIds.outcomeDefault(reservationId)),
    ).toBeDefined();
    expect(
      await holdExpiryQueue.getJob(jobIds.holdExpiry(reservationId)),
    ).toBeUndefined();

    // 9. Backdate the appointment (booking/payment stay 100% real) so the
    // outcome-recording window is already open, without a real wall-clock wait.
    const pastStart = new Date(Date.now() - 3 * 3_600_000);
    const pastEnd = new Date(Date.now() - 2.5 * 3_600_000);
    await testApp.dataSource.query(
      `UPDATE reservations SET start_time = $2, end_time = $3 WHERE id = $1`,
      [reservationId, pastStart, pastEnd],
    );

    const outcomeRes = await request(testApp.app.getHttpServer())
      .patch(`/api/v1/reservations/${reservationId}/outcome`)
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ outcome: 'completed' });
    expect(outcomeRes.status).toBe(200);
    expect(outcomeRes.body.status).toBe('completed');

    // 10. Payout aggregation covers the (backdated) appointment window.
    // A full calendar day on each side (not just a few hours) so
    // periodStart and periodEnd can never collapse onto the same date
    // string regardless of what time of day this test happens to run —
    // runAdHoc rejects periodStart >= periodEnd as VALIDATION_ERROR.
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
    expect(payoutRunRes.body).toHaveLength(1);
    const payoutId = payoutRunRes.body[0].id as string;

    const markPaidRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/admin/payouts/${payoutId}/mark-paid`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(markPaidRes.status).toBe(200);
    expect(markPaidRes.body.status).toBe('paid');

    const payoutSentCount = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE recipient_id = $1 AND template = 'payout_sent'`,
      [providerId],
    );
    expect(payoutSentCount[0].count).toBe(1);

    // 11. Metrics reflect the single completed booking.
    const metricsFrom = new Date(Date.now() - 3_600_000).toISOString();
    const metricsTo = new Date(Date.now() + 3_600_000).toISOString();
    const metricsRes = await request(testApp.app.getHttpServer())
      .get(`/api/v1/admin/metrics?from=${metricsFrom}&to=${metricsTo}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.bookingsCreated).toBe(1);
    expect(metricsRes.body.completionRatePercent).toBe(100);
  });
});
