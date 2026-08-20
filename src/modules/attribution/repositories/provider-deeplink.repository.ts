import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { ProviderDeeplink } from '../entities/provider-deeplink.entity';

/** The ONLY class allowed to touch TypeORM for the provider_deeplinks table. */
@Injectable()
export class ProviderDeeplinkRepository {
  constructor(
    @InjectRepository(ProviderDeeplink)
    private readonly repo: Repository<ProviderDeeplink>,
  ) {}

  private scoped(em?: EntityManager): Repository<ProviderDeeplink> {
    return em ? em.getRepository(ProviderDeeplink) : this.repo;
  }

  /** Active links only: a revoked token must stop attributing immediately. */
  findActiveByToken(
    token: string,
    em?: EntityManager,
  ): Promise<ProviderDeeplink | null> {
    return this.scoped(em).findOne({ where: { token, revokedAt: IsNull() } });
  }

  listByProvider(providerId: string): Promise<ProviderDeeplink[]> {
    return this.repo.find({
      where: { providerId },
      order: { createdAt: 'DESC' },
    });
  }

  insert(data: {
    providerId: string;
    token: string;
    label?: string | null;
  }): Promise<ProviderDeeplink> {
    return this.repo.save(
      this.repo.create({ ...data, label: data.label ?? null }),
    );
  }

  /**
   * Fire-and-forget increment. Deliberately a bare atomic UPDATE rather than
   * a read-modify-write: a click counter losing a tick under contention is
   * acceptable, holding a row lock on the booking path is not.
   */
  async recordClick(id: string): Promise<void> {
    await this.repo.increment({ id }, 'clickCount', 1);
  }

  async revoke(providerId: string, id: string): Promise<boolean> {
    const result = await this.repo
      .createQueryBuilder()
      .update(ProviderDeeplink)
      .set({ revokedAt: new Date() })
      .where('id = :id AND provider_id = :providerId AND revoked_at IS NULL', {
        id,
        providerId,
      })
      .execute();
    return (result.affected ?? 0) > 0;
  }
}
