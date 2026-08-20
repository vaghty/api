import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { ProviderKnownClient } from '../entities/provider-known-client.entity';
import { returnedRows } from '../../../common/utils/raw-result.util';

/** The ONLY class allowed to touch TypeORM for the provider_known_clients table. */
@Injectable()
export class ProviderKnownClientRepository {
  constructor(
    @InjectRepository(ProviderKnownClient)
    private readonly repo: Repository<ProviderKnownClient>,
  ) {}

  private scoped(em?: EntityManager): Repository<ProviderKnownClient> {
    return em ? em.getRepository(ProviderKnownClient) : this.repo;
  }

  /**
   * Was this phone on the provider's roster BEFORE the given moment?
   *
   * The `registeredAt < before` clause is the anti-abuse rule, not a
   * refinement of it: without it a provider could upload every client's
   * number after the fact and never pay commission again. `before` is always
   * the booking's own creation time, never "now".
   */
  async wasRegisteredBefore(
    providerId: string,
    phone: string,
    before: Date,
    em?: EntityManager,
  ): Promise<boolean> {
    const found = await this.scoped(em)
      .createQueryBuilder('k')
      .where('k.provider_id = :providerId', { providerId })
      .andWhere('k.phone = :phone', { phone })
      .andWhere('k.registered_at < :before', { before })
      .andWhere('k.revoked_at IS NULL')
      .getExists();
    return found;
  }

  listActive(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[ProviderKnownClient[], number]> {
    return this.repo.findAndCount({
      where: { providerId, revokedAt: IsNull() },
      order: { registeredAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  findByPhone(
    providerId: string,
    phone: string,
    em?: EntityManager,
  ): Promise<ProviderKnownClient | null> {
    return this.scoped(em).findOne({ where: { providerId, phone } });
  }

  /**
   * Add phones to the roster, skipping any already present.
   *
   * `ON CONFLICT DO NOTHING` rather than an upsert, deliberately: re-adding
   * an existing number must NOT refresh its `registeredAt`, or the anti-abuse
   * window could be reset simply by re-importing the same list. Returns the
   * count actually inserted so a bulk import can report honestly.
   */
  async addMany(
    providerId: string,
    entries: Array<{ phone: string; label?: string | null }>,
    em?: EntityManager,
  ): Promise<number> {
    if (entries.length === 0) {
      return 0;
    }
    const manager = em ?? this.repo.manager;
    const values = entries
      .map((_, index) => `($1, $${index * 2 + 2}, $${index * 2 + 3})`)
      .join(', ');
    const params: unknown[] = [providerId];
    for (const entry of entries) {
      params.push(entry.phone, entry.label ?? null);
    }
    const inserted = returnedRows<{ id: string }>(
      await manager.query(
        `INSERT INTO provider_known_clients (provider_id, phone, label)
         VALUES ${values}
         ON CONFLICT (provider_id, phone) DO NOTHING
         RETURNING id`,
        params,
      ),
    );
    return inserted.length;
  }

  /** Soft removal — the row and its registration date survive. */
  async revoke(
    providerId: string,
    id: string,
    em?: EntityManager,
  ): Promise<boolean> {
    const result = await this.scoped(em)
      .createQueryBuilder()
      .update(ProviderKnownClient)
      .set({ revokedAt: new Date() })
      .where('id = :id AND provider_id = :providerId AND revoked_at IS NULL', {
        id,
        providerId,
      })
      .execute();
    return (result.affected ?? 0) > 0;
  }
}
