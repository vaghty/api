import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicService } from './public.service';
import { GetAvailabilityQueryDto } from './dto/get-availability.query';
import { NextAvailableQueryDto } from './dto/next-available.query';
import { PublicProviderResponse } from './dto/public-provider.response';
import { DayAvailabilityResponse } from './dto/day-availability.response';
import { NextAvailableResponse } from './dto/next-available.response';
import { QuoteQueryDto } from './dto/quote.query';
import { QuoteResponse } from './dto/quote.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';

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
  constructor(private readonly publicService: PublicService) {}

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
  ): Promise<QuoteResponse> {
    return this.publicService.getQuote(username, query);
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
