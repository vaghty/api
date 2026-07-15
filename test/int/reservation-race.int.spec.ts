import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { DateTime } from 'luxon';
import { startTestInfra, stopTestInfra, TestInfra } from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';

jest.setTimeout(180_000);

/**
 * THE non-negotiable test (docs/roadmap.md §11 DoD / §H): proves the
 * three-layer no-double-booking defense (application availability check ->
 * Redis NX lock -> Postgres exclusion constraint) actually holds under real
 * concurrent load against a real Postgres + real Redis, not mocks. Loops 10
 * inner iterations — each against a FRESH provider, so iterations can never
 * interfere with each other — instead of relying on a human re-running the
 * whole suite 10 times by hand; this makes "green 10 consecutive runs" a
 * single deterministic CI execution.
 */
describe('reservation hold race (non-negotiable)', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;

  // Fixed slot, 5 days out — comfortably inside MIN_LEAD_TIME_MINUTES and
  // MAX_BOOKING_HORIZON_DAYS no matter when this suite actually runs, and
  // safe to reuse across all 10 iterations since each uses its own provider
  // (the exclusion constraint is scoped per-provider).
  const startTime = DateTime.now()
    .setZone('Asia/Tehran')
    .plus({ days: 5 })
    .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
    .toUTC()
    .toISO() as string;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  it('exactly one of 20 concurrent holds on the identical slot succeeds, every time, across 10 iterations', async () => {
    for (let iteration = 0; iteration < 10; iteration++) {
      const provider = await fixtures.createApprovedProvider();
      await fixtures.createFullWeekWorkingHours(provider.id);
      const service = await fixtures.createService(provider.id, { durationMin: 30 });

      const tokens = Array.from({ length: 20 }, () =>
        fixtures.mintAccessToken({
          sub: randomUUID(),
          role: 'client',
          phone: `+9893${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
        }),
      );

      const responses = await Promise.allSettled(
        tokens.map((token) =>
          request(testApp.app.getHttpServer())
            .post('/api/v1/reservations')
            .set('Authorization', `Bearer ${token}`)
            .send({
              providerUsername: provider.username,
              serviceIds: [service.id],
              startTime,
            }),
        ),
      );

      const statuses = responses.map((r) =>
        r.status === 'fulfilled' ? r.value.status : -1,
      );

      const successes = statuses.filter((s) => s === 201);
      const conflicts = statuses.filter((s) => s === 409);
      const serverErrors = statuses.filter((s) => s >= 500);

      expect({
        iteration,
        successes: successes.length,
        conflicts: conflicts.length,
        serverErrors: serverErrors.length,
      }).toEqual({
        iteration,
        successes: 1,
        conflicts: 19,
        serverErrors: 0,
      });

      // Every 409 must be specifically SLOT_UNAVAILABLE, not some other
      // conflict this test would otherwise mask.
      for (const r of responses) {
        if (r.status === 'fulfilled' && r.value.status === 409) {
          expect(r.value.body.error.code).toBe('SLOT_UNAVAILABLE');
        }
      }

      const heldCount = await testApp.dataSource.query(
        `SELECT COUNT(*)::int AS count FROM reservations WHERE provider_id = $1 AND status = 'held'`,
        [provider.id],
      );
      expect(heldCount[0].count).toBe(1);
    }
  });
});
