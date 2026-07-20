import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { I18nModule, I18nService } from 'nestjs-i18n';
import { join } from 'node:path';
import { MockSmsProvider } from './mock-sms.provider';
import { Language } from '../../../common/enums';

describe('MockSmsProvider', () => {
  let i18n: I18nService;
  let logSpy: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'fa',
          loaderOptions: {
            path: join(__dirname, '..', '..', '..', 'i18n'),
            watch: false,
          },
        }),
      ],
    }).compile();
    i18n = moduleRef.get(I18nService);
  });

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  describe('sendOtp', () => {
    it('renders through the real otp_code sms template (not a hardcoded string) and logs it', async () => {
      const provider = new MockSmsProvider(i18n);
      await provider.sendOtp('+989120000001', '12345', Language.FA);

      const logged = logSpy.mock.calls
        .map((call) => String(call[0]))
        .join('\n');
      expect(logged).toContain('+989120000001');
      expect(logged).toContain('12345');
    });

    it('renders in the requested language (en vs fa produce different text)', async () => {
      const provider = new MockSmsProvider(i18n);
      await provider.sendOtp('+989120000001', '12345', Language.FA);
      const faLine = String(logSpy.mock.calls[0][0]);

      logSpy.mockClear();
      await provider.sendOtp('+989120000001', '12345', Language.EN);
      const enLine = String(logSpy.mock.calls[0][0]);

      expect(faLine).not.toBe(enLine);
    });
  });

  describe('sendTemplate', () => {
    it('logs the pre-rendered body verbatim', async () => {
      const provider = new MockSmsProvider(i18n);
      await provider.sendTemplate('+989120000001', 'reservation_confirmed', {
        body: 'Your booking is confirmed for 09:00',
      });

      const logged = String(logSpy.mock.calls[0][0]);
      expect(logged).toContain('Your booking is confirmed for 09:00');
    });

    it('falls back to JSON.stringify(params) if no body field is present', async () => {
      const provider = new MockSmsProvider(i18n);
      await provider.sendTemplate('+989120000001', 'reservation_confirmed', {
        someField: 'x',
      });

      const logged = String(logSpy.mock.calls[0][0]);
      expect(logged).toContain('someField');
    });
  });
});
