import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { EntityManager } from 'typeorm';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { WorkingHoursRepository } from '../../src/modules/providers/repositories/working-hours.repository';
import { WorkingHours } from '../../src/modules/providers/entities/working-hours.entity';

jest.setTimeout(120_000);

/**
 * Proves WorkingHoursRepository.replaceAllForProvider's delete-then-insert
 * is genuinely atomic: a failure INSIDE the transaction, after the delete
 * has already run, must roll the delete back too — not leave the provider
 * with an empty template. The spy calls through to a REAL delete against the
 * transaction's own EntityManager before throwing, so this exercises real
 * Postgres rollback rather than merely skipping the repository call.
 */
describe('working-hours PUT — transactional bulk replace', () => {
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

  it('a crash between delete and insert leaves the ORIGINAL template fully intact', async () => {
    const provider = await fixtures.createPendingProvider();
    const token = fixtures.mintAccessToken({
      sub: provider.id,
      role: 'provider',
      phone: provider.phone,
    });

    const original = await request(testApp.app.getHttpServer())
      .put('/api/v1/providers/me/working-hours')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ranges: [
          { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
          { dayOfWeek: 1, startTime: '15:00', endTime: '20:00' },
        ],
      });
    expect(original.status).toBe(200);

    const repository = testApp.app.get(WorkingHoursRepository);
    const spy = jest
      .spyOn(repository, 'replaceAllForProvider')
      .mockImplementationOnce(
        async (providerId: string, _rows, em: EntityManager) => {
          // Real delete against the REAL transaction manager — this is what
          // must be rolled back — then a crash before the insert half runs.
          await em.getRepository(WorkingHours).delete({ providerId });
          throw new Error('simulated crash after delete, before insert');
        },
      );

    const crashed = await request(testApp.app.getHttpServer())
      .put('/api/v1/providers/me/working-hours')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ranges: [{ dayOfWeek: 2, startTime: '09:00', endTime: '17:00' }],
      });
    expect(crashed.status).toBe(500);
    expect(crashed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    spy.mockRestore();

    const after = await request(testApp.app.getHttpServer())
      .get('/api/v1/providers/me/working-hours')
      .set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(200);
    const day1 = after.body.find(
      (d: { dayOfWeek: number }) => d.dayOfWeek === 1,
    );
    expect(day1.ranges).toHaveLength(2); // the original split-day template, untouched
    const day2 = after.body.find(
      (d: { dayOfWeek: number }) => d.dayOfWeek === 2,
    );
    expect(day2.ranges).toHaveLength(0); // the crashed write never landed
  });
});
