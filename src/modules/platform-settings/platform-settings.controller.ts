import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PlatformSettingsService } from './platform-settings.service';
import { SetPlatformSettingDto } from './dto/set-platform-setting.dto';
import { ListSettingHistoryQueryDto } from './dto/list-setting-history.query';
import { PlatformSettingResponse } from './dto/platform-setting.response';
import { PlatformSettingsSnapshotResponse } from './dto/platform-settings-snapshot.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The admin's control surface for every money rule — "control from the admin
 * dashboard how much I take as profit", plus the cancellation windows, the
 * deposit floor, and the inflation-sensitive fee cap.
 *
 * Read routes are admin-only too: knowing the platform's exact take and
 * penalty schedule is commercially sensitive, and clients receive the numbers
 * that actually apply to them on the reservation itself, already snapshotted.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/settings')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class PlatformSettingsController {
  constructor(private readonly settingsService: PlatformSettingsService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({
    summary:
      'Every money knob: current value plus the bounds the server enforces.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async getAll(): Promise<PlatformSettingsSnapshotResponse> {
    const snapshot = await this.settingsService.getSnapshot();
    return PlatformSettingsSnapshotResponse.fromSnapshot(snapshot);
  }

  @Post()
  @Roles('admin')
  @ApiOperation({
    summary:
      'Set one money knob. Appends to the audit trail; never edits in place.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'INVALID_FEE_CONFIG',
    'VALIDATION_ERROR',
  )
  set(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SetPlatformSettingDto,
  ): Promise<PlatformSettingResponse> {
    return this.settingsService.setValue({
      key: dto.key,
      value: dto.value,
      adminId: user.sub,
      note: dto.note,
    });
  }

  @Get('history')
  @Roles('admin')
  @ApiOperation({ summary: 'Who changed which knob, when, and to what.' })
  @ApiPaginatedResponse(PlatformSettingResponse)
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  listHistory(
    @Query() query: ListSettingHistoryQueryDto,
  ): Promise<Paginated<PlatformSettingResponse>> {
    return this.settingsService.listHistory(query.key, query.page, query.limit);
  }
}
