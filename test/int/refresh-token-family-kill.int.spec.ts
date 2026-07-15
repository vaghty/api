import { Logger } from '@nestjs/common';
import request from 'supertest';
import { startTestInfra, stopTestInfra, TestInfra } from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';

jest.setTimeout(120_000);

/**
 * Drives the REAL OTP -> session -> refresh HTTP flow (not a hand-signed
 * JWT shortcut) because this spec is specifically about
 * AuthService.refresh()'s rotation and reuse-detection logic, which only
 * exists once a real refresh token has been minted through a real login.
 * The OTP code is scraped from MockSmsProvider's log line, exactly as the
 * roadmap's own note describes ("The OTP E2E flow reads codes straight from
 * these log lines").
 */
describe('refresh-token rotation and family-kill on reuse', () => {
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

  async function loginAndGetCode(phone: string): Promise<void> {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    try {
      const res = await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone, role: 'client' });
      expect(res.status).toBe(201);
    } finally {
      logSpy.mockRestore();
    }
  }

  async function verifyWithScrapedCode(phone: string): Promise<{ accessToken: string; refreshToken: string }> {
    const logged: string[] = [];
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message) => {
        logged.push(String(message));
      });
    let code: string;
    try {
      const res = await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone, role: 'client' });
      expect(res.status).toBe(201);
      const smsLine = logged.find((line) => line.includes('MOCK SMS'));
      const match = smsLine?.match(/\b(\d{5})\b/);
      if (!match) {
        throw new Error(`Could not scrape OTP code from mock SMS log: ${JSON.stringify(logged)}`);
      }
      code = match[1];
    } finally {
      logSpy.mockRestore();
    }

    const verifyRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone, role: 'client', code });
    expect(verifyRes.status).toBe(201);
    return { accessToken: verifyRes.body.accessToken, refreshToken: verifyRes.body.refreshToken };
  }

  it('rotates on refresh; replaying the rotated-away token kills the WHOLE family, including the legitimate new token', async () => {
    const phone = '09121234567';
    const session = await verifyWithScrapedCode(phone);

    // Legitimate rotation #1.
    const rotated = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken });
    expect(rotated.status).toBe(201);
    expect(rotated.body.refreshToken).not.toBe(session.refreshToken);

    // Replay of the now-revoked ORIGINAL token — the classic stolen-token signal.
    const replay = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_INVALID');

    // The token issued by the LEGITIMATE rotation is also now dead — the
    // whole family was killed, not just the replayed one.
    const evenTheNewOneIsDead = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.body.refreshToken });
    expect(evenTheNewOneIsDead.status).toBe(401);
    expect(evenTheNewOneIsDead.body.error.code).toBe('REFRESH_TOKEN_INVALID');
  });
});
