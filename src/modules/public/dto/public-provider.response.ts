import { ApiProperty } from '@nestjs/swagger';
import { Provider } from '../../providers/entities/provider.entity';
import { ProviderPhoto } from '../../providers/entities/provider-photo.entity';
import { Service } from '../../providers/entities/service.entity';
import { ProviderCategory } from '../../../common/enums';

/**
 * One portfolio photo on the public profile. Deliberately its own class, not
 * a reuse of providers/dto/provider-photo.response.ts — this module owns its
 * response contract independently of the owner-facing shape (see
 * reservation-contact.util.ts's header for the same "no cross-module DTO
 * dependency" rule applied elsewhere). The shape happens to be identical
 * today (id, url, sortOrder are already public-safe), but that's incidental,
 * not a reason to couple the two modules.
 */
export class PublicPhotoResponse {
  @ApiProperty() id: string;

  @ApiProperty() url: string;

  @ApiProperty() sortOrder: number;

  static fromEntity(photo: ProviderPhoto): PublicPhotoResponse {
    return { id: photo.id, url: photo.url, sortOrder: photo.sortOrder };
  }
}

/**
 * One bookable service on the public profile. Deliberately excludes `active`
 * — the caller already filtered to active-only rows (ServiceRepository
 * .listByProvider(id, { activeOnly: true })), so the flag would be both
 * redundant and outside the exact field list docs/roadmap.md Phase 9
 * specifies for this endpoint.
 */
export class PublicServiceResponse {
  @ApiProperty() id: string;

  @ApiProperty() name: string;

  @ApiProperty() durationMin: number;

  @ApiProperty({ description: 'Always Rial, never Toman.' }) priceRial: number;

  @ApiProperty({
    example: 3000,
    description:
      "This service's own deposit floor in basis points (3000 = 30%). The " +
      'EFFECTIVE floor for a given booking may be higher — the platform ' +
      "minimum and the client's credibility tier both raise it — so this is " +
      'the number to render as "pay from N%" on the profile, not the number to ' +
      'charge. Call /quote for the authoritative amount.',
  })
  depositFloorBp: number;

  static fromEntity(service: Service): PublicServiceResponse {
    return {
      id: service.id,
      name: service.name,
      durationMin: service.durationMin,
      priceRial: service.priceRial,
      depositFloorBp: service.depositFloorBp,
    };
  }
}

/**
 * GET /public/providers/:username — the entire public booking-page payload.
 * Security-critical by omission: there is no `id`, `phone`, `status`, or
 * `subscriptionStatus` field anywhere on this class, so leaking any of them
 * is a compile error waiting to happen, not a runtime filter that could be
 * forgotten (docs/vaghty.md §12 — never expose a phone number pre-payment;
 * "no status oracle" — pending/suspended/unknown all reach this the same way,
 * via PublicService.loadApprovedProvider throwing PROVIDER_NOT_FOUND first).
 */
export class PublicProviderResponse {
  @ApiProperty() username: string;

  @ApiProperty() displayName: string;

  @ApiProperty({ enum: ProviderCategory }) category: ProviderCategory;

  @ApiProperty({ type: String, nullable: true }) bio: string | null;

  @ApiProperty({ type: String, nullable: true }) address: string | null;

  @ApiProperty({ type: () => PublicPhotoResponse, isArray: true })
  photos: PublicPhotoResponse[];

  @ApiProperty({ type: () => PublicServiceResponse, isArray: true })
  services: PublicServiceResponse[];

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 4.7,
    description:
      'Mean rating over visible reviews, or NULL when there are none.\n\n' +
      'Null rather than 0, and the distinction is load-bearing: a new provider ' +
      'with no reviews must not render as a zero-star business. A UI should ' +
      'show nothing at all when this is null, never a default.',
  })
  ratingAverage: number | null;

  @ApiProperty({
    example: 23,
    description:
      'Number of visible reviews. Zero is the honest value here — unlike the ' +
      'average, a count of none means none.',
  })
  ratingCount: number;

  /** photos must already be sorted (ProviderPhotoRepository.listByProvider) and services pre-filtered to active-only. */
  static build(
    provider: Provider,
    photos: ProviderPhoto[],
    services: Service[],
    rating: { average: number | null; count: number } = {
      average: null,
      count: 0,
    },
  ): PublicProviderResponse {
    return {
      username: provider.username,
      displayName: provider.displayName,
      category: provider.category,
      bio: provider.bio,
      address: provider.address,
      photos: photos.map((photo) => PublicPhotoResponse.fromEntity(photo)),
      services: services.map((service) =>
        PublicServiceResponse.fromEntity(service),
      ),
      // Rounded to one decimal: the extra precision is noise a reader cannot
      // act on, and «۴٫۶۶۶۷ ستاره» is not a thing anyone says.
      ratingAverage:
        rating.average === null ? null : Math.round(rating.average * 10) / 10,
      ratingCount: rating.count,
    };
  }
}
