import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { SubscriptionPlan } from '../entities/subscription-plan.entity';
import { SubscriptionPlanCode } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for subscription_plans. */
@Injectable()
export class SubscriptionPlanRepository {
  constructor(
    @InjectRepository(SubscriptionPlan)
    private readonly repo: Repository<SubscriptionPlan>,
  ) {}

  findByCode(
    code: SubscriptionPlanCode,
    em?: EntityManager,
  ): Promise<SubscriptionPlan | null> {
    const repo = em ? em.getRepository(SubscriptionPlan) : this.repo;
    return repo.findOne({ where: { code } });
  }

  listActive(): Promise<SubscriptionPlan[]> {
    return this.repo.find({
      where: { active: true },
      order: { monthlyPriceRial: 'ASC' },
    });
  }
}
