import { NotificationsService } from './notifications.service';
import {
  AuthSubjectType,
  Language,
  NotificationTemplate,
} from '../../common/enums';

function makeDeps() {
  const smsProvider = { sendOtp: jest.fn(), sendTemplate: jest.fn() };
  const notificationRepository = {
    insertPending: jest.fn().mockResolvedValue({ id: 'notif-1' }),
  };
  const smsProducer = { enqueue: jest.fn() };
  return { smsProvider, notificationRepository, smsProducer };
}

function makeService(deps: ReturnType<typeof makeDeps>): NotificationsService {
  return new NotificationsService(
    deps.smsProvider,
    deps.notificationRepository as never,
    deps.smsProducer as never,
  );
}

describe('NotificationsService', () => {
  describe('sendOtp — the special-cased, unaudited path', () => {
    it('goes straight to the SMS provider, bypassing the Notification audit row entirely', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await service.sendOtp('+989120000001', '12345', Language.FA);

      expect(deps.smsProvider.sendOtp).toHaveBeenCalledWith(
        '+989120000001',
        '12345',
        Language.FA,
      );
      expect(deps.notificationRepository.insertPending).not.toHaveBeenCalled();
      expect(deps.smsProducer.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('notify — the general audited + queued path', () => {
    it('inserts a pending Notification row THEN enqueues the send by its id', async () => {
      const deps = makeDeps();
      const callOrder: string[] = [];
      deps.notificationRepository.insertPending.mockImplementation(async () => {
        callOrder.push('insert');
        return { id: 'notif-42' };
      });
      deps.smsProducer.enqueue.mockImplementation(async () => {
        callOrder.push('enqueue');
      });
      const service = makeService(deps);

      await service.notify({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.NO_SHOW_RECORDED,
        params: { time: '2026/08/10 09:00' },
      });

      expect(deps.notificationRepository.insertPending).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.NO_SHOW_RECORDED,
        payload: { time: '2026/08/10 09:00' },
      });
      expect(deps.smsProducer.enqueue).toHaveBeenCalledWith('notif-42');
      expect(callOrder).toEqual(['insert', 'enqueue']);
      expect(deps.smsProvider.sendOtp).not.toHaveBeenCalled();
    });
  });
});
