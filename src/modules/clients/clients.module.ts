import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Client } from './entities/client.entity';
import { ClientRepository } from './repositories/client.repository';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';
import { ReservationsModule } from '../reservations/reservations.module';
import { CredibilityModule } from '../credibility/credibility.module';

/**
 * Owns the clients table. Exports ClientRepository so other modules (e.g.
 * auth, reservations) can depend on it without ever re-registering the
 * Client entity in their own forFeature — that would split ownership of one
 * table across two modules.
 *
 * Imports ReservationsModule to read reservation history via its exported
 * ReservationRepository. Safe today: ReservationsModule has zero cross-module
 * imports of its own, so this is a one-directional edge, not a cycle. If a
 * later phase's ReservationsService needs Client/Provider data, it should
 * read it off already-loaded relations rather than importing ClientsModule
 * back — that would turn this into a real circular dependency.
 */
@Module({
  // forwardRef: ReservationsModule now reaches back here through
  // AttributionModule, which resolves a client's phone to match the
  // provider's known-client roster. A real cycle in the module graph.
  imports: [
    TypeOrmModule.forFeature([Client]),
    forwardRef(() => ReservationsModule),
    // D6-T00b: a client reading their own credibility record. The module is
    // already in a cycle with ReservationsModule (it reads history), so this
    // edge is forwardRef'd like the one above.
    forwardRef(() => CredibilityModule),
  ],
  controllers: [ClientsController],
  providers: [ClientRepository, ClientsService],
  exports: [ClientRepository],
})
export class ClientsModule {}
