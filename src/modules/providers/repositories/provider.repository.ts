import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Provider } from '../entities/provider.entity';
import { Language, ProviderStatus } from '../../../common/enums';
import { derivePlaceholderUsername } from '../utils/username-placeholder.util';

/**
 * The ONLY class allowed to touch TypeORM for the providers table.
 * `findApprovedByUsername` is the single most security-relevant method here:
 * the public module and reservation-hold creation call ONLY this variant, so
 * a pending or suspended provider is structurally invisible to clients —
 * there is no separate "is it visible" check living elsewhere that could be
 * forgotten.
 */
@Injectable()
export class ProviderRepository {
  constructor(
    @InjectRepository(Provider) private readonly repo: Repository<Provider>,
  ) {}

  private scoped(em?: EntityManager): Repository<Provider> {
    return em ? em.getRepository(Provider) : this.repo;
  }

  findById(id: string): Promise<Provider | null> {
    return this.repo.findOne({ where: { id } });
  }

  findByPhone(phone: string): Promise<Provider | null> {
    return this.repo.findOne({ where: { phone } });
  }

  findByUsername(username: string): Promise<Provider | null> {
    return this.repo.findOne({ where: { username } });
  }

  /**
   * WHERE username=$1 AND status='approved'. Every public-facing read and
   * the hold-creation flow must go through this method and never
   * findByUsername + a manual status check — that would leave a second
   * place where "is this provider bookable" could silently drift out of
   * sync.
   */
  findApprovedByUsername(username: string): Promise<Provider | null> {
    return this.repo.findOne({
      where: { username, status: ProviderStatus.APPROVED },
    });
  }

  /** relations: photos ordered by sortOrder — the shape /providers/me needs. */
  findByIdWithProfile(id: string): Promise<Provider | null> {
    return this.repo.findOne({
      where: { id },
      relations: { photos: true },
      order: { photos: { sortOrder: 'ASC' } },
    });
  }

  /**
   * Cheap pre-check for a friendly validation error before the DTO layer
   * commits to an insert/update. The unique index on username remains the
   * real guarantee under concurrent requests — this is a UX nicety, not the
   * safety net.
   */
  async existsByUsername(username: string): Promise<boolean> {
    return this.repo.existsBy({ username });
  }

  /**
   * First-OTP-verification signup path for a provider. status defaults to
   * 'approved' (entity/DB default) — providers go public immediately, with no
   * admin-approval gate. displayName is seeded from the phone's last 4 digits as a
   * throwaway placeholder; profile completion (Phase 7) overwrites it.
   *
   * username has no DB default and is NOT NULL + unique, so a row can't be
   * inserted without one — it's seeded from the phone's own digits (phone is
   * itself unique, so this placeholder can never collide) until the
   * provider sets their real, human-chosen username via the set-once
   * POST /providers/me/username endpoint (Phase 7). The formula itself lives
   * in derivePlaceholderUsername so Phase 7's set-once check can recompute
   * and compare against it, since a plain null-check can't detect "already
   * set" on a NOT NULL column.
   */
  createVerified(
    phone: string,
    preferredLang: Language,
    em?: EntityManager,
  ): Promise<Provider> {
    const placeholderName = `User ${phone.slice(-4)}`;
    const placeholderUsername = derivePlaceholderUsername(phone);
    const provider = this.scoped(em).create({
      phone,
      username: placeholderUsername,
      preferredLang,
      displayName: placeholderName,
      phoneVerifiedAt: new Date(),
    });
    return this.scoped(em).save(provider);
  }

  async updateProfile(
    id: string,
    patch: Partial<
      Pick<
        Provider,
        'displayName' | 'category' | 'bio' | 'address' | 'preferredLang'
      >
    >,
  ): Promise<Provider> {
    await this.repo.update({ id }, patch);
    return this.repo.findOneOrFail({ where: { id } });
  }

  /**
   * Plain update — the service is responsible for enforcing set-once +
   * blocklist rules BEFORE calling this. The unique index on username is
   * still the backstop against a concurrent duplicate set (translated to
   * USERNAME_TAKEN by the exception filter in a later phase).
   */
  async setUsername(
    id: string,
    username: string,
    em?: EntityManager,
  ): Promise<Provider> {
    const repo = this.scoped(em);
    await repo.update({ id }, { username });
    return repo.findOneOrFail({ where: { id } });
  }

  /** Admin approve/suspend. */
  findByCalendarFeedToken(token: string): Promise<Provider | null> {
    return this.scoped().findOne({ where: { calendarFeedToken: token } });
  }

  async setCalendarFeedToken(
    id: string,
    token: string | null,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, { calendarFeedToken: token });
  }

  async updateStatus(
    id: string,
    status: ProviderStatus,
    em?: EntityManager,
  ): Promise<Provider> {
    const repo = this.scoped(em);
    await repo.update({ id }, { status });
    return repo.findOneOrFail({ where: { id } });
  }

  /** The admin provider-review queue. */
  findPagedByStatus(
    status: ProviderStatus,
    page: number,
    limit: number,
  ): Promise<[Provider[], number]> {
    return this.repo.findAndCount({
      where: { status },
      relations: { photos: true },
      order: { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }
}
