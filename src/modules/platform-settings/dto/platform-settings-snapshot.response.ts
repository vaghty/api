import { ApiProperty } from '@nestjs/swagger';
import { PlatformSettingKey } from '../../../common/enums';
import {
  PLATFORM_SETTING_DEFINITIONS,
  ALL_PLATFORM_SETTING_KEYS,
} from '../platform-setting-definitions';
import { PlatformSettingsSnapshot } from '../platform-settings.service';

/** One knob as the admin UI needs to render it: current value plus its bounds. */
export class PlatformSettingItemResponse {
  @ApiProperty({ enum: PlatformSettingKey }) key: PlatformSettingKey;

  @ApiProperty() value: number;

  @ApiProperty() defaultValue: number;

  @ApiProperty() min: number;

  @ApiProperty() max: number;

  @ApiProperty() unit: string;

  @ApiProperty() description: string;
}

/**
 * The whole settings surface in one call. Bounds travel with the values so
 * the admin UI can validate client-side against exactly the same registry the
 * server enforces, rather than duplicating the numbers.
 */
export class PlatformSettingsSnapshotResponse {
  @ApiProperty({ type: [PlatformSettingItemResponse] })
  settings: PlatformSettingItemResponse[];

  static fromSnapshot(
    snapshot: PlatformSettingsSnapshot,
  ): PlatformSettingsSnapshotResponse {
    return {
      settings: ALL_PLATFORM_SETTING_KEYS.map((key) => {
        const definition = PLATFORM_SETTING_DEFINITIONS[key];
        return {
          key,
          value: snapshot[key],
          defaultValue: definition.defaultValue,
          min: definition.min,
          max: definition.max,
          unit: definition.unit,
          description: definition.description,
        };
      }),
    };
  }
}
