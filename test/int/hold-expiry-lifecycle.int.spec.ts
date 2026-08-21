import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { DateTime } from 'luxon';
import Redis from 'ioredis';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { waitFor } from '../support/wait-for';

jest.setTimeout(120_000);

/**
 * One of the roadmap's explicitly-sanctioned "real-timer queue tests with
 * short TTLs" (docs/roadmap.md §H DoD: "no arbitrary sleeps except real-timer
 * queue tests with short TTLs"). HOLD_TTL_SECONDS is overridden to 2s for
 * this suite only, and the test really waits for the real BullMQ delayed job
 * to fire against real Redis — this is exactly the scenario a mock can't
 * prove.
 */
describe('hold-expiry lifecycle', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let redis: Redis;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra, { env: { HOLD_TTL_SECONDS: '2' } });
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
    redis = new Redis(infra.redisUrl);
  });

  afterAll(async () => {
    await redis.quit();
    await testApp.close();
    await stopTestInfra(infra);
  });

  it('an unpaid hold expires on its own, releases the Redis lock, and frees the slot for a new booking', async () => {
    const provider = await fixtures.createApprovedProvider();
    await fixtures.createFullWeekWorkingHours(provider.id);
    const service = await fixtures.createService(provider.id, {
      durationMin: 30,
    });
    const clientA = await fixtures.createClient();
    const tokenA = fixtures.mintAccessToken({
      sub: clientA.id,
      role: 'client',
      phone: clientA.phone,
    });

    const startTime = DateTime.now()
      .setZone('Asia/Tehran')
      .plus({ days: 5 })
      .set({ hour: 13, minute: 0, second: 0, millisecond: 0 })
      .toUTC()
      .toISO() as string;

    const holdRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        providerUsername: provider.username,
        serviceIds: [service.id],
        startTime,
      });
    expect(holdRes.status).toBe(201);
    const reservationId = holdRes.body.id;

    const slotKey = `slot:${provider.id}:${new Date(startTime).toISOString()}`;
    const lockedBy = await redis.get(slotKey);
    expect(lockedBy).toBe(reservationId);

    // Real wait for the real delayed BullMQ job to fire (2s TTL + generous margin).
    await waitFor(
      async () => {
        const rows = await testApp.dataSource.query(
          `SELECT status FROM reservations WHERE id = $1`,
          [reservationId],
        );
        return rows[0]?.status === 'cancelled_client';
      },
      {
        timeoutMs: 15_000,
        intervalMs: 250,
        message: 'hold never expired to cancelled_client',
      },
    );

    await waitFor(async () => (await redis.get(slotKey)) === null, {
      timeoutMs: 5_000,
      message: 'Redis slot lock was never released',
    });

    // The slot is bookable again by a different client.
    const clientB = await fixtures.createClient();
    const tokenB = fixtures.mintAccessToken({
      sub: clientB.id,
      role: 'client',
      phone: clientB.phone,
    });
    const rebookRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        providerUsername: provider.username,
        serviceIds: [service.id],
        startTime,
      });
    expect(rebookRes.status).toBe(201);
  });
});
