import { PhotosService } from './photos.service';

function jpegBuffer(): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00]);
}
function pngBuffer(): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]);
}
function webpBuffer(): Buffer {
  const buf = Buffer.alloc(16);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  return buf;
}
function garbageBuffer(): Buffer {
  return Buffer.from([0x00, 0x01, 0x02, 0x03]);
}

function makeFile(buffer: Buffer, truncated = false) {
  return {
    toBuffer: jest.fn().mockResolvedValue(buffer),
    file: { truncated },
  } as never;
}

function makeDeps() {
  const photoRepository = {
    countByProvider: jest.fn().mockResolvedValue(0),
    nextSortOrder: jest.fn().mockResolvedValue(0),
    insert: jest.fn().mockResolvedValue({
      id: 'photo-1',
      url: '/uploads/provider-1/x.jpg',
      sortOrder: 0,
    }),
    findOwned: jest.fn(),
    remove: jest.fn(),
    listByProvider: jest.fn().mockResolvedValue([]),
    applyOrder: jest.fn(),
  };
  const storage = {
    save: jest.fn().mockResolvedValue({ url: '/uploads/provider-1/x.jpg' }),
    saveVariant: jest.fn(({ width }: { width: number }) =>
      Promise.resolve({ url: `/uploads/provider-1/x-${width}.webp` }),
    ),
    remove: jest.fn(),
  };
  const config = {
    getOrThrow: jest.fn().mockReturnValue(12),
  };
  // reorder() is the only method that opens a transaction; the fake runs the
  // callback with a sentinel EntityManager so the repository call is still
  // asserted, without standing up a real DataSource for a unit test.
  const dataSource = {
    transaction: jest.fn((cb: (em: unknown) => Promise<unknown>) =>
      cb('entity-manager'),
    ),
  };
  const derivatives = {
    generate: jest.fn().mockResolvedValue([
      { name: 'thumb', width: 320, buffer: Buffer.from('thumb') },
      { name: 'card', width: 800, buffer: Buffer.from('card') },
    ]),
  };
  return { photoRepository, storage, config, dataSource, derivatives };
}

function makeService(deps: ReturnType<typeof makeDeps>): PhotosService {
  return new PhotosService(
    deps.photoRepository as never,
    deps.storage,
    deps.config as never,
    deps.dataSource as never,
    deps.derivatives as never,
  );
}

