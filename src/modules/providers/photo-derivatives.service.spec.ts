import sharp from 'sharp';
import { PhotoDerivativesService } from './photo-derivatives.service';

/**
 * Real sharp, real buffers. Mocking the resizer here would test nothing: the
 * behaviours that matter — never upscaling, rejecting an undecodable file,
 * actually producing WebP — are all sharp's behaviour under our rules.
 */
async function jpeg(width: number, height = width): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 120, g: 90, b: 70 },
    },
  })
    .jpeg()
    .toBuffer();
}

describe('PhotoDerivativesService', () => {
  const service = new PhotoDerivativesService();

  it('generates all three variants from a large source', async () => {
    const variants = await service.generate(await jpeg(2400, 1600));

    expect(variants.map((v) => v.name)).toEqual(['thumb', 'card', 'full']);
    for (const variant of variants) {
      const meta = await sharp(variant.buffer).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(variant.width);
    }
  });

  it('never upscales, and reports the width it actually produced', async () => {
    // A "800w" derivative of a 640px image is 640px of pixels in a file that
    // claims otherwise, which makes srcset pick the biggest file for the worst
    // image — precisely backwards.
    const variants = await service.generate(await jpeg(640, 480));

    expect(variants.map((v) => v.name)).toEqual(['thumb', 'card']);
    expect(variants.map((v) => v.width)).toEqual([320, 640]);
    const card = await sharp(variants[1].buffer).metadata();
    expect(card.width).toBe(640);
  });

  it('stops at the first target that covers the source', async () => {
    // Generating 800w and 1600w for a 200px image would be three identical
    // files under three different names.
    const variants = await service.generate(await jpeg(200, 200));

    expect(variants.map((v) => v.name)).toEqual(['thumb']);
    expect(variants[0].width).toBe(200);
    const meta = await sharp(variants[0].buffer).metadata();
    expect(meta.width).toBe(200); // capped by withoutEnlargement, not stretched
  });

  it('rejects a buffer the decoder cannot read as INVALID_FILE_TYPE', async () => {
    // Passes a magic-byte sniff shape-wise but is not a decodable image.
    const corrupt = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.alloc(64),
    ]);

    await expect(service.generate(corrupt)).rejects.toMatchObject({
      code: 'INVALID_FILE_TYPE',
    });
  });

  it('honours EXIF orientation so portraits do not land sideways', async () => {
    const rotated = await sharp({
      create: {
        width: 1200,
        height: 600,
        channels: 3,
        background: { r: 10, g: 10, b: 10 },
      },
    })
      .withMetadata({ orientation: 6 }) // 90° CW
      .jpeg()
      .toBuffer();

    const [thumb] = await service.generate(rotated);
    const meta = await sharp(thumb.buffer).metadata();

    // 1200x600 rotated becomes 600x1200 — portrait, so the 320w cap applies
    // to the (now short) width and the result is taller than it is wide.
    expect(meta.height).toBeGreaterThan(meta.width ?? 0);
  });
});
