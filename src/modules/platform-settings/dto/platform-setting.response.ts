import { ApiProperty } from '@nestjs/swagger';
import { PlatformSetting } from '../entities/platform-setting.entity';
import { PlatformSettingKey } from '../../../common/enums';
import { PLATFORM_SETTING_DEFINITIONS } from '../platform-setting-definitions';

/** One row of the money-knob audit trail. */
export class PlatformSettingResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: PlatformSettingKey }) key: PlatformSettingKey;

  @ApiProperty() value: number;

  @ApiProperty({
    description:
      'How to read `value`: basis points, Rial, hours, days, or a count.',
  })
  unit: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for seeded defaults.',
  })
  createdByAdminId: string | null;

  @ApiProperty({ type: String, nullable: true }) note: string | null;

  @ApiProperty() createdAt: Date;

  static fromEntity(setting: PlatformSetting): PlatformSettingResponse {
    return {
      id: setting.id,
      key: setting.key,
      value: setting.value,
      unit: PLATFORM_SETTING_DEFINITIONS[setting.key].unit,
      createdByAdminId: setting.createdByAdminId,
      note: setting.note,
      createdAt: setting.createdAt,
    };
  }
}
