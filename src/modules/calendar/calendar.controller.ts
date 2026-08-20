import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { CalendarService } from './calendar.service';
import { CalendarFeedResponse } from './dto/calendar-feed.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import type { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * The unauthenticated feed itself. The secret path segment IS the credential,
 * so there is no guard here beyond throttling — exactly how every calendar
 * subscription URL works, because a phone's calendar client cannot present a
 * bearer token.
 */
@ApiTags('calendar')
@Controller('calendar')
@UseGuards(PublicThrottlerGuard)
@SkipThrottle({ default: true, paymentCallback: true, api: true })
export class CalendarFeedController {
  constructor(private readonly calendarService: CalendarService) {}

  @Get(':token')
  @ApiOperation({
    summary:
      "A provider's bookings as an iCalendar feed. Subscribe, do not download.",
  })
  async getFeed(
    @Param('token') token: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    // Calendar clients append `.ics` habitually and some append nothing;
    // accept either rather than making the provider's URL fragile.
    const ics = await this.calendarService.renderByToken(
      token.replace(/\.ics$/i, ''),
    );
    if (ics === null) {
      // Deliberately indistinguishable from "revoked" — an unauthenticated
      // caller learns nothing about which tokens ever existed.
      throw new NotFoundException();
    }

    await reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('cache-control', 'no-cache, must-revalidate')
      // Subscribing clients follow the URL; a browser hitting it directly
      // gets a sensibly-named file rather than the raw token as a filename.
      .header('content-disposition', 'inline; filename="vaghty.ics"')
      .send(ics);
  }
}

/** Provider-facing management of that feed. */
@ApiTags('providers')
@Controller('providers/me/calendar-feed')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@Roles('provider')
export class CalendarFeedAdminController {
  constructor(private readonly calendarService: CalendarService) {}

  @Get()
  @ApiOperation({ summary: 'Current calendar-subscription URL, if enabled.' })
  @ApiErrorResponses('UNAUTHORIZED', 'PROVIDER_NOT_FOUND')
  get(@CurrentUser() user: JwtPayload): Promise<CalendarFeedResponse> {
    return this.calendarService.getFeed(user.sub);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Create the feed, or rotate it. Rotating invalidates every device ' +
      'already subscribed to the previous URL.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'PROVIDER_NOT_FOUND')
  regenerate(@CurrentUser() user: JwtPayload): Promise<CalendarFeedResponse> {
    return this.calendarService.regenerate(user.sub);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Disable the feed. Subscribed devices stop updating.',
  })
  @ApiErrorResponses('UNAUTHORIZED')
  revoke(@CurrentUser() user: JwtPayload): Promise<void> {
    return this.calendarService.revoke(user.sub);
  }
}
