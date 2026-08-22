import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * The three widths a portfolio photo is served at, smallest first.
 *
 * `thumb` is the grid cell, `card` the profile hero on a phone, `full` the
 * lightbox on a desktop. They are named in the response so a frontend picks
 * by role rather than by guessing which number means what, and the numbers
 * themselves are what goes into `srcset`.
 */
export const PHOTO_VARIANTS = [
  { name: 'thumb', width: 320 },
  { name: 'card', width: 800 },
  { name: 'full', width: 1600 },
] as const;

/**
 * A decompression bomb is small on disk and enormous in memory: a 24000×24000
 * PNG of one flat colour is a few hundred kilobytes and 576 megapixels
 * decoded. The 5 MB multipart cap does not see it, and neither does the
 * magic-byte sniff — both look at bytes, and this attack is about what the
 * bytes EXPAND to.
 *
 * 50 MP is roughly an 8600×5800 photo, comfortably above any phone camera and
 * far below anything that hurts. sharp refuses to decode past this rather
 * than allocating, so the failure is a caught exception, not an OOM that
 * takes the process down with it.
 */
const MAX_INPUT_PIXELS = 50_000_000;

/** Quality 82 is the knee of the WebP curve — below it artefacts show on skin tones. */
const WEBP_QUALITY = 82;

export type GeneratedVariant = {
  name: string;
  width: number;
  buffer: Buffer;
};

/**
 * Turns one validated upload into the WebP derivatives the gallery actually
 * serves (D3-T06).
 *
 * WHY THIS IS A SEPARATE SERVICE
 * ------------------------------
 * PhotosService owns the security boundary — the photo-count check before the
 * buffer is read, the magic-byte sniff, the truncation detection. Those are
 * tested and they do not move. Image PROCESSING is a different concern with a
 * different failure mode (sharp throwing on a corrupt or hostile image), and
 * putting it here keeps that boundary a short, readable block rather than
 * something a reader has to pick out of resize code.
 *
 * ORDERING IS PART OF THE SECURITY ARGUMENT: this runs only AFTER the magic
 * bytes have been checked. sharp is a large native surface and must not be
 * the first thing that parses an attacker-controlled buffer.
 */
@Injectable()
export class PhotoDerivativesService {
  private readonly logger = new Logger(PhotoDerivativesService.name);

  /**
   * Generates every variant narrower than the source, plus exactly one that
   * caps at the source's own width.
   *
   * NEVER UPSCALES, and never claims a width it did not produce. A 640px
   * upload yields thumb (320w) and card — where `card` is 640w, not 800w,
   * because that is what the pixels actually are. Recording the requested
   * width instead would make `srcset` pick the biggest file for the worst
   * image, which is precisely backwards.
   *
   * The loop stops at the first target that meets or exceeds the source: any
   * larger target would produce a byte-identical file under
   * `withoutEnlargement`, so generating it would cost storage and buy nothing.
   */
  async generate(
    buffer: Buffer,
    contentWidthHint?: number,
  ): Promise<GeneratedVariant[]> {
    const image = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS });

    let width: number;
    try {
      const meta = await image.metadata();
      width = meta.width ?? contentWidthHint ?? 0;
    } catch (err) {
      // Magic bytes said JPEG/PNG/WebP but the decoder disagrees: truncated,
      // corrupt, or a header glued to something else. Same answer either way.
      this.logger.warn(`Rejected an undecodable upload: ${String(err)}`);
      throw new DomainException('INVALID_FILE_TYPE');
    }

    if (width === 0) {
      throw new DomainException('INVALID_FILE_TYPE');
    }

    // Every target below the source width, plus the first one at or above it —
    // that last one caps to the source and is the "original, but WebP", which
    // is a real win even when no resizing happens. Anything beyond it would be
    // the same bytes under a bigger name.
    const targets: { name: string; width: number }[] = [];
    for (const variant of PHOTO_VARIANTS) {
      targets.push(variant);
      if (variant.width >= width) {
        break;
      }
    }

    const generated: GeneratedVariant[] = [];
    for (const target of targets) {
      try {
        const resized = await sharp(buffer, {
          limitInputPixels: MAX_INPUT_PIXELS,
        })
          .rotate() // honour EXIF orientation before resizing, or portraits land sideways
          .resize({ width: target.width, withoutEnlargement: true })
          .webp({ quality: WEBP_QUALITY })
          .toBuffer({ resolveWithObject: true });
        generated.push({
          name: target.name,
          // The width sharp ACTUALLY produced, not the one we asked for. These
          // differ whenever withoutEnlargement clamped, and the key and the
          // srcset descriptor are both built from this number — so a file
          // never advertises pixels it does not contain.
          width: resized.info.width,
          buffer: resized.data,
        });
      } catch (err) {
        // A pixel-limit refusal surfaces here. The provider's picture is, from
        // their point of view, simply too big — FILE_TOO_LARGE is the honest
        // message, and it needs no new error code for a case that is either an
        // attack or a scanner artefact.
        this.logger.warn(
          `Failed to generate the ${target.name} variant: ${String(err)}`,
        );
        throw new DomainException('FILE_TOO_LARGE');
      }
    }

    return generated;
  }
}
