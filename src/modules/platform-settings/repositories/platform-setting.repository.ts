import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PlatformSetting } from '../entities/platform-setting.entity';

/**
 * The ONLY class allowed to touch TypeORM for the platform_settings table.
 * Append-only (see the entity's own header) — no update/delete method here.
 */
@Injectable()
export class PlatformSettingRepository {
  constructor(
    @InjectRepository(PlatformSetting)
    private readonly repo: Repository<PlatformSetting>,
  ) {}

  insert(
    feeRial: number,
    createdByAdminId: string,
  ): Promise<PlatformSetting> {
    return this.repo.save(this.repo.create({ feeRial, createdByAdminId }));
  }

  /** "The current fee" = the most recent row. Null on a fresh database before any admin has ever set one — PlatformSettingsService falls back to config.fee.defaultBookingFeeRial in that case. */
  findLatest(): Promise<PlatformSetting | null> {
    return this.repo.findOne({ where: {}, order: { createdAt: 'DESC' } });
  }

  /** GET /admin/settings/fee's change-history table. */
  listRecent(limit: number): Promise<PlatformSetting[]> {
    return this.repo.find({
      order: { createdAt: 'DESC' },
      take: limit,
      relations: { createdByAdmin: true },
    });
  }
}
