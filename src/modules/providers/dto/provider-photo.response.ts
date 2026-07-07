import { ApiProperty } from '@nestjs/swagger';
import { ProviderPhoto } from '../entities/provider-photo.entity';

/** One portfolio photo — the gallery order (sortOrder) matters most for tattoo/makeup profiles. */
export class ProviderPhotoResponse {
  @ApiProperty() id: string;

  @ApiProperty() url: string;

  @ApiProperty() sortOrder: number;

  static fromEntity(photo: ProviderPhoto): ProviderPhotoResponse {
    return { id: photo.id, url: photo.url, sortOrder: photo.sortOrder };
  }
}
