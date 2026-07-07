import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MultipartFile } from '@fastify/multipart';
import { ProviderPhotoRepository } from './repositories/provider-photo.repository';
import { ProviderPhotoResponse } from './dto/provider-photo.response';
import {
  STORAGE_PORT,
  StoragePort,
} from '../../common/interfaces/storage.port';
import { DomainException } from '../../common/exceptions/domain.exception';

type ImageExt = 'jpg' | 'png' | 'webp';

/**
 * Portfolio photo upload/removal. Extension and Content-Type are
 * attacker-controlled; the magic-byte sniff below is the actual gate on what
 * gets written to disk (docs/uranium.md §12, docs/roadmap.md Phase 7.2).
 */
@Injectable()
export class PhotosService {
  constructor(
    private readonly photoRepository: ProviderPhotoRepository,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService,
  ) {}

  async upload(
    providerId: string,
    file: MultipartFile,
  ): Promise<ProviderPhotoResponse> {
    const maxPhotos = this.config.getOrThrow<number>('uploads.maxPhotos');
    const count = await this.photoRepository.countByProvider(providerId);
    if (count >= maxPhotos) {
      throw new DomainException('PHOTO_LIMIT_REACHED');
    }

    const buffer = await file.toBuffer();
    // main.ts caps multipart at 5 MB; a truncated stream means the upload
    // hit that ceiling rather than actually being a valid, complete file.
    if (file.file.truncated) {
      throw new DomainException('FILE_TOO_LARGE');
    }

    const ext = this.detectImageExtension(buffer);
    if (!ext) {
      throw new DomainException('INVALID_FILE_TYPE');
    }

    const { url } = await this.storage.save({ buffer, providerId, ext });
    const sortOrder = await this.photoRepository.nextSortOrder(providerId);
    const photo = await this.photoRepository.insert({
      providerId,
      url,
      sortOrder,
    });
    return ProviderPhotoResponse.fromEntity(photo);
  }

  async remove(providerId: string, photoId: string): Promise<void> {
    const photo = await this.photoRepository.findOwned(photoId, providerId);
    if (!photo) {
      throw new DomainException('NOT_FOUND');
    }
    // Row first: a dangling file is harmless, a dangling DB URL pointing at
    // nothing renders as a broken image (docs/roadmap.md Phase 7.2).
    await this.photoRepository.remove(photoId);
    await this.storage.remove(photo.url);
  }

  /**
   * Sniffs the first bytes rather than trusting the client-supplied
   * extension/Content-Type: JPEG (FF D8 FF), PNG (89 50 4E 47), or WebP
   * (ASCII "RIFF" at 0, ASCII "WEBP" at 8).
   */
  private detectImageExtension(buffer: Buffer): ImageExt | null {
    if (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    ) {
      return 'jpg';
    }
    if (
      buffer.length >= 4 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return 'png';
    }
    if (
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return 'webp';
    }
    return null;
  }
}
