import { Injectable } from '@nestjs/common';
import {
  ProviderRepository,
  ProviderSearchRow,
} from '../providers/repositories/provider.repository';
import { ProviderPhotoRepository } from '../providers/repositories/provider-photo.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { ReviewRepository } from '../reviews/repositories/review.repository';
import { VerticalRepository } from '../verticals/repositories/vertical.repository';
import { VisibilityService } from '../visibility/visibility.service';
import {
  DEFAULT_SEARCH_RADIUS_KM,
  SearchQueryDto,
} from './dto/search.query';
import { SearchResultResponse } from './dto/search.response';
import { VerticalResponse } from './dto/vertical.response';
import { Paginated } from '../../common/dto/paginated.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import { boundingBox } from '../../common/utils/geo.util';
import { VisibilityPlacementType } from '../../common/enums';

/**
 * What the ranker actually shuffles.
 *
 * A superset of the response, with two additions that never reach the wire:
 * `placementId` (the billing identity — see RankedItem) and an optional
 * `username`, which is what distinguishes a real result from the placeholder
 * below. A placement whose provider is not on this page has no row to render
 * from, and rather than issuing a query per ad, it is handed to the density
 * cap as an id-only stub and dropped afterwards. Modelling the stub in the
 * type is what keeps that from needing a cast.
 */
type RankedSearchItem = Omit<SearchResultResponse, 'username'> & {
  username?: string;
  placementId?: string;
};

