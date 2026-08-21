import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicConfigResponse } from './dto/public-config.response';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';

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
  constructor(
    private readonly config: ConfigService,
    private readonly platformSettings: PlatformSettingsService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Whether online payment is available, and the deposit / guarantee-fee / ' +
      'cancellation policy every booking UI needs to render a price.',
  })
  async get(): Promise<PublicConfigResponse> {
    // Straight from platform_settings — the same snapshot the pricing
    // calculators read, so a client can never be quoted a rate the server
    // would not honour. The previous implementation read a ConfigService
    // constant from the retired Generation-2 flat-fee model.
    const snapshot = await this.platformSettings.getSnapshot();
    return PublicConfigResponse.build(
      this.config.getOrThrow<boolean>('payments.enabled'),
      snapshot,
    );
  }
}
