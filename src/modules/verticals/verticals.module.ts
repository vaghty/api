import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Vertical } from './entities/vertical.entity';
import { VerticalRepository } from './repositories/vertical.repository';

/**
 * Owns the `verticals` table — the service taxonomy, as data.
 *
 * Deliberately has no controller and no service of its own. The one public
 * read (`GET /public/verticals`) belongs to the public module, which owns the
 * unauthenticated URL family and its throttler tier; a second controller
 * serving one route under `/public` would split that ownership for nothing.
 * This module exists to register the entity and export its repository, so
 * that no other module ever puts `Vertical` in its own `forFeature`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Vertical])],
  providers: [VerticalRepository],
  exports: [VerticalRepository],
})
export class VerticalsModule {}
