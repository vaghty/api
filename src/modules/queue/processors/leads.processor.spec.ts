import { ConfigService } from '@nestjs/config';
import { I18nService } from 'nestjs-i18n';
import { Job } from 'bullmq';
import { LeadsProcessor } from './leads.processor';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { Lead } from '../../leads/entities/lead.entity';
import { SmsProvider } from '../../../common/interfaces/sms-provider.interface';
import {
  Language,
  LeadSource,
  LeadTopic,
  NotificationStatus,
} from '../../../common/enums';

const OPERATOR = '+989981078085';

function lead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead-1',
    name: 'سارا احمدی',
    phone: '+989123456789',
    topic: LeadTopic.INVESTMENT,
    source: LeadSource.INVESTORS_PAGE,
    message: 'چند خط توضیح',
    ipHash: null,
    smsStatus: NotificationStatus.PENDING,
    smsSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Lead;
}

/** Renders `key | arg=value,...` so a test can assert on what was passed in. */
const i18n = {
  translate: jest.fn((key: string, opts?: { args?: Record<string, unknown> }) =>
    opts?.args
      ? `${key} | ${Object.entries(opts.args)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(',')}`
      : key,
  ),
} as unknown as I18nService;

function build(row: Lead | null) {
  const leads = {
    findById: jest.fn().mockResolvedValue(row),
    markSent: jest.fn().mockResolvedValue(undefined),
    markFailed: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<LeadRepository>;

  const sms = {
    sendTemplate: jest.fn().mockResolvedValue(undefined),
    sendOtp: jest.fn(),
  } as unknown as jest.Mocked<SmsProvider>;

  const config = {
    getOrThrow: jest.fn((key: string) =>
      key === 'leads.notifyPhone' ? OPERATOR : Language.FA,
    ),
  } as unknown as ConfigService;

  return {
    processor: new LeadsProcessor(leads, sms, i18n, config),
    leads,
    sms,
  };
}

const job = (attemptsMade = 0, attempts = 5) =>
  ({ data: { leadId: 'lead-1' }, attemptsMade, opts: { attempts } }) as Job<{
    leadId: string;
  }>;

beforeEach(() => jest.clearAllMocks());

describe('LeadsProcessor', () => {
  it('sends to the configured operator phone, not to the lead', async () => {
    const { processor, sms } = build(lead());

    await processor.process(job());

    expect(sms.sendTemplate).toHaveBeenCalledWith(
      OPERATOR,
      'lead_received',
      expect.objectContaining({ body: expect.any(String) }),
    );
  });

  it('renders the lead phone in the local 09… form a human can dial', async () => {
    const { processor, sms } = build(lead());

    await processor.process(job());

    const { body } = (sms.sendTemplate as jest.Mock).mock.calls[0][2];
    expect(body).toContain('phone=09123456789');
    expect(body).not.toContain('+98');
  });

  it('truncates a long message — Persian SMS is 70 chars per segment', async () => {
    const { processor, sms } = build(lead({ message: 'ب'.repeat(500) }));

    await processor.process(job());

    const { body } = (sms.sendTemplate as jest.Mock).mock.calls[0][2];
    const rendered = /message=([^,]*)/.exec(body)![1];
    expect(rendered).toHaveLength(121); // 120 chars + the ellipsis
    expect(rendered.endsWith('…')).toBe(true);
  });

  it('leaves a short message untruncated', async () => {
    const { processor, sms } = build(lead({ message: 'کوتاه' }));

    await processor.process(job());

    const { body } = (sms.sendTemplate as jest.Mock).mock.calls[0][2];
    expect(body).toContain('message=کوتاه');
    expect(body).not.toContain('…');
  });

  it('substitutes a placeholder when there is no message', async () => {
    const { processor, sms } = build(lead({ message: null }));

    await processor.process(job());

    const { body } = (sms.sendTemplate as jest.Mock).mock.calls[0][2];
    expect(body).toContain('message=leads.no_message');
  });

  it('marks the row sent on success', async () => {
    const { processor, leads } = build(lead());

    await processor.process(job());

    expect(leads.markSent).toHaveBeenCalledWith('lead-1');
  });

  it('is a no-op for a lead already sent — a retried job is not a second 3am SMS', async () => {
    const { processor, sms, leads } = build(
      lead({ smsStatus: NotificationStatus.SENT }),
    );

    await processor.process(job());

    expect(sms.sendTemplate).not.toHaveBeenCalled();
    expect(leads.markSent).not.toHaveBeenCalled();
  });

  it('throws loudly when the row is missing — the jobId is derived from it', async () => {
    const { processor } = build(null);

    await expect(processor.process(job())).rejects.toThrow(/not found/);
  });

  it('rethrows without marking failed while retries remain', async () => {
    const { processor, sms, leads } = build(lead());
    (sms.sendTemplate as jest.Mock).mockRejectedValue(new Error('gateway 500'));

    await expect(processor.process(job(0, 5))).rejects.toThrow('gateway 500');
    expect(leads.markFailed).not.toHaveBeenCalled();
  });

  it('marks failed on the final attempt, and still rethrows', async () => {
    const { processor, sms, leads } = build(lead());
    (sms.sendTemplate as jest.Mock).mockRejectedValue(new Error('gateway 500'));

    await expect(processor.process(job(5, 5))).rejects.toThrow('gateway 500');
    expect(leads.markFailed).toHaveBeenCalledWith('lead-1');
  });

  it.each([
    [LeadTopic.INVESTMENT, 'leads.topic_investment'],
    [LeadTopic.PARTNERSHIP, 'leads.topic_partnership'],
    [LeadTopic.OTHER, 'leads.topic_other'],
  ])('renders a copy key for topic %s', async (topic, key) => {
    const { processor, sms } = build(lead({ topic }));

    await processor.process(job());

    const { body } = (sms.sendTemplate as jest.Mock).mock.calls[0][2];
    expect(body).toContain(`topic=${key}`);
  });
});
