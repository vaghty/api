import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { StoragePort } from '../interfaces/storage.port';

/** URL prefix the static handler in main.ts serves UPLOAD_DIR under. */
const URL_PREFIX = '/uploads/';

/**
 * v1 StoragePort: portfolio photos on local disk, served as immutable static
 * files (main.ts §B.2.4). Every filename is a server-generated UUID, so a
 * client-supplied name can never influence the path — path traversal is
 * structurally impossible, not merely filtered. The returned URL is a
 * relative /uploads/... path the static handler resolves back to disk.
 */
@Injectable()
export class LocalDiskStorage implements StoragePort {
  private readonly root: string;

  constructor(config: ConfigService) {
    const dir = config.get<string>('uploads.dir', './uploads');
    // Resolve once at construction so save/remove agree on the same absolute
    // root regardless of the process's cwd at call time.
    this.root = isAbsolute(dir) ? dir : join(process.cwd(), dir);
  }

  async save(input: {
    buffer: Buffer;
    providerId: string;
    ext: 'jpg' | 'png' | 'webp';
  }): Promise<{ url: string }> {
    const filename = `${randomUUID()}.${input.ext}`;
    const dir = join(this.root, input.providerId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), input.buffer);
    // URL mirrors the on-disk layout under the static prefix.
    return { url: `${URL_PREFIX}${input.providerId}/${filename}` };
  }

  async remove(url: string): Promise<void> {
    // Only touch paths we ourselves produced; ignore anything else rather than
    // resolving an arbitrary caller-supplied path against the upload root.
    if (!url.startsWith(URL_PREFIX)) {
      return;
    }
    const relative = url.slice(URL_PREFIX.length);
    try {
      await unlink(join(this.root, relative));
    } catch (err) {
      // Idempotent delete: a file that's already gone is success, not failure.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}
