import { Module, Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { STORAGE_PORT, StoragePort } from '../interfaces/storage.port';
import { LocalDiskStorage } from './local-disk.storage';
import { MinioStorage } from './minio.storage';
import { StorageHealthService } from './storage-health.service';

/**
 * Every storage driver this application knows how to build.
 *
 * An explicit map, and a `throw` on anything not in it.
 *
 * This shape is deliberate and the reason is worth stating, because the
 * codebase has already been burned by the alternative once. `PaymentsModule`
 * bound its gateway with a ternary:
 *
 *     config.get('payment.provider') === 'zarinpal' ? zarinpal : mock
 *
 * so `PAYMENT_PROVIDER=vandar` — and every typo, and an unset variable —
 * silently resolved to the MOCK gateway. In production that means accepting
 * bookings while collecting no money, with no startup warning and nothing in
 * the logs to notice (docs/api-gap.md §2.1 B).
 *
 * A storage driver failing the same way is quieter and nearly as bad: uploads
 * would keep succeeding against local disk on a host whose filesystem is
 * ephemeral, and the photos would vanish on the next deploy. So an unknown
 * driver stops the process at boot, where it is loud and cheap to fix.
 */
const DRIVERS: Record<string, new (config: ConfigService) => StoragePort> = {
  local: LocalDiskStorage,
  minio: MinioStorage,
};

const storageProvider: Provider = {
  provide: STORAGE_PORT,
  inject: [ConfigService],
  useFactory: (config: ConfigService): StoragePort => {
    const driver = config.getOrThrow<string>('storage.driver');
    const Driver = DRIVERS[driver];
    if (!Driver) {
      throw new Error(
        `Unknown STORAGE_DRIVER "${driver}". Known drivers: ${Object.keys(DRIVERS).join(', ')}. ` +
          'Refusing to start rather than silently falling back — a wrong driver ' +
          'means uploads succeed and the files are not where anything expects them.',
      );
    }
    return new Driver(config);
  },
};

/**
 * Binds STORAGE_PORT to the configured driver and exports it. Consumers
 * (ProvidersModule / photos.service) inject STORAGE_PORT and never a concrete
 * class, so switching backends is an environment change with zero call-site
 * edits.
 */
@Module({
  providers: [storageProvider, StorageHealthService],
  exports: [STORAGE_PORT, StorageHealthService],
})
export class StorageModule {}
