import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { VisibilityPlacement } from '../entities/visibility-placement.entity';
import {
  VisibilityPlacementStatus,
  VisibilityPlacementType,
} from '../../../common/enums';
import { returnedRows } from '../../../common/utils/raw-result.util';

/** The ONLY class allowed to touch TypeORM for visibility_placements. */
@Injectable()
export class VisibilityPlacementRepository {
  constructor(
    @InjectRepository(VisibilityPlacement)
    private readonly repo: Repository<VisibilityPlacement>,
  ) {}

  private scoped(em?: EntityManager): Repository<VisibilityPlacement> {
    return em ? em.getRepository(VisibilityPlacement) : this.repo;
  }

  async insert(
    data: Partial<VisibilityPlacement>,
    em?: EntityManager,
  ): Promise<VisibilityPlacement> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  findById(
    id: string,
    em?: EntityManager,
  ): Promise<VisibilityPlacement | null> {
    return this.scoped(em).findOne({ where: { id } });
  }

  listForProvider(providerId: string): Promise<VisibilityPlacement[]> {
    return this.repo.find({
      where: { providerId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Live placements eligible for a given slot, best first.
   *
   * Budget exhaustion is part of the WHERE clause rather than a later
   * filter: a placement that has spent its budget must not even be
   * considered, or it would occupy a capped sponsored slot that a paying
   * campaign could have used.
   */
  findEligible(
    type: VisibilityPlacementType,
    scope: string | null,
    now: Date,
    limit: number,
  ): Promise<VisibilityPlacement[]> {
    const qb = this.repo
      .createQueryBuilder('p')
      .where('p.type = :type', { type })
      .andWhere('p.status = :status', {
        status: VisibilityPlacementStatus.ACTIVE,
      })
      .andWhere('p.starts_at <= :now', { now })
      .andWhere('p.ends_at > :now', { now })
      .andWhere('(p.budget_rial = 0 OR p.spent_rial < p.budget_rial)')
      .orderBy('p.priority', 'DESC')
      .addOrderBy('p.starts_at', 'ASC')
      .take(limit);

    if (scope === null) {
      qb.andWhere('p.scope IS NULL');
    } else {
      qb.andWhere('(p.scope = :scope OR p.scope IS NULL)', { scope });
    }
    return qb.getMany();
  }

  async update(
    id: string,
    data: Partial<VisibilityPlacement>,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, data);
  }

  /** Cheap counter bump; an impression is not worth a transaction. */
  async recordImpressions(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.repo
      .createQueryBuilder()
      .update(VisibilityPlacement)
      .set({ impressions: () => 'impressions + 1' })
      .whereInIds([...ids])
      .execute();
  }

  /**
   * Charge a placement, never past its budget.
   *
   * Compare-and-set for the same reason every other spend is: two bookings
   * attributed at once must not both pass a budget check and jointly
   * overspend a salon's campaign.
   */
  async tryCharge(
    id: string,
    amountRial: number,
    em: EntityManager,
  ): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await em.query(
        `UPDATE visibility_placements
            SET spent_rial = spent_rial + $2,
                conversions = conversions + 1,
                updated_at = now()
          WHERE id = $1
            AND status = $3
            AND (budget_rial = 0 OR spent_rial + $2 <= budget_rial)
          RETURNING id`,
        [id, amountRial, VisibilityPlacementStatus.ACTIVE],
      ),
    );
    return rows.length === 1;
  }

  /** Flip fully-spent campaigns so they stop competing for slots. */
  async markExhausted(): Promise<number> {
    const result = await this.repo
      .createQueryBuilder()
      .update(VisibilityPlacement)
      .set({ status: VisibilityPlacementStatus.EXHAUSTED })
      .where('status = :active', {
        active: VisibilityPlacementStatus.ACTIVE,
      })
      .andWhere('budget_rial > 0 AND spent_rial >= budget_rial')
      .execute();
    return result.affected ?? 0;
  }
}
