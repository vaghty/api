import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Client } from './entities/client.entity';
import { ClientRepository } from './repositories/client.repository';

/**
 * Owns the clients table. Exports ClientRepository so other modules (e.g.
 * auth, reservations) can depend on it without ever re-registering the
 * Client entity in their own forFeature — that would split ownership of one
 * table across two modules.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Client])],
  providers: [ClientRepository],
  exports: [ClientRepository],
})
export class ClientsModule {}
