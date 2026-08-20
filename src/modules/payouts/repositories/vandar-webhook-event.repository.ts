import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { VandarWebhookEvent } from '../entities/vandar-webhook-event.entity';

/** The ONLY class allowed to touch TypeORM for the vandar_webhook_events table. */
@Injectable()
export class VandarWebhookEventRepository {
  constructor(
    @InjectRepository(VandarWebhookEvent)
    private readonly repo: Repository<VandarWebhookEvent>,
  ) {}

  /** Store verbatim. The payload is untrusted input, kept as evidence only. */
  record(
    payload: Record<string, unknown>,
    trackId: string | null,
  ): Promise<VandarWebhookEvent> {
    return this.repo.save(this.repo.create({ payload, trackId }));
  }

  async markProcessed(id: string): Promise<void> {
    await this.repo.update({ id }, { processedAt: new Date() });
  }
}
