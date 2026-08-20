import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { VandarCredential } from '../entities/vandar-credential.entity';
import { returnedRows } from '../../../../common/utils/raw-result.util';

/** The ONLY class allowed to touch TypeORM for the vandar_credentials table. */
@Injectable()
export class VandarCredentialRepository {
  constructor(
    @InjectRepository(VandarCredential)
    private readonly repo: Repository<VandarCredential>,
  ) {}

  private scoped(em?: EntityManager): Repository<VandarCredential> {
    return em ? em.getRepository(VandarCredential) : this.repo;
  }

  findByBusiness(
    businessName: string,
    em?: EntityManager,
  ): Promise<VandarCredential | null> {
    return this.scoped(em).findOne({ where: { businessName } });
  }

  /**
   * Seed the row from the bootstrap pair, but only if nothing is stored yet.
   *
   * `ON CONFLICT DO NOTHING` rather than an upsert, deliberately: on every
   * restart the env still holds the ORIGINAL bootstrap pair, which by then is
   * long dead. Overwriting a live rotated token with that stale value would
   * lock the platform out of Vandar on a routine deploy.
   */
  async seedIfAbsent(
    data: {
      businessName: string;
      accessToken: string;
      refreshToken: string;
      accessTokenExpiresAt: Date;
      refreshTokenExpiresAt: Date;
    },
    em?: EntityManager,
  ): Promise<boolean> {
    const manager = em ?? this.repo.manager;
    const inserted = returnedRows<{ id: string }>(
      await manager.query(
        `INSERT INTO vandar_credentials
         (business_name, access_token, refresh_token,
          access_token_expires_at, refresh_token_expires_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_name) DO NOTHING
       RETURNING id`,
        [
          data.businessName,
          data.accessToken,
          data.refreshToken,
          data.accessTokenExpiresAt,
          data.refreshTokenExpiresAt,
        ],
      ),
    );
    return inserted.length > 0;
  }

  /** Persist a freshly rotated pair. */
  async rotate(
    businessName: string,
    data: {
      accessToken: string;
      refreshToken: string;
      accessTokenExpiresAt: Date;
      refreshTokenExpiresAt: Date;
    },
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em)
      .createQueryBuilder()
      .update(VandarCredential)
      .set({
        ...data,
        lastRotatedAt: new Date(),
        rotationCount: () => 'rotation_count + 1',
      })
      .where('business_name = :businessName', { businessName })
      .execute();
  }
}
