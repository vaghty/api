import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlatformSetting } from './entities/platform-setting.entity';
import { PlatformSettingRepository } from './repositories/platform-setting.repository';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformSettingsController } from './platform-settings.controller';

/**
 * Owns the money-knob registry. Exports the service (not the repository) so
 * consumers get range-checked, default-filled reads and cannot bypass the
 * coherence rules — ReservationsService in particular depends on
 * `getSnapshot()` returning a complete, valid set on every hold.
 */
@Module({
  imports: [TypeOrmModule.forFeature([PlatformSetting])],
  controllers: [PlatformSettingsController],
  providers: [PlatformSettingRepository, PlatformSettingsService],
  exports: [PlatformSettingsService],
})
export class PlatformSettingsModule {}
