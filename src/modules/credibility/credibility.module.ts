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
  exports: [CredibilityService],
})
export class CredibilityModule {}
