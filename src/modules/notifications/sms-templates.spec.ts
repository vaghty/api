import { Test } from '@nestjs/testing';
import { I18nModule, I18nService } from 'nestjs-i18n';
import { join } from 'node:path';
import { renderSms, SmsTemplateParams } from './sms-templates';
import { Language, NotificationTemplate } from '../../common/enums';

/** Persian text uses the Arabic-script Unicode block. Presence of any such codepoint is a cheap "this is real Persian, not a leftover English fallback" signal. */
const PERSIAN_CHAR = /[؀-ۿ]/;

/** One realistic fixture per template — exercises every placeholder the type declares. */
const FIXTURES: { [K in NotificationTemplate]: SmsTemplateParams[K] } = {
  [NotificationTemplate.OTP_CODE]: { code: '12345' },
  [NotificationTemplate.RESERVATION_CONFIRMED]: {
    providerName: 'Sara',
    time: '2026/08/10 09:00',
    counterpartPhone: '+989120000001',
  },
  [NotificationTemplate.RESERVATION_CANCELLED]: {
    time: '2026/08/10 09:00',
    detail: 'rebook free',
  },
  [NotificationTemplate.REMINDER_24H]: {
    providerName: 'Sara',
    time: '2026/08/10 09:00',
  },
  [NotificationTemplate.REMINDER_2H]: {
    providerName: 'Sara',
    time: '2026/08/10 09:00',
  },
  [NotificationTemplate.PROVIDER_REMINDER_24H]: {
    clientName: 'Reza',
    time: '2026/08/10 09:00',
  },
  [NotificationTemplate.PROVIDER_REMINDER_2H]: {
    clientName: 'Reza',
    time: '2026/08/10 09:00',
  },
  [NotificationTemplate.PAYOUT_SENT]: {
    periodStart: '2026/08/01',
    periodEnd: '2026/08/15',
    amount: '1,500,000',
  },
  [NotificationTemplate.PROVIDER_APPROVED]: {
    profileUrl: 'https://vaghty.example/sara',
  },
  [NotificationTemplate.NO_SHOW_RECORDED]: { time: '2026/08/10 09:00' },
  [NotificationTemplate.PAYMENT_ISSUE_APOLOGY]: {},
  [NotificationTemplate.SETTLEMENT_REQUESTED]: {
    providerName: 'Sara',
    amount: '۱۵۰٬۰۰۰',
    payUrl: 'https://vaghty.com/pay/abc123',
  },
};

describe('sms-templates', () => {
  let i18n: I18nService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'fa',
          loaderOptions: {
            path: join(__dirname, '..', '..', 'i18n'),
            watch: false,
          },
        }),
      ],
    }).compile();
    i18n = moduleRef.get(I18nService);
  });

  describe('renderSms — every template x both languages, against the real translation files', () => {
    const templates = Object.values(NotificationTemplate);

    it.each(templates)(
      '%s renders in fa with no unreplaced {placeholders}',
      (template) => {
        const rendered = renderSms(
          i18n,
          template,
          Language.FA,
          FIXTURES[template],
        );
        expect(rendered).not.toMatch(/\{[^}]+\}/);
        expect(rendered.length).toBeGreaterThan(0);
        expect(rendered).toMatch(PERSIAN_CHAR);
      },
    );

    it.each(templates)(
      '%s renders in en with no unreplaced {placeholders}',
      (template) => {
        const rendered = renderSms(
          i18n,
          template,
          Language.EN,
          FIXTURES[template],
        );
        expect(rendered).not.toMatch(/\{[^}]+\}/);
        expect(rendered.length).toBeGreaterThan(0);
      },
    );

    it('substitutes every placeholder value verbatim into the fa output', () => {
      const rendered = renderSms(
        i18n,
        NotificationTemplate.RESERVATION_CONFIRMED,
        Language.FA,
        {
          providerName: 'Sara',
          time: '2026/08/10 09:00',
          counterpartPhone: '+989120000001',
        },
      );
      expect(rendered).toContain('Sara');
      expect(rendered).toContain('2026/08/10 09:00');
      expect(rendered).toContain('+989120000001');
    });
  });

  describe('compile-time param safety', () => {
    it('renderSms is callable with a fully-typed params object (sanity check the fixture map itself compiles)', () => {
      expect(() =>
        renderSms(i18n, NotificationTemplate.OTP_CODE, Language.FA, {
          code: '00000',
        }),
      ).not.toThrow();
    });

    it('omitting a required template param is a TYPE error, not a runtime surprise', () => {
      // RESERVATION_CONFIRMED requires providerName/time/counterpartPhone; this
      // deliberately omits all three to prove SmsTemplateParams is enforced at
      // compile time. The directive has to sit immediately above the offending
      // argument — it only suppresses the very next line.
      renderSms(
        i18n,
        NotificationTemplate.RESERVATION_CONFIRMED,
        Language.FA,
        // @ts-expect-error — missing every required param, on purpose.
        {},
      );
    });
  });
});
