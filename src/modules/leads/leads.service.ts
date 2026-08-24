import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { LeadRepository } from './repositories/lead.repository';
import { LeadRateLimitService } from './lead-rate-limit.service';
import { LeadsProducer } from '../queue/producers/leads.producer';
import { CreateLeadDto } from './dto/create-lead.dto';
import { DomainException } from '../../common/exceptions/domain.exception';
import { LeadSource } from '../../common/enums';
import {
  normalizeIranPhone,
  maskPhoneForLog,
} from '../../common/utils/phone.util';

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private readonly leads: LeadRepository,
    private readonly rateLimit: LeadRateLimitService,
    private readonly producer: LeadsProducer,
    private readonly config: ConfigService,
  ) {}

  /**
   * Records a lead and queues the operator's SMS.
   *
   * The send is deliberately NOT awaited. Kavenegar is a third party across a
   * network; awaiting it would put its latency, and its outages, in front of a
   * visitor watching a spinner on the investor page. The row is the durable
   * part — see LeadsProcessor for the delivery half.
   */
  async create(dto: CreateLeadDto, ip: string | undefined): Promise<void> {
    if (!this.config.getOrThrow<boolean>('leads.enabled')) {
      // 404, not 403: a switched-off feature should be indistinguishable from
      // one that was never built. A 403 confirms the endpoint exists.
      throw new DomainException('NOT_FOUND');
    }

    // The honeypot, checked here rather than in the DTO so the rejection
    // carries no `details` naming the field — see CreateLeadDto.website. To a
    // caller this is byte-identical to any other malformed body.
    if (dto.website) {
      this.logger.warn('Lead rejected: honeypot filled.');
      throw new DomainException('VALIDATION_ERROR');
    }

    // Throws the translated VALIDATION_ERROR envelope on anything that is not
    // a plausible Iranian mobile. The DTO deliberately does not do this — see
    // CreateLeadDto's header.
    const phone = normalizeIranPhone(dto.phone);
    const ipHash = ip ? this.hashIp(ip) : null;

    // Phone first: it is the cap that actually matters here (this endpoint
    // spends money on SMS, and the same number resubmitting is the abuse worth
    // stopping), and checking it first means a submitter cycling addresses
    // still burns their phone budget rather than one bucket per address.
    const withinPhoneBudget = await this.rateLimit.allowPhone(phone);
    const withinIpBudget = ipHash ? await this.rateLimit.allowIp(ipHash) : true;

    if (!withinPhoneBudget || !withinIpBudget) {
      this.logger.warn(
        `Lead rejected over daily cap (phone=${maskPhoneForLog(phone)}, ` +
          `byPhone=${!withinPhoneBudget}, byIp=${!withinIpBudget})`,
      );
      throw new DomainException('TOO_MANY_REQUESTS');
    }

    const lead = await this.leads.insertPending({
      name: dto.name.trim(),
      phone,
      topic: dto.topic,
      source: dto.source ?? LeadSource.INVESTORS_PAGE,
      message: dto.message?.trim() || null,
      ipHash,
    });

    await this.producer.enqueue(lead.id);

    // Masked, always. This log line is the one place a lead's phone number
    // would otherwise end up in plaintext in an aggregator someone can search.
    this.logger.log(
      `Lead ${lead.id} recorded (topic=${lead.topic}, source=${lead.source}, ` +
        `phone=${maskPhoneForLog(phone)})`,
    );
  }

  /**
   * Peppered so the table alone cannot be reversed. IPv4 is a 4-billion-entry
   * space — a plain SHA-256 of an address is a lookup, not a hash.
   */
  private hashIp(ip: string): string {
    const pepper = this.config.getOrThrow<string>('otp.pepper');
    return createHash('sha256').update(`${ip}${pepper}`).digest('hex');
  }
}
