import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { MultipartFile } from '@fastify/multipart';
import { ProviderPhotoRepository } from './repositories/provider-photo.repository';
import { PhotoDerivativesService } from './photo-derivatives.service';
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
 * gets written to disk (docs/vaghty.md §12, docs/roadmap.md Phase 7.2).
 */
@Injectable()
export class PhotosService {
  constructor(
    private readonly photoRepository: ProviderPhotoRepository,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly derivatives: PhotoDerivativesService,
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

    // ── everything above this line is the security boundary; it is unchanged ──

    const { url } = await this.storage.save({ buffer, providerId, ext });

    // Derivatives are generated AFTER the magic-byte check, never before:
    // sharp is a large native surface and must not be the first thing to
    // parse an attacker-controlled buffer (see PhotoDerivativesService).
    const generated = await this.derivatives.generate(buffer);
    const variants: Record<string, string> = {};
    for (const variant of generated) {
      const saved = await this.storage.saveVariant({
        originalUrl: url,
        buffer: variant.buffer,
        width: variant.width,
      });
      variants[variant.name] = saved.url;
    }

    const sortOrder = await this.photoRepository.nextSortOrder(providerId);
    const photo = await this.photoRepository.insert({
      providerId,
      url,
      sortOrder,
      // Never an empty object: `null` is the documented "no derivatives" value
      // and `{}` would be a second one meaning the same thing.
      variants: Object.keys(variants).length > 0 ? variants : null,
    });
    return ProviderPhotoResponse.fromEntity(photo);
  }

  /**
   * B11 — full gallery reorder. Index 0 becomes the cover photo.
   *
   * Validates SET EQUALITY against what the provider actually owns before
   * writing anything: same size, same members, no strangers. Duplicates are
   * already rejected by ReorderPhotosDto's @ArrayUnique, so a matching size
   * plus every id being owned is sufficient — with uniqueness guaranteed,
   * `n` distinct owned ids out of `n` owned photos is exactly the full set.
   *
   * Why reject rather than apply what makes sense: a partially-applied
   * reorder leaves a gallery in a state nobody can describe, and it fails
   * silently — the provider sees a scrambled portfolio and has no idea why.
   * The whole check costs one already-needed query over at most 12 rows.
   *
   * The renumbering runs in one transaction, so a concurrent reorder from a
   * second device either happens before or after this one, never interleaved
   * into a gallery with two photos claiming index 0.
   */
  async reorder(providerId: string, photoIds: string[]): Promise<ProviderPhotoResponse[]> {
    const owned = await this.photoRepository.listByProvider(providerId);
    const ownedIds = new Set(owned.map((photo) => photo.id));

    if (
      photoIds.length !== ownedIds.size ||
      photoIds.some((id) => !ownedIds.has(id))
    ) {
      throw new DomainException('PHOTO_ORDER_MISMATCH');
    }

    await this.dataSource.transaction((em) =>
      this.photoRepository.applyOrder(providerId, photoIds, em),
    );

    return this.list(providerId);
  }

  /** The gallery in display order — sortOrder ASC, index 0 being the cover. */
  async list(providerId: string): Promise<ProviderPhotoResponse[]> {
    const photos = await this.photoRepository.listByProvider(providerId);
    return photos.map((photo) => ProviderPhotoResponse.fromEntity(photo));
  }

  async remove(providerId: string, photoId: string): Promise<void> {
    const photo = await this.photoRepository.findOwned(photoId, providerId);
    if (!photo) {
      throw new DomainException('NOT_FOUND');
    }
    // Row first: a dangling file is harmless, a dangling DB URL pointing at
    // nothing renders as a broken image (docs/roadmap.md Phase 7.2).
    await this.photoRepository.remove(photoId);
    // The original and every derivative, so a delete does not leave three
    // orphaned objects per photo behind it.
    await this.storage.remove(photo.url);
    for (const variantUrl of Object.values(photo.variants ?? {})) {
      await this.storage.remove(variantUrl);
    }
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
