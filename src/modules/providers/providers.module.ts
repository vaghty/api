import { Module, forwardRef } from '@nestjs/common';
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
import { ProvidersController } from './providers.controller';
import { ProvidersService } from './providers.service';
import { ServicesService } from './services.service';
import { WorkingHoursService } from './working-hours.service';
import { ExceptionsService } from './exceptions.service';
import { PhotosService } from './photos.service';
import { StorageModule } from '../../common/storage/storage.module';
import { ReservationsModule } from '../reservations/reservations.module';

/**
 * Owns every table under a provider's own management: profile, photos,
 * services, working hours, and one-off exceptions. All five repositories are
 * exported so later modules (reservations, availability, public, admin) can
 * depend on them without ever re-registering these entities themselves.
 * ProvidersService is also exported: AuthService depends on it (via this
 * module, which it already imports for the repositories) to compute
 * profileComplete from the single shared implementation rather than a second
 * copy — see ProvidersService.computeProfileComplete.
 *
 * Imports StorageModule (photos.service needs STORAGE_PORT) and
 * ReservationsModule (the reservation-calendar endpoint and the
 * working-hours/exception "warnings" checks read ReservationRepository).
 * Wrapped in forwardRef() because Phase 11 made this a genuine two-way
 * dependency: ReservationsService needs ProviderRepository/ServiceRepository
 * at hold-creation time, so ReservationsModule now imports this module back.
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
    StorageModule,
    forwardRef(() => ReservationsModule),
  ],
  controllers: [ProvidersController],
  providers: [
    ProviderRepository,
    ProviderPhotoRepository,
    ServiceRepository,
    WorkingHoursRepository,
    ExceptionRepository,
    ProvidersService,
    ServicesService,
    WorkingHoursService,
    ExceptionsService,
    PhotosService,
  ],
  exports: [
    ProviderRepository,
    ProviderPhotoRepository,
    ServiceRepository,
    WorkingHoursRepository,
    ExceptionRepository,
    ProvidersService,
  ],
})
export class ProvidersModule {}
