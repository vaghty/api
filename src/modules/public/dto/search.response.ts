import { ApiProperty } from '@nestjs/swagger';
import { Provider } from '../../providers/entities/provider.entity';
import { ProviderCategory } from '../../../common/enums';

/**
 * One provider in a discovery result.
 *
 * ── WHAT IS NOT HERE ──────────────────────────────────────────────────────
 *
 * No phone. No status, no subscription tier, no exact address. This is the
 * most-scrapeable surface the product has — unauthenticated, paginated,
 * filterable — so it carries the minimum needed to decide whether to open a
 * profile, and the profile itself (already public, already rate-limited) is
 * where anything further comes from. `city` appears but the street address
 * does not: "is this near me" is answerable without publishing a directory
 * of every small business's front door keyed by name.
 *
 * ── THE SPONSORED FLAG IS PART OF THE CONTRACT ────────────────────────────
 *
 * `sponsored` is returned for every result and it is not decoration. A paid
 * placement that the client cannot tell apart from an organic one is an
 * advertisement disguised as a recommendation, which is the thing that makes
 * people stop trusting a marketplace's ordering — and Vaghty's ordering is
 * the product. The density cap limits how many appear; this field is what
 * lets the UI say so.
 */
export class SearchResultResponse {
  @ApiProperty() id: string;

  @ApiProperty({ description: 'The public page: vaghty.com/:username.' })
  username: string;

  @ApiProperty() displayName: string;

  @ApiProperty({
    description:
      'Vertical slug. A string, not a fixed enum — the taxonomy is data ' +
      '(GET /public/verticals), so a client may see a slug it has no icon ' +
      'for and must fall back rather than break.',
  })
  category: string;

  @ApiProperty({ type: String, nullable: true })
  city: string | null;

  @ApiProperty({ type: String, nullable: true })
  bio: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Great-circle kilometres from the search origin. Null when no origin ' +
      'was given, or when this provider has no coordinates — the two are ' +
      'indistinguishable here on purpose, because neither is something the ' +
      'searcher can act on differently.',
  })
  distanceKm: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Mean rating over visible reviews. Null means unrated, not zero-rated.',
  })
  ratingAverage: number | null;

  @ApiProperty() ratingCount: number;

  @ApiProperty({
    description:
      'True when this result occupies a PAID placement. Must be shown as ' +
      'such — see the class comment.',
  })
  sponsored: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "The provider's cover photo — portfolio index 0, the image they chose " +
      'to represent themselves. Null when they have uploaded none, which a ' +
      'card must handle rather than assume away; a placeholder is correct ' +
      'and a broken image is not. Already public on the profile, so this ' +
      'discloses nothing new — it saves a request per card, not a permission.',
  })
  coverPhotoUrl: string | null;

  @ApiProperty({
    example: 4,
    description: 'How many bookable services this provider currently offers.',
  })
  serviceCount: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1_800_000,
    description:
      'The cheapest active service, in Rial — the "from X" on a card. Null ' +
      'when the provider has no active services, which is distinct from a ' +
      'price of zero and must not be rendered as «۰ تومان».',
  })
  startingPriceRial: number | null;

  static fromProvider(
    provider: Provider,
    extras: {
      distanceKm: number | null;
      ratingAverage: number | null;
      ratingCount: number;
      sponsored: boolean;
      coverPhotoUrl: string | null;
      serviceCount: number;
      startingPriceRial: number | null;
    },
  ): SearchResultResponse {
    return {
      id: provider.id,
      username: provider.username,
      displayName: provider.displayName,
      category: provider.category as ProviderCategory,
      city: provider.city,
      bio: provider.bio,
      ...extras,
    };
  }
}
