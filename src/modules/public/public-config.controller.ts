import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicConfigResponse } from './dto/public-config.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';

/**
 * Unauthenticated platform capabilities, read by both frontends at boot.
 *
 * Separate from PublicController only because that class is mounted at
 * `public/providers` and this is not provider-scoped. Deliberately exposes
 * nothing but the two facts a booking UI needs to decide what it may offer —
 * no gateway names, no credentials, no internal flags.
 */
@ApiTags('public')
@Controller('public/config')
@UseGuards(PublicThrottlerGuard)
@SkipThrottle({ default: true, paymentCallback: true, api: true })
export class PublicConfigController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  @ApiOperation({
    summary:
      'Whether online payment is currently available, and the platform fee ' +
      'per paid reservation.',
  })
  get(): PublicConfigResponse {
    return {
      paymentsEnabled: this.config.getOrThrow<boolean>('payments.enabled'),
      bookingFeeRial: this.config.getOrThrow<number>(
        'fee.defaultBookingFeeRial',
      ),
    };
  }
}
