import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, LessThanOrEqual, Repository } from 'typeorm';
import { ProviderSubscription } from '../entities/provider-subscription.entity';
import { SubscriptionStatus } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for provider_subscriptions. */
@Injectable()
export class ProviderSubscriptionRepository {
  constructor(
    @InjectRepository(ProviderSubscription)
    private readonly repo: Repository<ProviderSubscription>,
  ) {}

  private scoped(em?: EntityManager): Repository<ProviderSubscription> {
    return em ? em.getRepository(ProviderSubscription) : this.repo;
  }

  findByProvider(
    providerId: string,
    em?: EntityManager,
  ): Promise<ProviderSubscription | null> {
    return this.scoped(em).findOne({ where: { providerId } });
  }

  async save(
    data: Partial<ProviderSubscription>,
    em?: EntityManager,
  ): Promise<ProviderSubscription> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  async update(
    id: string,
    data: Partial<ProviderSubscription>,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, data);
  }

  /**
   * Subscriptions whose period has run out and which asked to renew.
   *
   * Ordered oldest-first so a backlog after an outage is worked through in
   * the order the periods actually ended, rather than by whoever happens to
   * sort first.
   */
  findDueForRenewal(now: Date, limit: number): Promise<ProviderSubscription[]> {
    return this.repo.find({
      where: {
        autoRenew: true,
        status: SubscriptionStatus.ACTIVE,
        periodEnd: LessThanOrEqual(now),
      },
      order: { periodEnd: 'ASC' },
      take: limit,
    });
  }

  /** Expired subscriptions still marked active, for the lapse sweep. */
  findLapsed(now: Date, limit: number): Promise<ProviderSubscription[]> {
    return this.repo.find({
      where: {
        autoRenew: false,
        status: SubscriptionStatus.ACTIVE,
        periodEnd: LessThanOrEqual(now),
      },
      take: limit,
    });
  }
}
