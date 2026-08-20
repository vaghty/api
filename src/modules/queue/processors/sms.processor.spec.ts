import { SmsProcessor } from './sms.processor';
import {
  AuthSubjectType,
  Language,
  NotificationStatus,
  NotificationTemplate,
} from '../../../common/enums';

jest.mock('../../notifications/sms-templates', () => ({
  renderSms: jest.fn().mockReturnValue('rendered sms body'),
}));

function makeDeps() {
  const notificationRepository = {
    findById: jest.fn(),
    markSent: jest.fn(),
    markFailed: jest.fn(),
  };
  const clientRepository = { findById: jest.fn() };
  const providerRepository = { findById: jest.fn() };
  const adminRepository = { findById: jest.fn() };
  const smsProvider = { sendOtp: jest.fn(), sendTemplate: jest.fn() };
  const i18n = { translate: jest.fn() };
  const config = { getOrThrow: jest.fn().mockReturnValue(Language.FA) };
  return {
    notificationRepository,
    clientRepository,
    providerRepository,
    adminRepository,
    smsProvider,
    i18n,
    config,
  };
}

function makeProcessor(deps: ReturnType<typeof makeDeps>): SmsProcessor {
  return new SmsProcessor(
    deps.notificationRepository as never,
    deps.clientRepository as never,
    deps.providerRepository as never,
    deps.adminRepository as never,
    deps.smsProvider,
    deps.i18n as never,
    deps.config as never,
  );
}

function makeJob(notificationId: string, attemptsMade = 1, attempts = 5) {
  return {
    data: { notificationId },
    opts: { attempts },
    attemptsMade,
  } as never;
}

describe('SmsProcessor', () => {
  it('a notification row that does not exist is a loud failure, not a silent skip', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue(null);
    const processor = makeProcessor(deps);
    await expect(processor.process(makeJob('notif-1'))).rejects.toThrow(
      /not found/,
    );
  });

  it('an already-SENT notification is an idempotent no-op (at-least-once dedupe)', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.SENT,
    });
    const processor = makeProcessor(deps);
    await processor.process(makeJob('notif-1'));
    expect(deps.smsProvider.sendTemplate).not.toHaveBeenCalled();
  });

  it('a CLIENT recipient is resolved by phone + preferredLang, rendered, sent, and marked sent', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.CLIENT,
      recipientId: 'client-1',
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: { time: '09:00' },
    });
    deps.clientRepository.findById.mockResolvedValue({
      phone: '+989120000001',
      preferredLang: Language.EN,
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('notif-1'));

    expect(deps.smsProvider.sendTemplate).toHaveBeenCalledWith(
      '+989120000001',
      NotificationTemplate.NO_SHOW_RECORDED,
      { body: 'rendered sms body' },
    );
    expect(deps.notificationRepository.markSent).toHaveBeenCalledWith(
      'notif-1',
    );
  });

  it('a PROVIDER recipient is resolved through ProviderRepository', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.PROVIDER,
      recipientId: 'provider-1',
      template: NotificationTemplate.PAYOUT_SENT,
      payload: {},
    });
    deps.providerRepository.findById.mockResolvedValue({
      phone: '+989350000001',
      preferredLang: Language.FA,
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('notif-1'));

    expect(deps.smsProvider.sendTemplate).toHaveBeenCalledWith(
      '+989350000001',
      expect.any(String),
      expect.anything(),
    );
  });

  it('an ADMIN recipient has no preferredLang column and falls back to the app default', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.ADMIN,
      recipientId: 'admin-1',
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: {},
    });
    deps.adminRepository.findById.mockResolvedValue({ phone: '+989000000000' });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('notif-1'));

    expect(deps.config.getOrThrow).toHaveBeenCalledWith('i18n.defaultLang');
    expect(deps.smsProvider.sendTemplate).toHaveBeenCalled();
  });

  it('a missing recipient row throws (client deleted out from under the notification)', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.CLIENT,
      recipientId: 'client-x',
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: {},
    });
    deps.clientRepository.findById.mockResolvedValue(null);
    const processor = makeProcessor(deps);
    await expect(processor.process(makeJob('notif-1'))).rejects.toThrow(
      /not found/,
    );
  });

  it('a send failure on a NON-final attempt rethrows for BullMQ retry, does not mark failed', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.CLIENT,
      recipientId: 'client-1',
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: {},
    });
    deps.clientRepository.findById.mockResolvedValue({
      phone: '+989120000001',
      preferredLang: Language.FA,
    });
    deps.smsProvider.sendTemplate.mockRejectedValue(new Error('gateway down'));
    const processor = makeProcessor(deps);

    await expect(processor.process(makeJob('notif-1', 2, 5))).rejects.toThrow(
      'gateway down',
    );
    expect(deps.notificationRepository.markFailed).not.toHaveBeenCalled();
  });

  it('a send failure on the FINAL attempt marks the notification failed AND still rethrows', async () => {
    const deps = makeDeps();
    deps.notificationRepository.findById.mockResolvedValue({
      id: 'notif-1',
      status: NotificationStatus.PENDING,
      recipientType: AuthSubjectType.CLIENT,
      recipientId: 'client-1',
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: {},
    });
    deps.clientRepository.findById.mockResolvedValue({
      phone: '+989120000001',
      preferredLang: Language.FA,
    });
    deps.smsProvider.sendTemplate.mockRejectedValue(new Error('gateway down'));
    const processor = makeProcessor(deps);

    await expect(processor.process(makeJob('notif-1', 5, 5))).rejects.toThrow(
      'gateway down',
    );
    expect(deps.notificationRepository.markFailed).toHaveBeenCalledWith(
      'notif-1',
    );
  });
});
