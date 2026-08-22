import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Review } from './entities/review.entity';
import { ReviewRepository } from './repositories/review.repository';
import { ReviewsService } from './reviews.service';
import { ReviewsController } from './reviews.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { ProvidersModule } from '../providers/providers.module';
import { PublicModule } from '../public/public.module';

/**
 * `ReviewRepository` is exported because PublicModule needs the aggregate for
 * a provider's profile and the visible list for their page — both public
 * reads, both belonging next to the profile rather than behind auth here.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Review]),
    forwardRef(() => ReservationsModule),
    forwardRef(() => ProvidersModule),
    // For PublicCacheService: a new review changes the cached profile's
    // rating aggregate, so the cache has to be cleared when one lands.
    forwardRef(() => PublicModule),
  ],
  controllers: [ReviewsController],
  providers: [ReviewRepository, ReviewsService],
  exports: [ReviewRepository, ReviewsService],
})
export class ReviewsModule {}
