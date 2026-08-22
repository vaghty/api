import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProviderKnownClient } from './entities/provider-known-client.entity';
import { ProviderDeeplink } from './entities/provider-deeplink.entity';
import { BookingAttribution } from './entities/booking-attribution.entity';
import { ProviderKnownClientRepository } from './repositories/provider-known-client.repository';
import { ProviderDeeplinkRepository } from './repositories/provider-deeplink.repository';
import { BookingAttributionRepository } from './repositories/booking-attribution.repository';
import { AttributionService } from './attribution.service';
import { AttributionController } from './attribution.controller';
import { ProvidersModule } from '../providers/providers.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { ClientsModule } from '../clients/clients.module';

/**
 * Owns "who brought this client", which is a money question: it decides
 * whether a booking carries the first-booking commission.
 *
 * Imports ReservationsModule for its repository — the commission rule needs
 * to know whether this client has completed a booking with this provider
 * before. That is a two-way edge (ReservationsService needs this module to
 * decide commission at hold time), hence forwardRef on both sides.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProviderKnownClient,
      ProviderDeeplink,
      BookingAttribution,
    ]),
    forwardRef(() => ReservationsModule),
    // The roster is matched by phone, so resolving a client's number is
    // this module's own concern rather than the caller's. forwardRef because
    // ClientsModule already reaches back to ReservationsModule, which reaches
    // here — a genuine cycle in the module graph, not an accident.
    forwardRef(() => ClientsModule),
    // For the provider's own username, used to build shareable link URLs.
    forwardRef(() => ProvidersModule),
  ],
  controllers: [AttributionController],
  providers: [
    ProviderKnownClientRepository,
    ProviderDeeplinkRepository,
    BookingAttributionRepository,
    AttributionService,
  ],
  // ProviderKnownClientRepository is exported for the same reason the
  // credibility repository is: B5 asks one read-only question of the roster
  // ("is this client on it?") and does not participate in attribution.
  exports: [AttributionService, ProviderKnownClientRepository],
})
export class AttributionModule {}
