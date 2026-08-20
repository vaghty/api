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
  };
  const storage = {
    save: jest.fn().mockResolvedValue({ url: '/uploads/provider-1/x.jpg' }),
    remove: jest.fn(),
  };
  const config = {
    getOrThrow: jest.fn().mockReturnValue(12),
  };
  return { photoRepository, storage, config };
}

function makeService(deps: ReturnType<typeof makeDeps>): PhotosService {
  return new PhotosService(
    deps.photoRepository as never,
    deps.storage,
    deps.config as never,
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
});