/**
 * Discovery — `GET /public/search` (D4-T09) and `GET /public/verticals`
 * (D4-T10).
 *
 * ── WHY THIS ENDPOINT MATTERS MORE THAN ITS SIZE SUGGESTS ─────────────────
 *
 * `FEATURE_VISIBILITY` has been built, tested and dark since Generation 3
 * for exactly one reason: paid placement had nowhere to be placed
 * (`api-gap.md` §8.3). Ranking is the surface a placement is sold against,
 * so this file is the thing standing between a finished revenue line and a
 * dead one. It is also what makes Vaghty a channel that brings a barber
 * clients rather than a tool that manages the ones they already have.
 *
 * ── THE ONE RULE THAT IS NOT NEGOTIABLE HERE ──────────────────────────────
 *
 * Sponsored results are interleaved by `VisibilityService.rank()`, which
 * applies the one-in-five density cap internally. This service never
 * inserts a sponsored result itself and never decides how many may appear.
 * That is not politeness about layering: a ranking path that quietly showed
 * more ads would earn MORE money and produce no failing test and no error
 * in any log. Rules whose violation is profitable have to be structural,
 * which is why the cap lives inside the service that is called
 * unconditionally rather than in a parameter this one could pass wrong.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly providers: ProviderRepository,
    private readonly photos: ProviderPhotoRepository,
    private readonly services: ServiceRepository,
    private readonly reviews: ReviewRepository,
    private readonly verticals: VerticalRepository,
    private readonly visibility: VisibilityService,
  ) {}

  /** D4-T10. */
  async listVerticals(): Promise<VerticalResponse[]> {
    const rows = await this.verticals.listActive();
    return rows.map(VerticalResponse.fromEntity);
  }

  /** D4-T09. */
  async search(
    query: SearchQueryDto,
  ): Promise<Paginated<SearchResultResponse>> {
    // A coordinate is a pair or it is nothing. Enforced here rather than in
    // the DTO because it is a rule ABOUT TWO FIELDS, and the same rule the
    // database enforces on the stored side (CHK_providers_geo_pair). A lone
    // latitude silently ignored would return the whole city and look like
    // the radius filter was broken.
    const hasLat = query.lat !== undefined;
    const hasLng = query.lng !== undefined;
    if (hasLat !== hasLng) {
      throw new DomainException('VALIDATION_ERROR');
    }

    // A point without a radius means "near me" — answered with a default
    // rather than with the whole country, which is what an unbounded radius
    // would silently become.
    const radiusKm = hasLat
      ? (query.radiusKm ?? DEFAULT_SEARCH_RADIUS_KM)
      : undefined;

    const box =
      hasLat && radiusKm !== undefined
        ? boundingBox(query.lat as number, query.lng as number, radiusKm)
        : null;

    const [rows, total] = await this.providers.searchApproved(
      {
        q: query.q,
        city: query.city,
        vertical: query.vertical,
        lat: query.lat,
        lng: query.lng,
        radiusKm,
        sort: query.sort,
        page: query.page,
        limit: query.limit,
      },
      box,
    );

    const providerIds = rows.map((row) => row.provider.id);
    // Three independent aggregates over the same page of ids. In parallel
    // rather than sequentially: none depends on another, and this is the
    // most-hit unauthenticated route in the product, so serialising them
    // would add two round-trips to every search for nothing.
    const [ratings, covers, serviceSummaries] = await Promise.all([
      this.reviews.aggregateForProviders(providerIds),
      this.photos.findCoversFor(providerIds),
      this.services.summariseActiveFor(providerIds),
    ]);

    const toResult = (
      row: ProviderSearchRow,
      sponsored: boolean,
      placementId?: string,
    ): RankedSearchItem => {
      const rating = ratings.get(row.provider.id);
      const services = serviceSummaries.get(row.provider.id);
      return {
        ...SearchResultResponse.fromProvider(row.provider, {
          distanceKm: row.distanceKm,
          ratingAverage: rating?.average ?? null,
          ratingCount: rating?.count ?? 0,
          sponsored,
          coverPhotoUrl: covers.get(row.provider.id) ?? null,
          serviceCount: services?.serviceCount ?? 0,
          // Absent, not zero. A provider with no active services has no
          // price to show, and «از ۰ تومان» is a lie that reads as a bug.
          startingPriceRial: services?.startingPriceRial ?? null,
        }),
        ...(placementId ? { placementId } : {}),
      };
    };

    const organic: RankedSearchItem[] = rows.map((row) => toResult(row, false));

    // `rating` cannot be an ORDER BY in the provider repository — reviews are
    // another module's table, and reaching across for one column would put a
    // join in the one class that owns providers. The page is already bounded
    // to `limit` rows, so re-sorting it here costs nothing.
    //
    // The consequence is real and worth being explicit about: this orders
    // WITHIN the page, so page 2 is "the next page, best-rated first" and not
    // "the next best-rated providers". A globally rating-ordered search needs
    // a materialised rating column on providers, which is a different piece
    // of work from shipping discovery.
    if (query.sort === 'rating') {
      organic.sort(
        (left, right) =>
          (right.ratingAverage ?? -1) - (left.ratingAverage ?? -1),
      );
    }

    const ranked = await this.visibility.rank<RankedSearchItem>({
      organic,
      // Which slot type is on sale depends on what the searcher narrowed by.
      // A city search is a neighbourhood placement's whole reason to exist;
      // everything else falls to the category slot, scoped to the vertical
      // when there is one and platform-wide when there is not.
      type: query.city
        ? VisibilityPlacementType.NEIGHBORHOOD_TOP
        : VisibilityPlacementType.CATEGORY_TOP,
      scope: query.city
        ? query.city.trim().toLowerCase()
        : (query.vertical ?? null),
      toItem: (placement) => {
        const row = rows.find(
          (candidate) => candidate.provider.id === placement.providerId,
        );
        if (row) {
          return toResult(row, true, placement.id);
        }
        // Paying to rank in a search you do not match should not put you in
        // it. The stub keeps the density cap's arithmetic honest — the slot
        // is consumed — while rendering nothing.
        return {
          id: placement.providerId,
          sponsored: true,
          placementId: placement.id,
          displayName: '',
          category: '',
          city: null,
          bio: null,
          distanceKm: null,
          ratingAverage: null,
          ratingCount: 0,
          coverPhotoUrl: null,
          serviceCount: 0,
          startingPriceRial: null,
        };
      },
    });

    const items: SearchResultResponse[] = [];
    for (const item of ranked) {
      if (item.username === undefined) {
        continue;
      }
      const { placementId: _placementId, ...result } = item;
      items.push(result as SearchResultResponse);
    }

    return Paginated.of(items, total, query);
  }
}
