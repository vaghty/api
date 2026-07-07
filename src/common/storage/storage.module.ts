import { Module } from '@nestjs/common';
import { STORAGE_PORT } from '../interfaces/storage.port';
import { LocalDiskStorage } from './local-disk.storage';

/**
 * Binds the STORAGE_PORT token to its v1 local-disk implementation and exports
 * it. Consumers (Phase 7 ProvidersModule / photos.service) import this module
 * and inject STORAGE_PORT — swapping to S3 later means one new adapter class
 * and one useClass change here, with zero changes at any call site (OCP).
 */
@Module({
  providers: [{ provide: STORAGE_PORT, useClass: LocalDiskStorage }],
  exports: [STORAGE_PORT],
})
export class StorageModule {}
