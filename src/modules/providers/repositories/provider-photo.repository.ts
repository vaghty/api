import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ProviderPhoto } from '../entities/provider-photo.entity';

type InsertPhotoData = Pick<
  ProviderPhoto,
  'providerId' | 'url' | 'sortOrder' | 'variants'
>;

/**
 * The ONLY class allowed to touch TypeORM for the provider_photos table.
 * Portfolio order matters most for tattoo/makeup profiles (the gallery is
 * often the entire reason a client picks a provider), so sortOrder is a
 * first-class concern here, not an afterthought column.
 */
@Injectable()
export class ProviderPhotoRepository {
  constructor(
    @InjectRepository(ProviderPhoto)
    private readonly repo: Repository<ProviderPhoto>,
  ) {}

  private scoped(em?: EntityManager): Repository<ProviderPhoto> {
    return em ? em.getRepository(ProviderPhoto) : this.repo;
  }

  listByProvider(providerId: string): Promise<ProviderPhoto[]> {
    return this.repo.find({
      where: { providerId },
      order: { sortOrder: 'ASC' },
    });
  }

  /** Backs the UPLOAD_MAX_PHOTOS cap check in the photos service. */
  countByProvider(providerId: string): Promise<number> {
    return this.repo.countBy({ providerId });
  }

  /**
   * COALESCE(MAX(sort_order) + 1, 0) — a computed scalar, so this goes
   * through the query builder's raw-aggregate path (getRawOne) rather than
   * find(). An aggregate over zero rows still returns exactly one row of
   * NULLs, which COALESCE turns into 0 — the `?? 0` below is defensive
   * typing, not a real "no rows" branch.
   */
  async nextSortOrder(providerId: string): Promise<number> {
    const row = await this.repo
      .createQueryBuilder('photo')
      .select('COALESCE(MAX(photo.sort_order) + 1, 0)', 'next')
      .where('photo.provider_id = :providerId', { providerId })
      .getRawOne<{ next: string }>();
    return Number(row?.next ?? 0);
  }

  /**
   * Rewrites sort_order for a whole gallery — index 0 is the cover (B11).
   *
   * `em` is NON-optional, exactly as WorkingHoursRepository.replaceAllForProvider
   * is, and for the same reason: this is a multi-statement rewrite that is only
   * correct as a unit, and taking the EntityManager as a required argument makes
   * "somebody called it outside a transaction" a compile error rather than a
   * race nobody notices until two devices reorder at once.
   *
   * provider_id is in every WHERE alongside the id, so even a caller that
   * skipped the ownership check cannot renumber somebody else's photo.
   */
  async applyOrder(
    providerId: string,
    photoIds: string[],
    em: EntityManager,
  ): Promise<void> {
    const repo = this.scoped(em);
    for (const [sortOrder, id] of photoIds.entries()) {
      await repo.update({ id, providerId }, { sortOrder });
    }
  }

  insert(data: InsertPhotoData, em?: EntityManager): Promise<ProviderPhoto> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /** id + providerId both in the WHERE — ownership is enforced by the query itself. */
  findOwned(
    photoId: string,
    providerId: string,
  ): Promise<ProviderPhoto | null> {
    return this.repo.findOne({ where: { id: photoId, providerId } });
  }

  async remove(photoId: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).delete({ id: photoId });
  }
}
