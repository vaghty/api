import { ApiProperty } from '@nestjs/swagger';
import { Provider } from '../../providers/entities/provider.entity';
import {
  Language,
  ProviderCategory,
  ProviderStatus,
  SubscriptionStatus,
} from '../../../common/enums';
import { ProviderPhotoResponse } from '../../providers/dto/provider-photo.response';

/**
 * The admin's view of a provider (GET /admin/providers, and the
 * approve/suspend responses). Deliberately NOT a reuse of ProvidersModule's
 * own ProviderResponse: that DTO requires a `profileComplete` boolean
 * computed via two extra queries per row (services + working hours), which
 * would turn a paged review-queue list into an avoidable N+1. Admin doesn't
 * need that flag — it needs the same full-visibility fields ProviderResponse
 * exposes to the provider themselves (phone/status/subscriptionStatus are
 * all correct to show here too, since this is an operator, not a stranger).
 */
export class AdminProviderResponse {
  @ApiProperty() id: string;

  @ApiProperty() username: string;

  @ApiProperty() phone: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  phoneVerifiedAt: Date | null;

  @ApiProperty() displayName: string;

  @ApiProperty({ enum: ProviderCategory }) category: ProviderCategory;

  @ApiProperty({ type: String, nullable: true }) bio: string | null;

  @ApiProperty({ type: String, nullable: true }) address: string | null;

  @ApiProperty({ enum: ProviderStatus }) status: ProviderStatus;

  @ApiProperty({ enum: SubscriptionStatus })
  subscriptionStatus: SubscriptionStatus;

  @ApiProperty({ enum: Language }) preferredLang: Language;

  @ApiProperty({ type: () => ProviderPhotoResponse, isArray: true })
  photos: ProviderPhotoResponse[];

  @ApiProperty() createdAt: Date;

  /** Requires the `photos` relation to already be loaded (findByIdWithProfile/findPagedByStatus both load it). */
  static fromEntity(provider: Provider): AdminProviderResponse {
    return {
      id: provider.id,
      username: provider.username,
      phone: provider.phone,
      phoneVerifiedAt: provider.phoneVerifiedAt,
      displayName: provider.displayName,
      category: provider.category,
      bio: provider.bio,
      address: provider.address,
      status: provider.status,
      subscriptionStatus: provider.subscriptionStatus,
      preferredLang: provider.preferredLang,
      photos: (provider.photos ?? []).map((photo) =>
        ProviderPhotoResponse.fromEntity(photo),
      ),
      createdAt: provider.createdAt,
    };
  }
}
