import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DeepPartial,
  EntityManager,
  IsNull,
  MoreThan,
  Repository,
} from 'typeorm';
import { RefreshToken } from '../entities/refresh-token.entity';
import { AuthSubjectType } from '../../../common/enums';

/**
 * The ONLY class allowed to touch TypeORM for the refresh_tokens table.
 * Tokens are hashed at rest for the same reason OTP codes are (see the
 * entity's own header) — a DB leak alone must not be equivalent to
 * stealing every user's session.
 */
@Injectable()
export class RefreshTokenRepository {
  constructor(
    @InjectRepository(RefreshToken)
    private readonly repo: Repository<RefreshToken>,
  ) {}

  private scoped(em?: EntityManager): Repository<RefreshToken> {
    return em ? em.getRepository(RefreshToken) : this.repo;
  }

  /** revokedAt IS NULL AND expiresAt > now — the "is this refresh token still good" check. */
  findValidByHash(tokenHash: string, now: Date): Promise<RefreshToken | null> {
    return this.repo.findOne({
      where: { tokenHash, revokedAt: IsNull(), expiresAt: MoreThan(now) },
    });
  }

  /** Includes revoked rows — needed to DETECT reuse of an already-rotated token, not just validate a live one. */
  findByHash(tokenHash: string): Promise<RefreshToken | null> {
    return this.repo.findOne({ where: { tokenHash } });
  }

  /**
   * Populates exactly the ONE foreign-key column matching subjectType,
   * mirroring the entity's own three-branch CHECK constraint exactly. The
   * explicit null baseline before the switch makes the "exactly one
   * populated, the other two null" invariant visible in the code itself
   * rather than relying on the other two columns defaulting to undefined.
   */
  insertFor(
    subjectType: AuthSubjectType,
    subjectId: string,
    tokenHash: string,
    expiresAt: Date,
    em?: EntityManager,
  ): Promise<RefreshToken> {
    const repo = this.scoped(em);
    const data: DeepPartial<RefreshToken> = {
      subjectType,
      tokenHash,
      expiresAt,
      clientId: null,
      providerId: null,
      adminId: null,
    };
    switch (subjectType) {
      case AuthSubjectType.CLIENT:
        data.clientId = subjectId;
        break;
      case AuthSubjectType.PROVIDER:
        data.providerId = subjectId;
        break;
      case AuthSubjectType.ADMIN:
        data.adminId = subjectId;
        break;
    }
    return repo.save(repo.create(data));
  }

  async revoke(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).update({ id }, { revokedAt: new Date() });
  }

  /**
   * The "rotated token reused → kill the whole family" hammer, and
   * logout-everywhere. Bulk update touching zero-or-many rows → void.
   */
  async revokeAllForSubject(
    subjectType: AuthSubjectType,
    subjectId: string,
    em?: EntityManager,
  ): Promise<void> {
    const repo = this.scoped(em);
    const subjectColumn =
      subjectType === AuthSubjectType.CLIENT
        ? { clientId: subjectId }
        : subjectType === AuthSubjectType.PROVIDER
          ? { providerId: subjectId }
          : { adminId: subjectId };
    // Only touch still-live tokens — an already-revoked row keeps its
    // original revokedAt rather than being stamped with a later timestamp.
    await repo.update(
      { subjectType, ...subjectColumn, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }
}
