import { ApiProperty } from '@nestjs/swagger';
import { ProviderPhoto } from '../entities/provider-photo.entity';

/** One portfolio photo — the gallery order (sortOrder) matters most for tattoo/makeup profiles. */
export class ProviderPhotoResponse {
  @ApiProperty() id: string;

  @ApiProperty({
    description:
      'The original upload. Always present — the fallback when `variants` is null.',
  })
  url: string;

  @ApiProperty() sortOrder: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    nullable: true,
    description:
      'WebP derivatives keyed by role (thumb 320w, card 800w, full 1600w), for `srcset`. ' +
      'Null for photos uploaded before derivatives existed; a narrow source may carry ' +
      'only `thumb`. Treat as an enhancement over `url`, never as a guaranteed set.',
    example: {
      thumb: '/uploads/p/abc-320.webp',
      card: '/uploads/p/abc-800.webp',
      full: '/uploads/p/abc-1600.webp',
    },
  })
  variants: Record<string, string> | null;

  static fromEntity(photo: ProviderPhoto): ProviderPhotoResponse {
    return {
      id: photo.id,
      url: photo.url,
      sortOrder: photo.sortOrder,
      variants: photo.variants ?? null,
    };
  }
}
