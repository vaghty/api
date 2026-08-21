import request from 'supertest';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';

jest.setTimeout(120_000);

/**
 * Regression test for a real concurrency bug found via scripts/load/otp-under-load.load.ts:
 * OtpService.issue() used to check the per-phone hourly count and then insert
 * a new code as two unsynchronized steps — under genuine concurrent requests,
 * many could all read the count before any of them inserted, so the cap
 * (THROTTLE_OTP_PER_PHONE_PER_HOUR) was bypassed (observed directly: 15
 * concurrent requests against a 5/hour cap produced 15 rows, not 5). The fix
 * wraps the count-check + insert in one transaction serialized by a Postgres
 * advisory lock keyed on the phone (see otp.service.ts) — this test proves
 * it holds against a real database under real concurrency, which a mocked
 * unit test cannot: mocks execute callbacks sequentially by construction and
 * would pass even with the bug still present.
 */
describe('OTP per-phone rate limit under real concurrency', () => {
  let infra: TestInfra;
  let testApp: TestApp;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra, {
      env: { THROTTLE_OTP_PER_IP_PER_HOUR: '100000' }, // isolate the per-phone layer from the per-IP layer for this test
    });
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  it('never creates more OTP code rows than THROTTLE_OTP_PER_PHONE_PER_HOUR, no matter how many requests race', async () => {
    const phone = '09121110002';
    const concurrentAttempts = 15; // 3x the default cap of 5

    const results = await Promise.allSettled(
      Array.from({ length: concurrentAttempts }, () =>
        request(testApp.app.getHttpServer())
          .post('/api/v1/auth/otp/request')
          .send({ phone, role: 'client' }),
      ),
    );

    const statuses = results.map((r) =>
      r.status === 'fulfilled' ? r.value.status : -1,
    );
    const successes = statuses.filter((s) => s === 201).length;
    const throttled = statuses.filter((s) => s === 429).length;

    expect(successes + throttled).toBe(concurrentAttempts);
    expect(successes).toBeLessThanOrEqual(5); // the default THROTTLE_OTP_PER_PHONE_PER_HOUR

    const rows = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS count FROM otp_codes WHERE phone = $1`,
      ['+989121110002'],
    );
    expect(rows[0].count).toBeLessThanOrEqual(5);
    expect(rows[0].count).toBe(successes); // every successful request produced exactly one row, never more
  });
});