describe('PhotosService', () => {
  describe('detectImageExtension (via upload)', () => {
    it.each([
      ['jpeg magic bytes', jpegBuffer(), 'jpg'],
      ['png magic bytes', pngBuffer(), 'png'],
      ['webp RIFF/WEBP magic bytes', webpBuffer(), 'webp'],
    ] as const)('%s -> accepted as %s', async (_label, buffer, expectedExt) => {
      const deps = makeDeps();
      const service = makeService(deps);
      await service.upload('provider-1', makeFile(buffer));
      expect(deps.storage.save).toHaveBeenCalledWith(
        expect.objectContaining({ ext: expectedExt }),
      );
    });

    it('a renamed .exe (garbage/MZ magic bytes) is rejected regardless of claimed content-type', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.upload('provider-1', makeFile(garbageBuffer())),
      ).rejects.toMatchObject({ code: 'INVALID_FILE_TYPE' });
      expect(deps.storage.save).not.toHaveBeenCalled();
    });

    it('a too-short buffer that only partially matches a magic sequence is rejected', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.upload('provider-1', makeFile(Buffer.from([0xff, 0xd8]))), // JPEG needs 3 bytes
      ).rejects.toMatchObject({ code: 'INVALID_FILE_TYPE' });
    });
  });

  describe('upload — limits', () => {
    it('at or above UPLOAD_MAX_PHOTOS -> PHOTO_LIMIT_REACHED, never reads the buffer', async () => {
      const deps = makeDeps();
      deps.photoRepository.countByProvider.mockResolvedValue(12);
      const service = makeService(deps);
      const file = makeFile(jpegBuffer());
      await expect(service.upload('provider-1', file)).rejects.toMatchObject({
        code: 'PHOTO_LIMIT_REACHED',
      });
      expect((file as { toBuffer: jest.Mock }).toBuffer).not.toHaveBeenCalled();
    });

    it('a truncated stream (hit the multipart size cap) -> FILE_TOO_LARGE', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.upload('provider-1', makeFile(jpegBuffer(), true)),
      ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
      expect(deps.storage.save).not.toHaveBeenCalled();
    });
  });

  describe('upload — happy path', () => {
    it('saves via StoragePort and inserts the row at the next sort order', async () => {
      const deps = makeDeps();
      deps.photoRepository.nextSortOrder.mockResolvedValue(3);
      const service = makeService(deps);

      const result = await service.upload('provider-1', makeFile(jpegBuffer()));

      expect(deps.storage.save).toHaveBeenCalledWith({
        buffer: jpegBuffer(),
        providerId: 'provider-1',
        ext: 'jpg',
      });
      expect(deps.photoRepository.insert).toHaveBeenCalledWith({
        providerId: 'provider-1',
        url: '/uploads/provider-1/x.jpg',
        sortOrder: 3,
        variants: {
          thumb: '/uploads/provider-1/x-320.webp',
          card: '/uploads/provider-1/x-800.webp',
        },
      });
      expect(result.id).toBe('photo-1');
    });
  });

  describe('remove', () => {
    it('not owned -> NOT_FOUND, storage never touched', async () => {
      const deps = makeDeps();
      deps.photoRepository.findOwned.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.remove('provider-1', 'photo-x'),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(deps.storage.remove).not.toHaveBeenCalled();
    });

    it('owned: removes the DB row BEFORE the storage file (a dangling file is harmless, a dangling URL is not)', async () => {
      const deps = makeDeps();
      const callOrder: string[] = [];
      deps.photoRepository.findOwned.mockResolvedValue({
        id: 'photo-1',
        url: '/uploads/provider-1/x.jpg',
      });
      deps.photoRepository.remove.mockImplementation(async () => {
        callOrder.push('db');
      });
      deps.storage.remove.mockImplementation(async () => {
        callOrder.push('storage');
      });
      const service = makeService(deps);

      await service.remove('provider-1', 'photo-1');

      expect(callOrder).toEqual(['db', 'storage']);
    });
  });

  describe('reorder (B11)', () => {
    const owned = [
      { id: 'a', url: '/uploads/p/a.jpg', sortOrder: 0 },
      { id: 'b', url: '/uploads/p/b.jpg', sortOrder: 1 },
      { id: 'c', url: '/uploads/p/c.jpg', sortOrder: 2 },
    ];

    it('renumbers the whole gallery in one transaction', async () => {
      const deps = makeDeps();
      deps.photoRepository.listByProvider.mockResolvedValue(owned);
      const service = makeService(deps);

      await service.reorder('provider-1', ['c', 'a', 'b']);

      expect(deps.dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(deps.photoRepository.applyOrder).toHaveBeenCalledWith(
        'provider-1',
        ['c', 'a', 'b'],
        'entity-manager',
      );
    });

    it.each([
      ['a short list', ['a', 'b']],
      ['an over-long list', ['a', 'b', 'c', 'd']],
      ['a foreign photo id', ['a', 'b', 'zzz']],
    ])('rejects %s without writing anything', async (_label, photoIds) => {
      const deps = makeDeps();
      deps.photoRepository.listByProvider.mockResolvedValue(owned);
      const service = makeService(deps);

      await expect(service.reorder('provider-1', photoIds)).rejects.toMatchObject(
        { code: 'PHOTO_ORDER_MISMATCH' },
      );
      expect(deps.photoRepository.applyOrder).not.toHaveBeenCalled();
      expect(deps.dataSource.transaction).not.toHaveBeenCalled();
    });

    it('rejects a list of the right LENGTH made of foreign ids', async () => {
      // The length check alone would pass here. This is the case that proves
      // membership is actually checked, not just the count.
      const deps = makeDeps();
      deps.photoRepository.listByProvider.mockResolvedValue(owned);
      const service = makeService(deps);

      await expect(
        service.reorder('provider-1', ['x', 'y', 'z']),
      ).rejects.toMatchObject({ code: 'PHOTO_ORDER_MISMATCH' });
      expect(deps.photoRepository.applyOrder).not.toHaveBeenCalled();
    });

    it('returns the gallery in its new order', async () => {
      const deps = makeDeps();
      deps.photoRepository.listByProvider
        .mockResolvedValueOnce(owned)
        .mockResolvedValueOnce([
          { id: 'c', url: '/uploads/p/c.jpg', sortOrder: 0 },
          { id: 'a', url: '/uploads/p/a.jpg', sortOrder: 1 },
          { id: 'b', url: '/uploads/p/b.jpg', sortOrder: 2 },
        ]);
      const service = makeService(deps);

      const result = await service.reorder('provider-1', ['c', 'a', 'b']);

      expect(result.map((photo) => photo.id)).toEqual(['c', 'a', 'b']);
    });
  });

  describe('derivatives (D3-T06)', () => {
    it('generates derivatives only AFTER the magic-byte check passes', async () => {
      // Ordering is the security argument: sharp is a large native surface and
      // must never be the first thing to parse an attacker-controlled buffer.
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(
        service.upload('provider-1', makeFile(garbageBuffer())),
      ).rejects.toMatchObject({ code: 'INVALID_FILE_TYPE' });

      expect(deps.derivatives.generate).not.toHaveBeenCalled();
      expect(deps.storage.save).not.toHaveBeenCalled();
    });

    it('does not call the resizer when the photo limit is already reached', async () => {
      const deps = makeDeps();
      deps.photoRepository.countByProvider.mockResolvedValue(12);
      const service = makeService(deps);

      await expect(
        service.upload('provider-1', makeFile(jpegBuffer())),
      ).rejects.toMatchObject({ code: 'PHOTO_LIMIT_REACHED' });

      expect(deps.derivatives.generate).not.toHaveBeenCalled();
    });

    it('stores null rather than {} when no derivative was produced', async () => {
      // `null` is the documented "no derivatives" value; `{}` would be a
      // second value meaning the same thing, and every consumer would then
      // need to handle both.
      const deps = makeDeps();
      deps.derivatives.generate.mockResolvedValue([]);
      const service = makeService(deps);

      await service.upload('provider-1', makeFile(jpegBuffer()));

      expect(deps.photoRepository.insert).toHaveBeenCalledWith(
        expect.objectContaining({ variants: null }),
      );
    });

    it('deletes every derivative alongside the original', async () => {
      const deps = makeDeps();
      deps.photoRepository.findOwned.mockResolvedValue({
        id: 'photo-1',
        url: '/uploads/provider-1/x.jpg',
        variants: {
          thumb: '/uploads/provider-1/x-320.webp',
          card: '/uploads/provider-1/x-800.webp',
        },
      });
      const service = makeService(deps);

      await service.remove('provider-1', 'photo-1');

      expect(deps.storage.remove).toHaveBeenCalledWith('/uploads/provider-1/x.jpg');
      expect(deps.storage.remove).toHaveBeenCalledWith(
        '/uploads/provider-1/x-320.webp',
      );
      expect(deps.storage.remove).toHaveBeenCalledWith(
        '/uploads/provider-1/x-800.webp',
      );
    });

    it('removes a pre-derivative photo (variants null) without throwing', async () => {
      const deps = makeDeps();
      deps.photoRepository.findOwned.mockResolvedValue({
        id: 'photo-1',
        url: '/uploads/provider-1/x.jpg',
        variants: null,
      });
      const service = makeService(deps);

      await expect(
        service.remove('provider-1', 'photo-1'),
      ).resolves.toBeUndefined();
      expect(deps.storage.remove).toHaveBeenCalledTimes(1);
    });
  });
});
