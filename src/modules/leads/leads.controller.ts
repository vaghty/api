import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { FastifyRequest } from 'fastify';
import { LeadsService } from './leads.service';
import { CreateLeadDto } from './dto/create-lead.dto';
import { LeadAcceptedResponse } from './dto/lead-accepted.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';

/**
 * The one write endpoint on the unauthenticated surface.
 *
 * Everything else under /public/* is a GET that reads already-public data.
 * This one accepts a stranger's input and spends money on it (an SMS to the
 * operator), which is why it carries a honeypot in the DTO and per-phone caps
 * in the service on top of the ordinary throttler floor.
 *
 * @SkipThrottle names the three tiers this route is NOT on — see app.module.ts
 * on why every tier must be skipped explicitly rather than only the ones a
 * route happens to care about. Bound to 'public' via PublicThrottlerGuard, the
 * same per-minute flood floor the rest of /public/* uses; the limit that
 * actually matters for this route is the daily per-phone cap in LeadsService,
 * which no transport-level throttler can express.
 */
@ApiTags('public')
@Controller('public/leads')
@UseGuards(PublicThrottlerGuard)
@SkipThrottle({ default: true, paymentCallback: true, api: true })
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Post()
  // 202, not 201. The SMS is queued, so the truthful claim at this point is
  // "we have it", not "it was delivered" — and there is no resource at a URL
  // for a 201 to point at.
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Record an inbound lead from the marketing site and notify the platform operator by SMS. ' +
      'Returns 404 while LEADS_ENABLED is false.',
  })
  @ApiErrorResponses('VALIDATION_ERROR', 'NOT_FOUND', 'TOO_MANY_REQUESTS')
  async create(
    @Body() dto: CreateLeadDto,
    @Req() req: FastifyRequest,
  ): Promise<LeadAcceptedResponse> {
    // req.ip is only trustworthy because main.ts restricts which proxies may
    // set X-Forwarded-For (TRUSTED_PROXY_CIDRS). With trustProxy:true it would
    // be caller-controlled and this cap would be one header away from useless.
    await this.leads.create(dto, req.ip);
    return { accepted: true };
  }
}
