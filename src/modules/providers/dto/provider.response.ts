import { ApiProperty } from '@nestjs/swagger';
import { Provider } from '../entities/provider.entity';
import {
  Language,
  ProviderCategory,
  ProviderStatus,
  SubscriptionStatus,
} from '../../../common/enums';
import { ProviderPhotoResponse } from './provider-photo.response';

/**
 * Response for GET/PATCH /providers/me and POST /providers/me/username — the
 * provider's own full view of their profile. Unlike the /public/* module,
 * exposing `phone`/`status`/`subscriptionStatus` here is correct: this is the
 * owner looking at their own record, not a stranger.
 */
export class ProviderResponse {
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

  @ApiProperty({
    description:
      'True once the provider has at least one active service AND at least one working-hours row — the two things that make a profile actually bookable.',
  })
  profileComplete: boolean;

  @ApiProperty({ type: () => ProviderPhotoResponse, isArray: true })
  photos: ProviderPhotoResponse[];

  @ApiProperty() createdAt: Date;

  /** Requires the `photos` relation to already be loaded (ProviderRepository.findByIdWithProfile). */
  static fromEntity(
    provider: Provider,
    profileComplete: boolean,
  ): ProviderResponse {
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
      profileComplete,
      photos: (provider.photos ?? []).map((photo) =>
        ProviderPhotoResponse.fromEntity(photo),
      ),
      createdAt: provider.createdAt,
    };
  }
}
