import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { Service } from '../entities/service.entity';

type InsertServiceData = Pick<
  Service,
  'providerId' | 'name' | 'durationMin' | 'priceRial'
> &
  Partial<Pick<Service, 'depositFloorBp'>>;

/**
 * The ONLY class allowed to touch TypeORM for the services table. There is
 * deliberately NO delete/hard-remove method on this class, ever:
 * ReservationLineItem snapshots name/duration/price at booking time
 * precisely so a service can be soft-deactivated later without corrupting
 * any historical reservation that references it (the FK is RESTRICT, not
 * CASCADE, for the same reason).
 */
@Injectable()
export class ServiceRepository {
  constructor(
    @InjectRepository(Service) private readonly repo: Repository<Service>,
  ) {}

  private scoped(em?: EntityManager): Repository<Service> {
    return em ? em.getRepository(Service) : this.repo;
  }

  /** The owner sees active AND inactive services; the public module always passes activeOnly:true. */
  listByProvider(
    providerId: string,
    opts?: { activeOnly?: boolean },
  ): Promise<Service[]> {
    return this.repo.find({
      where: opts?.activeOnly ? { providerId, active: true } : { providerId },
      order: { createdAt: 'ASC' },
    });
  }

  /** id + providerId both in the WHERE — ownership enforced by the query, not a later comparison. */
  findOwned(id: string, providerId: string): Promise<Service | null> {
    return this.repo.findOne({ where: { id, providerId } });
  }

  /**
   * COUNT of a provider's still-active services. Used by the auth verify flow
   * to derive `profileComplete` (a provider isn't bookable — hasn't finished
   * onboarding — until they have at least one active service). A count, not a
   * fetch, so no rows cross the wire just to check emptiness.
   */
  countActiveByProvider(providerId: string): Promise<number> {
    return this.repo.countBy({ providerId, active: true });
  }

  /**
   * Returns rows only for ids that are both active and owned by this
   * provider. Does NOT throw on a partial match — the caller must compare
   * `result.length === ids.length` and treat any shortfall as
   * SERVICE_NOT_AVAILABLE. Keeping that decision in the service layer keeps
   * this repository free of business-rule knowledge.
   */
  findActiveOwnedByIds(ids: string[], providerId: string): Promise<Service[]> {
    return this.repo.find({
      where: { id: In(ids), providerId, active: true },
    });
  }

  insert(data: InsertServiceData, em?: EntityManager): Promise<Service> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  async update(
    id: string,
    patch: Partial<
      Pick<Service, 'name' | 'durationMin' | 'priceRial' | 'depositFloorBp'>
    >,
    em?: EntityManager,
  ): Promise<Service> {
    const repo = this.scoped(em);
    await repo.update({ id }, patch);
    return repo.findOneOrFail({ where: { id } });
  }

  /** Soft-delete only — sets active=false. The row and its historical line-item references live forever. */
  async deactivate(id: string, em?: EntityManager): Promise<Service> {
    const repo = this.scoped(em);
    await repo.update({ id }, { active: false });
    return repo.findOneOrFail({ where: { id } });
  }
}
