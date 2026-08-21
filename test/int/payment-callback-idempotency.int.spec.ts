import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { DateTime } from 'luxon';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';

jest.setTimeout(120_000);

/**
 * The gateway calling the callback twice for the same Authority (real
 * behavior — Zarinpal itself does this, and users hit back/refresh) must
 * confirm exactly once: one reservation transition, one set of confirmation
 * notifications, and the second call is a pure idempotent no-op
 * (docs/roadmap.md §12 DoD).
 */
describe('payment callback idempotency', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  it('confirms once on the first callback; the second callback changes nothing', async () => {
    const provider = await fixtures.createApprovedProvider();
    await fixtures.createFullWeekWorkingHours(provider.id);
    const service = await fixtures.createService(provider.id, {
      durationMin: 30,
    });
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });

    const startTime = DateTime.now()
      .setZone('Asia/Tehran')
      .plus({ days: 5 })
      .set({ hour: 11, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toISO() as string;

    const holdRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerUsername: provider.username,
        serviceIds: [service.id],
        startTime,
      });
    expect(holdRes.status).toBe(201);
    const reservationId = holdRes.body.id;

    const confirmRes = await request(testApp.app.getHttpServer())
      .post(`/api/v1/reservations/${reservationId}/confirm`)
      .set('Authorization', `Bearer ${token}`);
    expect(confirmRes.status).toBe(200);

    const authority = new URL(confirmRes.body.redirectUrl).searchParams.get(
      'Authority',
    );
    expect(authority).toMatch(/^MOCK-/);

    const callbackUrl = `/api/v1/payments/callback/mock?Authority=${encodeURIComponent(authority as string)}&Status=OK`;

    const firstCallback = await request(testApp.app.getHttpServer()).get(
      callbackUrl,
    );
    expect(firstCallback.status).toBe(302);
    expect(firstCallback.headers.location).toContain('/payment/success');

    const afterFirst = await testApp.dataSource.query(
      `SELECT status FROM reservations WHERE id = $1`,
      [reservationId],
    );
    expect(afterFirst[0].status).toBe('confirmed');

    const paymentAfterFirst = await testApp.dataSource.query(
      `SELECT status FROM payments WHERE reservation_id = $1`,
      [reservationId],
    );
    expect(paymentAfterFirst[0].status).toBe('succeeded');

    const notificationCountAfterFirst = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE recipient_id IN ($1, $2) AND template = 'reservation_confirmed'`,
      [client.id, provider.id],
    );
    expect(notificationCountAfterFirst[0].count).toBe(2); // client + provider, contact exchange

    // Second callback, same authority — idempotent no-op.
    const secondCallback = await request(testApp.app.getHttpServer()).get(
      callbackUrl,
    );
    expect(secondCallback.status).toBe(302);
    expect(secondCallback.headers.location).toContain('/payment/success');

    const afterSecond = await testApp.dataSource.query(
      `SELECT status FROM reservations WHERE id = $1`,
      [reservationId],
    );
    expect(afterSecond[0].status).toBe('confirmed');

    const notificationCountAfterSecond = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE recipient_id IN ($1, $2) AND template = 'reservation_confirmed'`,
      [client.id, provider.id],
    );
    expect(notificationCountAfterSecond[0].count).toBe(2); // unchanged — no duplicate SMS
  });
});
