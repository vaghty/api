import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientCredibility } from './entities/client-credibility.entity';
import { ClientCredibilityRepository } from './repositories/client-credibility.repository';
import { CredibilityService } from './credibility.service';
import { ReservationsModule } from '../reservations/reservations.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';

/**
 * Behavioural credibility: the data asset the revenue document argues no
 * competitor can copy, because it can only be built from transaction history.
 *
 * Reads reservation history to recompute a client's standing, and is read
 * back by the booking path for their deposit floor — hence forwardRef.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ClientCredibility]),
    forwardRef(() => ReservationsModule),
    PlatformSettingsModule,
  ],
  providers: [ClientCredibilityRepository, CredibilityService],
  // ClientCredibilityRepository is exported alongside the service because the
  // provider CRM (B5) needs to READ a client's tier, not recalculate it — and
  // routing a pure lookup through CredibilityService would mean adding a
  // passthrough method whose only purpose is to satisfy the module boundary.
  exports: [CredibilityService, ClientCredibilityRepository],
})
export class CredibilityModule {}
