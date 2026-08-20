import { RemindersProcessor } from './reminders.processor';
import {
  AuthSubjectType,
  NotificationTemplate,
  ReservationStatus,
} from '../../../common/enums';

function makeDeps() {
  const reservationRepository = { findByIdWithDetails: jest.fn() };
  const notificationsService = { notify: jest.fn() };
  return { reservationRepository, notificationsService };
}

function makeProcessor(deps: ReturnType<typeof makeDeps>): RemindersProcessor {
  return new RemindersProcessor(
    deps.reservationRepository as never,
    deps.notificationsService as never,
  );
}

function makeJob(reservationId: string, kind: 't24' | 't2') {
  return { data: { reservationId, kind } } as never;
}

describe('RemindersProcessor', () => {
  it('a vanished reservation is a no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.findByIdWithDetails.mockResolvedValue(null);
    const processor = makeProcessor(deps);
    await processor.process(makeJob('res-1', 't24'));
    expect(deps.notificationsService.notify).not.toHaveBeenCalled();
  });

  it('a cancelled reservation (job fired anyway despite cancelBoth) is a no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.findByIdWithDetails.mockResolvedValue({
      status: ReservationStatus.CANCELLED_CLIENT,
    });
    const processor = makeProcessor(deps);
    await processor.process(makeJob('res-1', 't24'));
    expect(deps.notificationsService.notify).not.toHaveBeenCalled();
  });

  it("kind='t24' sends REMINDER_24H with the provider name and Tehran HH:mm", async () => {
    const deps = makeDeps();
    deps.reservationRepository.findByIdWithDetails.mockResolvedValue({
      status: ReservationStatus.CONFIRMED,
      clientId: 'client-1',
      startTime: new Date('2026-08-10T05:30:00Z'), // 09:00 Tehran
      provider: { displayName: 'Sara' },
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1', 't24'));

    expect(deps.notificationsService.notify).toHaveBeenCalledWith({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: 'client-1',
      template: NotificationTemplate.REMINDER_24H,
      params: { providerName: 'Sara', time: '09:00' },
    });
  });

  it("kind='t2' sends REMINDER_2H", async () => {
    const deps = makeDeps();
    deps.reservationRepository.findByIdWithDetails.mockResolvedValue({
      status: ReservationStatus.CONFIRMED,
      clientId: 'client-1',
      startTime: new Date('2026-08-10T05:30:00Z'),
      provider: { displayName: 'Sara' },
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1', 't2'));

    expect(deps.notificationsService.notify).toHaveBeenCalledWith(
      expect.objectContaining({ template: NotificationTemplate.REMINDER_2H }),
    );
  });
});
