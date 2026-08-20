import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { PlatformSetting } from '../entities/platform-setting.entity';
import { PlatformSettingKey } from '../../../common/enums';

/**
 * The ONLY class allowed to touch TypeORM for the platform_settings table.
 * Append-only by design (see the entity header) — there is deliberately no
 * update or delete method, so the audit trail cannot be rewritten.
 */
@Injectable()
export class PlatformSettingRepository {
  constructor(
    @InjectRepository(PlatformSetting)
    private readonly repo: Repository<PlatformSetting>,
  ) {}

  /** Use the transaction's manager when one is passed, the default repo otherwise. */
  private scoped(em?: EntityManager): Repository<PlatformSetting> {
    return em ? em.getRepository(PlatformSetting) : this.repo;
  }

  insert(
    data: {
      key: PlatformSettingKey;
      value: number;
      createdByAdminId: string | null;
      note?: string | null;
    },
    em?: EntityManager,
  ): Promise<PlatformSetting> {
    const repo = this.scoped(em);
    return repo.save(repo.create({ ...data, note: data.note ?? null }));
  }

  /**
   * The newest row for every key, in one query.
   *
   * `DISTINCT ON` is Postgres-specific and chosen over a correlated subquery
   * or a window function because it is both the fastest plan and the most
   * direct statement of intent: for each key, keep the first row after
   * ordering by recency. Ties break on `id` so the result is deterministic
   * even for two rows written inside the same transaction.
   */
  async findCurrentAll(em?: EntityManager): Promise<PlatformSetting[]> {
    return this.scoped(em)
      .createQueryBuilder('s')
      .distinctOn(['s.key'])
      .orderBy('s.key', 'ASC')
      .addOrderBy('s.created_at', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .getMany();
  }

  /** "The current value" for one key = its most recent row, or null if never set. */
  findCurrent(
    key: PlatformSettingKey,
    em?: EntityManager,
  ): Promise<PlatformSetting | null> {
    return this.scoped(em).findOne({
      where: { key },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  /** Change history for the admin audit view, newest first. */
  listHistory(
    key: PlatformSettingKey | undefined,
    page: number,
    limit: number,
  ): Promise<[PlatformSetting[], number]> {
    return this.repo.findAndCount({
      where: key ? { key } : {},
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
      relations: { createdByAdmin: true },
    });
  }
}
