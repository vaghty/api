import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Provider } from '../entities/provider.entity';
import { Language, ProviderStatus } from '../../../common/enums';
import { derivePlaceholderUsername } from '../utils/username-placeholder.util';

export const SEARCH_SORTS = ['relevance', 'distance', 'rating', 'newest'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

export interface ProviderSearchCriteria {
  q?: string;
  city?: string;
  vertical?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  sort: SearchSort;
  page: number;
  limit: number;
}

export interface ProviderSearchRow {
  provider: Provider;
  /** Straight-line kilometres from the caller, or null when no point was given. */
  distanceKm: number | null;
}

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
  /**
   * The discovery query behind `GET /public/search` (D4-T09).
   *
   * ── APPROVED-ONLY IS STRUCTURAL, NOT A FILTER ─────────────────────────
   *
   * `status = 'approved'` is the first predicate and the two discovery
   * indexes are PARTIAL over it, so a pending or suspended provider is not
   * merely filtered out of the results — they are not in the index the
   * planner uses at all. This is the same discipline `findApprovedByUsername`
   * carries, extended to the one other route that exposes providers to
   * strangers. A provider must also have claimed a username: without one
   * there is no page to send the searcher to, and a result that cannot be
   * clicked is worse than no result.
   *
   * ── WHY THERE IS NO PostGIS ───────────────────────────────────────────
   *
   * A bounding box narrows the candidate set on a plain btree index, and an
   * exact haversine then orders and cuts what survives. At the radius a
   * person actually searches — a neighbourhood, a city — this is correct to
   * within metres, and it costs one index instead of an extension that the
   * ops runbook, the Docker image and every future restore would have to
   * carry. The box is computed in the SERVICE, where the latitude-dependent
   * longitude degree is a testable pure function rather than trigonometry
   * embedded in a query string.
   *
   * The box is a PREFILTER and not the answer: it is a square around a
   * circle, so it admits corners up to ~41% further away than the radius.
   * The haversine HAVING clause below is what actually enforces `radiusKm`.
   *
   * ── SORTS ─────────────────────────────────────────────────────────────
   *
   * `relevance` with a `q` orders by trigram similarity — the same operator
   * class the GIN index is built on. Without a `q` there is nothing to be
   * relevant to, so it degrades to distance when a point was given and to
   * newest otherwise. Every sort ends with `id` as a tiebreak, or paging
   * shows the same provider twice.
   */
  async searchApproved(
    criteria: ProviderSearchCriteria,
    box: {
      minLat: number;
      maxLat: number;
      minLng: number;
      maxLng: number;
    } | null,
  ): Promise<[ProviderSearchRow[], number]> {
    const qb = this.repo
      .createQueryBuilder('p')
      .where('p.status = :approved', { approved: ProviderStatus.APPROVED })
      .andWhere('p.username IS NOT NULL');

    if (criteria.vertical) {
      qb.andWhere('p.category = :vertical', { vertical: criteria.vertical });
    }
    if (criteria.city) {
      // Case- and whitespace-insensitive equality, not a LIKE: «تهران» and
      // «Tehran » are the same city, but a substring match would make
      // "Rey" match "Tehran-Rey" and every other city containing it.
      qb.andWhere('lower(btrim(p.city)) = lower(btrim(:city))', {
        city: criteria.city,
      });
    }
    if (criteria.q) {
      qb.andWhere('(p.display_name ILIKE :like OR p.bio ILIKE :like)', {
        like: `%${criteria.q}%`,
      });
    }
    if (box) {
      qb.andWhere('p.latitude BETWEEN :minLat AND :maxLat', {
        minLat: box.minLat,
        maxLat: box.maxLat,
      }).andWhere('p.longitude BETWEEN :minLng AND :maxLng', {
        minLng: box.minLng,
        maxLng: box.maxLng,
      });
    }

    const hasPoint =
      criteria.lat !== undefined && criteria.lng !== undefined;

    // Haversine, 6371 km mean Earth radius, as a selected expression so it
    // can be both ordered on and returned without computing it twice.
    const distanceExpr = hasPoint
      ? `6371 * acos(LEAST(1, GREATEST(-1,
           cos(radians(:originLat)) * cos(radians(p.latitude))
             * cos(radians(p.longitude) - radians(:originLng))
           + sin(radians(:originLat)) * sin(radians(p.latitude))
         )))`
      : null;

    if (distanceExpr) {
      qb.setParameters({
        originLat: criteria.lat,
        originLng: criteria.lng,
      });
      // LEAST/GREATEST clamp the cosine into [-1, 1]. Floating point can
      // push it a hair outside for a provider at the exact search point, and
      // `acos` of 1.0000000000000002 is NaN in Postgres as it is everywhere
      // else — one row at zero distance would otherwise poison the sort.
      if (criteria.radiusKm !== undefined) {
        qb.andWhere(`${distanceExpr} <= :radiusKm`, {
          radiusKm: criteria.radiusKm,
        });
      }
    }

    const total = await qb.clone().getCount();

    const effectiveSort: SearchSort =
      criteria.sort === 'relevance' && !criteria.q
        ? hasPoint
          ? 'distance'
          : 'newest'
        : criteria.sort;

    switch (effectiveSort) {
      case 'distance':
        if (distanceExpr) {
          qb.orderBy(distanceExpr, 'ASC');
        } else {
          // Asked to sort by distance from nowhere. Answering with an
          // arbitrary order that LOOKS distance-sorted would be worse than
          // falling back visibly to the one order that is always defined.
          qb.orderBy('p.created_at', 'DESC');
        }
        break;
      case 'relevance':
        qb.orderBy('similarity(p.display_name, :simQ)', 'DESC').setParameter(
          'simQ',
          criteria.q,
        );
        break;
      case 'rating':
        // Rating lives in another table and another module. Ordering by it
        // here would mean this repository joining `reviews`, which belongs
        // to ReviewRepository — so the ordering is applied in the service
        // over the aggregate it already fetches. The stable order here is
        // what that re-sort is applied to.
        qb.orderBy('p.created_at', 'DESC');
        break;
      case 'newest':
      default:
        qb.orderBy('p.created_at', 'DESC');
        break;
    }
    qb.addOrderBy('p.id', 'ASC');

    // The distance is SELECTED, not recomputed in TypeScript from the
    // returned coordinates. A second implementation of the same formula on
    // the other side of the wire is a real drift risk, and the way it fails
    // is the worst kind: a provider filtered IN by the SQL radius but
    // displayed with a distance that says they are outside it.
    //
    // `offset`/`limit` rather than `skip`/`take`: the latter wraps the query
    // in a DISTINCT id sub-select to survive row-multiplying joins, and that
    // wrapper drops the raw alias this reads. There are no such joins here,
    // so the plain form is both correct and cheaper.
    if (distanceExpr) {
      qb.addSelect(distanceExpr, 'distance_km');
    }

    const { entities, raw } = await qb
      .offset((criteria.page - 1) * criteria.limit)
      .limit(criteria.limit)
      .getRawAndEntities<{ distance_km: string | null }>();

    return [
      entities.map((provider, index) => {
        const distance = raw[index]?.distance_km;
        return {
          provider,
          distanceKm:
            distance === null || distance === undefined
              ? null
              : Number(distance),
        };
      }),
      total,
    ];
  }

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
