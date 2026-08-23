import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicService } from './public.service';
import { ProviderPreviewService } from './provider-preview.service';
import { GetAvailabilityQueryDto } from './dto/get-availability.query';
import { NextAvailableQueryDto } from './dto/next-available.query';
import { PublicProviderResponse } from './dto/public-provider.response';
import { DayAvailabilityResponse } from './dto/day-availability.response';
import { NextAvailableResponse } from './dto/next-available.response';
import { QuoteQueryDto } from './dto/quote.query';
import { QuoteResponse } from './dto/quote.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../../common/dto/paginated.response';
import { PaginationQueryDto } from '../../common/dto/pagination.query';
import { ReviewResponse } from '../reviews/dto/review.response';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * The unauthenticated surface that powers vaghty.com/:username — the page a
 * provider shares on Instagram/WhatsApp. No JwtAuthGuard/RolesGuard anywhere
 * here on purpose: there is no global auth guard registered in app.module,
 * so simply not applying one is what keeps this public. Zero business logic
 * in this class, per §C.1 — every handler validates via a DTO and delegates
 * to PublicService. @SkipThrottle keeps this controller bound only to the
 * 'public' (looser, per-minute) named throttler tier, skipping the other
 * three ('default' OTP-sized, 'paymentCallback', 'api') — see
 * app.module.ts's ThrottlerModule config for why every tier must be
 * explicitly skipped rather than just the ones a route happens to care about.
 */
@ApiTags('public')
@Controller('public/providers')
@UseGuards(PublicThrottlerGuard)
@SkipThrottle({ default: true, paymentCallback: true, api: true })
export class PublicController {
  constructor(
    private readonly publicService: PublicService,
    private readonly previewService: ProviderPreviewService,
  ) {}

  @Get(':username')
  @ApiOperation({
    summary:
      "A provider's public booking-page profile (bio, category, photos, active services). No phone, status, or subscription fields ever appear here.",
  })
  @ApiErrorResponses('PROVIDER_NOT_FOUND', 'TOO_MANY_REQUESTS')
  getProfile(
    @Param('username') username: string,
  ): Promise<PublicProviderResponse> {
    return this.publicService.getProfile(username);
  }

  /**
   * Server-rendered Open Graph head for a provider's page.
   *
   * nginx routes link-preview crawlers here; humans keep getting the SPA. See
   * ProviderPreviewService for why a client-rendered app cannot solve this on
   * its own.
   *
   * Returns text/html rather than JSON, which is the one handler in this
   * controller that does — it exists to be read by a scraper, not by the app.
   */
  @Get(':username/preview')
  @Header('content-type', 'text/html; charset=utf-8')
  // Crawlers re-fetch a link every time it is shared. Five minutes keeps a
  // freshly-changed cover photo from being stale for long while absorbing the
  // burst when a provider posts their link to a channel.
  @Header('cache-control', 'public, max-age=300')
  @ApiOperation({
    summary:
      'Pre-rendered HTML head for link-preview crawlers (Telegram, WhatsApp, ' +
      'Instagram). Not for browsers — nginx routes only crawler user-agents here.',
  })
  @ApiErrorResponses('PROVIDER_NOT_FOUND', 'TOO_MANY_REQUESTS')
  getPreview(@Param('username') username: string): Promise<string> {
    return this.previewService.renderProfile(username);
  }

  /**
   * A provider's visible reviews, newest first.
   *
   * Public and paginated. Deliberately separate from the profile: the profile
   * carries the AGGREGATE (`ratingAverage`, `ratingCount`), which is what a
   * booking page needs to render a header, and a client who wants to read the
   * actual reviews asks for them. Bundling a page of reviews into every
   * profile fetch would put text nobody scrolled to on the critical path of
   * the app's most-hit endpoint.
   */
  @Get(':username/reviews')
  @ApiOperation({
    summary:
      "A provider's reviews from completed visits, newest first. Hidden " +
      'reviews never appear.',
  })
  @ApiPaginatedResponse(ReviewResponse)
  @ApiErrorResponses('PROVIDER_NOT_FOUND', 'VALIDATION_ERROR', 'TOO_MANY_REQUESTS')
  listReviews(
    @Param('username') username: string,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<ReviewResponse>> {
    return this.publicService.listReviews(username, query);
  }

  @Get(':username/availability')
  @ApiOperation({
    summary:
      'Hour-by-hour open/busy/free breakdown for one calendar date. Never cached — a stale read here means a real booking collision.',
  })
  @ApiErrorResponses(
    'PROVIDER_NOT_FOUND',
    'VALIDATION_ERROR',
    'DATE_OUT_OF_RANGE',
    'TOO_MANY_REQUESTS',
  )
  getAvailability(
    @Param('username') username: string,
    @Query() query: GetAvailabilityQueryDto,
  ): Promise<DayAvailabilityResponse> {
    return this.publicService.getAvailability(username, query.date);
  }

  @Get(':username/quote')
  // The one route in this controller that authenticates — optionally. See
  // OptionalJwtAuthGuard: it never gates access, it only lets a signed-in
  // client be quoted against their OWN credibility floor, which is the
  // difference between a personalised answer and an oracle. An anonymous
  // request, an expired token and a malformed one all get the same public
  // quote this route has always returned.
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Server-computed price breakdown for a basket: deposit band, ضمانت نوبت, ' +
      'payable-now and remainder. The single implementation of the money maths ' +
      '— a booking UI must never compute these itself.',
  })
  @ApiErrorResponses(
    'PROVIDER_NOT_FOUND',
    'SERVICE_NOT_AVAILABLE',
    'VALIDATION_ERROR',
    'TOO_MANY_REQUESTS',
  )
  getQuote(
    @Param('username') username: string,
    @Query() query: QuoteQueryDto,
    @CurrentUser() user: JwtPayload | undefined,
  ): Promise<QuoteResponse> {
    // Only a client's own token personalises the quote. A provider or admin
    // token is a valid session that has no credibility record of its own, and
    // treating `sub` as a client id regardless would look one up for an id
    // that belongs to a different table.
    const clientId = user?.role === 'client' ? user.sub : undefined;
    return this.publicService.getQuote(username, query, clientId);
  }

  @Get(':username/next-available')
  @ApiOperation({
    summary:
      'First slot with at least durationMin minutes free — the "jump to next free slot" button.',
  })
  @ApiErrorResponses(
    'PROVIDER_NOT_FOUND',
    'VALIDATION_ERROR',
    'TOO_MANY_REQUESTS',
  )
  getNextAvailable(
    @Param('username') username: string,
    @Query() query: NextAvailableQueryDto,
  ): Promise<NextAvailableResponse> {
    return this.publicService.getNextAvailable(username, query.durationMin);
  }
}
