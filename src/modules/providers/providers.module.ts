import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Provider } from './entities/provider.entity';
import { ProviderPhoto } from './entities/provider-photo.entity';
import { Service } from './entities/service.entity';
import { WorkingHours } from './entities/working-hours.entity';
import { Exception } from './entities/exception.entity';
import { ProviderRepository } from './repositories/provider.repository';
import { ProviderPhotoRepository } from './repositories/provider-photo.repository';
import { ServiceRepository } from './repositories/service.repository';
import { WorkingHoursRepository } from './repositories/working-hours.repository';
import { ExceptionRepository } from './repositories/exception.repository';

/**
 * Owns every table under a provider's own management: profile, photos,
 * services, working hours, and one-off exceptions. All five repositories are
 * exported so later modules (reservations, availability, public, admin) can
 * depend on them without ever re-registering these entities themselves.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Provider,
      ProviderPhoto,
      Service,
      WorkingHours,
      Exception,
    ]),
  ],
  providers: [
    ProviderRepository,
    ProviderPhotoRepository,
    ServiceRepository,
    WorkingHoursRepository,
    ExceptionRepository,
  ],
  exports: [
    ProviderRepository,
    ProviderPhotoRepository,
    ServiceRepository,
    WorkingHoursRepository,
    ExceptionRepository,
  ],
})
export class ProvidersModule {}
