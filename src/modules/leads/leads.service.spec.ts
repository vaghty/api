import { ConfigService } from '@nestjs/config';
import { LeadsService } from './leads.service';
import { LeadRepository } from './repositories/lead.repository';
import { LeadRateLimitService } from './lead-rate-limit.service';
import { LeadsProducer } from '../queue/producers/leads.producer';
import { CreateLeadDto } from './dto/create-lead.dto';
import { DomainException } from '../../common/exceptions/domain.exception';
import { LeadSource, LeadTopic } from '../../common/enums';

const CONFIG: Record<string, unknown> = {
  'leads.enabled': true,
  'otp.pepper': 'pepper-for-tests-at-least-16',
};

function build(overrides: Partial<Record<string, unknown>> = {}) {
  const leads = {
    insertPending: jest.fn().mockResolvedValue({
      id: 'lead-1',
      topic: LeadTopic.INVESTMENT,
      source: LeadSource.INVESTORS_PAGE,
    }),
  } as unknown as jest.Mocked<LeadRepository>;

  const rateLimit = {
    allowIp: jest.fn().mockResolvedValue(true),
    allowPhone: jest.fn().mockResolvedValue(true),
  } as unknown as jest.Mocked<LeadRateLimitService>;

  const producer = {
    enqueue: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<LeadsProducer>;

  const config = {
    getOrThrow: jest.fn((key: string) => {
      const merged = { ...CONFIG, ...overrides };
      if (!(key in merged)) throw new Error(`unexpected config key ${key}`);
      return merged[key];
    }),
  } as unknown as ConfigService;

  return {
    service: new LeadsService(leads, rateLimit, producer, config),
    leads,
    rateLimit,
    producer,
  };
}

const DTO: CreateLeadDto = {
  name: '  سارا احمدی  ',
  phone: '۰۹۱۲۳۴۵۶۷۸۹',
  topic: LeadTopic.INVESTMENT,
  message: '  چند خط توضیح  ',
};

describe('LeadsService.create', () => {
  it('404s while the feature is switched off, before touching anything else', async () => {
    const { service, leads, rateLimit } = build({ 'leads.enabled': false });

    await expect(service.create(DTO, '1.2.3.4')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // The point of the 404 is that a disabled feature is indistinguishable
    // from an absent one — so nothing downstream may run and leave a trace.
    expect(rateLimit.allowPhone).not.toHaveBeenCalled();
    expect(leads.insertPending).not.toHaveBeenCalled();
  });

  it('canonicalises Persian digits to E.164 before storing or rate-limiting', async () => {
    const { service, leads, rateLimit } = build();

    await service.create(DTO, '1.2.3.4');

    expect(leads.insertPending).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '+989123456789' }),
    );
    // The cap is only worth anything if it keys on the canonical form — two
    // spellings of one number must land in the same bucket.
    expect(rateLimit.allowPhone).toHaveBeenCalledWith('+989123456789');
  });

  it('rejects a phone that is not a plausible Iranian mobile', async () => {
    const { service, leads } = build();

    await expect(
      service.create({ ...DTO, phone: '12345' }, '1.2.3.4'),
    ).rejects.toBeInstanceOf(DomainException);
    expect(leads.insertPending).not.toHaveBeenCalled();
  });

  it('trims the name and message, and stores an empty message as null', async () => {
    const { service, leads } = build();

    await service.create({ ...DTO, message: '   ' }, '1.2.3.4');

    expect(leads.insertPending).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'سارا احمدی', message: null }),
    );
  });

  it('hashes the caller address rather than storing it', async () => {
    const { service, leads } = build();

    await service.create(DTO, '203.0.113.9');

    const { ipHash } = leads.insertPending.mock.calls[0][0];
    expect(ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(ipHash).not.toContain('203.0.113.9');
  });

  it('still accepts a lead when the address is unknown', async () => {
    const { service, leads, rateLimit } = build();

    await service.create(DTO, undefined);

    expect(rateLimit.allowIp).not.toHaveBeenCalled();
    expect(leads.insertPending).toHaveBeenCalledWith(
      expect.objectContaining({ ipHash: null }),
    );
  });

  it.each([
    ['phone', { allowPhone: false, allowIp: true }],
    ['ip', { allowPhone: true, allowIp: false }],
  ])('rejects over the daily %s cap without writing a row', async (_label, caps) => {
    const { service, leads, rateLimit, producer } = build();
    (rateLimit.allowPhone as jest.Mock).mockResolvedValue(caps.allowPhone);
    (rateLimit.allowIp as jest.Mock).mockResolvedValue(caps.allowIp);

    await expect(service.create(DTO, '1.2.3.4')).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(leads.insertPending).not.toHaveBeenCalled();
    expect(producer.enqueue).not.toHaveBeenCalled();
  });

  it('burns the phone budget even when the address is rotating', async () => {
    const { service, rateLimit } = build();
    (rateLimit.allowIp as jest.Mock).mockResolvedValue(false);

    await expect(service.create(DTO, '1.2.3.4')).rejects.toBeInstanceOf(
      DomainException,
    );
    // Checked first, deliberately: an attacker cycling addresses must still
    // exhaust the cap that costs us money.
    expect(rateLimit.allowPhone).toHaveBeenCalled();
  });

  it('enqueues the send rather than awaiting the gateway', async () => {
    const { service, producer } = build();

    await service.create(DTO, '1.2.3.4');

    expect(producer.enqueue).toHaveBeenCalledWith('lead-1');
  });

  it('defaults an unstated source to the investor page', async () => {
    const { service, leads } = build();

    await service.create(DTO, '1.2.3.4');

    expect(leads.insertPending).toHaveBeenCalledWith(
      expect.objectContaining({ source: LeadSource.INVESTORS_PAGE }),
    );
  });
});
