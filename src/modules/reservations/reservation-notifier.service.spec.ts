import { ReservationNotifier } from './reservation-notifier.service';
import {
  AuthSubjectType,
  Language,
  NotificationTemplate,
} from '../../common/enums';

function makeDeps() {
  const notificationsService = { notify: jest.fn() };
  const i18n = { translate: jest.fn() };
  return { notificationsService, i18n };
}

function makeNotifier(deps: ReturnType<typeof makeDeps>): ReservationNotifier {
  return new ReservationNotifier(
    deps.notificationsService as never,
    deps.i18n as never,
  );
}

describe('ReservationNotifier', () => {
  describe('notifyCancellation', () => {
    it('sends an empty detail and never calls i18n.translate when rebookFreeLang is omitted', async () => {
      const deps = makeDeps();
      const notifier = makeNotifier(deps);

      await notifier.notifyCancellation({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        startTimeUtc: new Date('2026-05-01T10:00:00Z'),
      });

      expect(deps.i18n.translate).not.toHaveBeenCalled();
      expect(deps.notificationsService.notify).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.RESERVATION_CANCELLED,
        params: { time: '2026/05/01 13:30', detail: '' },
      });
    });

    it('translates the rebook-free note into the given language when provided', async () => {
      const deps = makeDeps();
      deps.i18n.translate.mockReturnValue('رزرو مجدد رایگان است');
      const notifier = makeNotifier(deps);

      await notifier.notifyCancellation({
        recipientType: AuthSubjectType.PROVIDER,
        recipientId: 'provider-1',
        startTimeUtc: new Date('2026-05-01T10:00:00Z'),
        rebookFreeLang: Language.FA,
      });

      expect(deps.i18n.translate).toHaveBeenCalledWith('common.rebookFree', {
        lang: Language.FA,
      });
      expect(deps.notificationsService.notify).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.PROVIDER,
        recipientId: 'provider-1',
        template: NotificationTemplate.RESERVATION_CANCELLED,
        params: { time: '2026/05/01 13:30', detail: 'رزرو مجدد رایگان است' },
      });
    });
  });

  describe('notifyNoShow', () => {
    it('notifies the client with the formatted time', async () => {
      const deps = makeDeps();
      const notifier = makeNotifier(deps);

      await notifier.notifyNoShow('client-1', new Date('2026-05-01T10:00:00Z'));

      expect(deps.notificationsService.notify).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.NO_SHOW_RECORDED,
        params: { time: '2026/05/01 13:30' },
      });
    });
  });

  describe('notifyConfirmed', () => {
    it('sends both parties their SMS with the counterpart phone/name swapped in', async () => {
      const deps = makeDeps();
      const notifier = makeNotifier(deps);
      const reservation = {
        clientId: 'client-1',
        providerId: 'provider-1',
        startTime: new Date('2026-05-01T10:00:00Z'),
        provider: { displayName: 'Sara the Barber', phone: '+989121111111' },
        client: { name: 'Ali', phone: '+989122222222' },
      } as never;

      await notifier.notifyConfirmed(reservation);

      expect(deps.notificationsService.notify).toHaveBeenNthCalledWith(1, {
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.RESERVATION_CONFIRMED,
        params: {
          providerName: 'Sara the Barber',
          time: '2026/05/01 13:30',
          counterpartPhone: '+989121111111',
        },
      });
      expect(deps.notificationsService.notify).toHaveBeenNthCalledWith(2, {
        recipientType: AuthSubjectType.PROVIDER,
        recipientId: 'provider-1',
        template: NotificationTemplate.RESERVATION_CONFIRMED,
        params: {
          providerName: 'Ali',
          time: '2026/05/01 13:30',
          counterpartPhone: '+989122222222',
        },
      });
    });

    it("falls back to the client's phone as their label when name is null", async () => {
      const deps = makeDeps();
      const notifier = makeNotifier(deps);
      const reservation = {
        clientId: 'client-1',
        providerId: 'provider-1',
        startTime: new Date('2026-05-01T10:00:00Z'),
        provider: { displayName: 'Sara', phone: '+989121111111' },
        client: { name: null, phone: '+989122222222' },
      } as never;

      await notifier.notifyConfirmed(reservation);

      expect(deps.notificationsService.notify).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          params: expect.objectContaining({ providerName: '+989122222222' }),
        }),
      );
    });
  });

  describe('notifyPaymentIssue', () => {
    it('notifies the client with an empty params object', async () => {
      const deps = makeDeps();
      const notifier = makeNotifier(deps);

      await notifier.notifyPaymentIssue('client-1');

      expect(deps.notificationsService.notify).toHaveBeenCalledWith({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: 'client-1',
        template: NotificationTemplate.PAYMENT_ISSUE_APOLOGY,
        params: {},
      });
    });
  });
});
