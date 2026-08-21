import { JwtService } from '@nestjs/jwt';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { HoldExpiryProcessor } from '../../src/modules/queue/processors/hold-expiry.processor';
import { OutcomeDefaultProcessor } from '../../src/modules/queue/processors/outcome-default.processor';
import { SmsProcessor } from '../../src/modules/queue/processors/sms.processor';
import { NotificationRepository } from '../../src/modules/notifications/repositories/notification.repository';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import {
  AuthSubjectType,
  NotificationStatus,
  NotificationTemplate,
  ReservationStatus,
} from '../../src/common/enums';
import { SMS_PROVIDER } from '../../src/common/interfaces/sms-provider.interface';

jest.setTimeout(120_000);

/**
 * Every queue processor's own idempotency check ("is this row still in the
 * state a fresh job would expect?") against a REAL, already-resolved row —
 * proving each processor is a clean no-op on a second/late delivery rather
 * than relying on unit-test mocks to assert the right repository calls
 * happened.
 */
describe('queue processor idempotency (against real, already-resolved rows)', () => {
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

  it('HoldExpiryProcessor no-ops on an already-CONFIRMED reservation', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    const repo = testApp.dataSource.getRepository(Reservation);
    const reservation = await repo.save(
      repo.create({
        providerId: provider.id,
        clientId: client.id,
        startTime: new Date('2026-08-10T09:00:00Z'),
        endTime: new Date('2026-08-10T09:30:00Z'),
        totalPriceRial: 100_000,
        totalDurationMin: 30,
        status: ReservationStatus.CONFIRMED,
      }),
    );

    const processor = testApp.app.get(HoldExpiryProcessor);
    await processor.process({
      data: { reservationId: reservation.id },
    } as never);

    const after = await repo.findOneOrFail({ where: { id: reservation.id } });
    expect(after.status).toBe(ReservationStatus.CONFIRMED);
  });

  it('OutcomeDefaultProcessor no-ops on an already-terminal (COMPLETED) reservation', async () => {
    const provider = await fixtures.createApprovedProvider();
    const client = await fixtures.createClient();
    const repo = testApp.dataSource.getRepository(Reservation);
    const reservation = await repo.save(
      repo.create({
        providerId: provider.id,
        clientId: client.id,
        startTime: new Date('2026-08-10T09:00:00Z'),
        endTime: new Date('2026-08-10T09:30:00Z'),
        totalPriceRial: 100_000,
        totalDurationMin: 30,
        status: ReservationStatus.COMPLETED,
        outcomeRecordedAt: new Date('2026-08-10T10:00:00Z'),
      }),
    );

    const processor = testApp.app.get(OutcomeDefaultProcessor);
    await processor.process({
      data: { reservationId: reservation.id },
    } as never);

    const after = await repo.findOneOrFail({ where: { id: reservation.id } });
    expect(after.status).toBe(ReservationStatus.COMPLETED);
  });

  it('SmsProcessor no-ops on an already-SENT notification — never calls the SMS provider again', async () => {
    const client = await fixtures.createClient();
    const notificationRepository = testApp.app.get(NotificationRepository);
    const notification = await notificationRepository.insertPending({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: client.id,
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: { time: '09:00' },
    });
    await notificationRepository.markSent(notification.id);

    const smsProvider = testApp.app.get(SMS_PROVIDER);
    const sendSpy = jest.spyOn(smsProvider, 'sendTemplate');

    const processor = testApp.app.get(SmsProcessor);
    await processor.process({
      data: { notificationId: notification.id },
      opts: { attempts: 5 },
      attemptsMade: 1,
    } as never);

    expect(sendSpy).not.toHaveBeenCalled();
    const after = await notificationRepository.findById(notification.id);
    expect(after?.status).toBe(NotificationStatus.SENT);
    sendSpy.mockRestore();
  });
});
