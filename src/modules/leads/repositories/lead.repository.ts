import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Lead } from '../entities/lead.entity';
import { NotificationStatus } from '../../../common/enums';

/** Columns a caller must supply to record a lead; status/sentAt fall back to entity defaults. */
type InsertLeadData = Pick<Lead, 'name' | 'phone' | 'topic' | 'source'> &
  Partial<Pick<Lead, 'message' | 'ipHash'>>;

/** The only class allowed to touch TypeORM for the leads table. */
@Injectable()
export class LeadRepository {
  constructor(
    @InjectRepository(Lead) private readonly repo: Repository<Lead>,
  ) {}

  findById(id: string): Promise<Lead | null> {
    return this.repo.findOne({ where: { id } });
  }

  /**
   * Inserts BEFORE anything is enqueued — the returned id becomes the job's
   * deterministic jobId, so a lead must exist as a row before it can be queued.
   * Same ordering, and the same reason, as NotificationRepository.insertPending.
   */
  insertPending(data: InsertLeadData): Promise<Lead> {
    return this.repo.save(this.repo.create(data));
  }

  async markSent(id: string): Promise<void> {
    await this.repo.update(
      { id },
      { smsStatus: NotificationStatus.SENT, smsSentAt: new Date() },
    );
  }

  async markFailed(id: string): Promise<void> {
    await this.repo.update({ id }, { smsStatus: NotificationStatus.FAILED });
  }
}
