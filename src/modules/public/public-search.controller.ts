import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { SearchService } from './search.service';
import { SearchQueryDto } from './dto/search.query';
import { SearchResultResponse } from './dto/search.response';
import { VerticalResponse } from './dto/vertical.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The discovery surface: `/public/search` and `/public/verticals`.
 *
 * A separate controller from PublicController because that one is mounted at
 * `public/providers/:username` and every route on it is a lookup of one
 * known provider. These two are the opposite — they exist to find providers
 * nobody has named yet — and mounting them under a `:username` prefix would
 * have `search` shadowed by the username route.
 *
 * Unauthenticated, like its sibling: no guard is applied beyond the
 * throttler, and there is no global auth guard, so not applying one is what
 * keeps it public.
 */
@ApiTags('public')
@Controller('public')
@UseGuards(PublicThrottlerGuard)
@SkipThrottle({ default: true, paymentCallback: true, api: true })
export class PublicSearchController {
  constructor(private readonly search: SearchService) {}

  @Get('search')
  // Tighter than the controller's own `public` tier, in the same spirit as
  // B10's username check. Every other public route answers about ONE provider
  // the caller already named; this one enumerates the directory by filter,
  // which makes it the cheapest way to walk the whole marketplace. 30/min is
  // far above a person typing in a search box with a debounce and far below
  // anything that scrapes usefully.
  @Throttle({ public: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Find providers by text, city, vertical, or distance.',
    description:
      'Ranked results with paid placements interleaved at no more than one ' +
      'in five, each flagged `sponsored: true`. Only approved providers with ' +
      'a claimed username can appear. `lat` and `lng` must be given ' +
      'together; a point without `radiusKm` defaults to 10 km.',
  })
  @ApiPaginatedResponse(SearchResultResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'TOO_MANY_REQUESTS')
  find(
    @Query() query: SearchQueryDto,
  ): Promise<Paginated<SearchResultResponse>> {
    return this.search.search(query);
  }

  @Get('verticals')
  @ApiOperation({
    summary: 'The service taxonomy — the values `?vertical=` accepts.',
    description:
      'Data, not code: a new market is a row, not a release. Clients must ' +
      'render an unknown slug with a fallback icon rather than treating it ' +
      'as an error.',
  })
  @ApiOkResponse({ type: VerticalResponse, isArray: true })
  @ApiErrorResponses('TOO_MANY_REQUESTS')
  verticals(): Promise<VerticalResponse[]> {
    return this.search.listVerticals();
  }
}
