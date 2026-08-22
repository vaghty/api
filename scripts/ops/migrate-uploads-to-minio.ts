/**
 * Moves every object under `uploads/` into MinIO and repoints the database at
 * it (D3-T07).
 *
 * `api/uploads/` is EMPTY TODAY. This script is written anyway, because by the
 * time it is needed it will be needed under pressure — mid-migration, with a
 * provider on the phone asking where their portfolio went — and that is the
 * worst possible moment to be writing a resumable copier for the first time.
 *
 * THE ORDER IS THE WHOLE DESIGN
 * -----------------------------
 * For each file: PUT to the bucket, verify the object is really there and the
 * right size, and only THEN update `provider_photos.url`. A row is repointed
 * only once the object it names provably exists.
 *
 * The failure modes that ordering buys:
 *   - crash after the PUT, before the UPDATE  → a duplicate object, invisible
 *     to everyone, cleaned up by re-running (the key is deterministic)
 *   - crash after the UPDATE                  → nothing; the row is correct
 *   - the reverse order                       → a row pointing at an object
 *     that was never written: a permanently broken image with no trace of
 *     what it used to be
 *
 * IDEMPOTENT AND RESUMABLE. Keys are derived from the existing URL, so a
 * re-run overwrites byte-identical content rather than creating a second copy,
 * and rows already pointing at MinIO are skipped outright. Interrupt it and
 * run it again; the only cost is re-uploading whatever was in flight.
 *
 * DRY-RUN BY DEFAULT. It prints exactly what it would do and touches nothing.
 * Pass `--apply` to actually move data. A migration script whose default is to
 * act is a migration script that will one day be run by someone who meant to
 * look.
 *
 *   yarn ts-node -r tsconfig-paths/register scripts/ops/migrate-uploads-to-minio.ts
 *   ... --apply
 *   ... --apply --limit 50
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../../src/database/data-source';

const APPLY = process.argv.includes('--apply');
const LIMIT = (() => {
  const index = process.argv.indexOf('--limit');
  return index === -1 ? Infinity : Number(process.argv[index + 1]);
})();

/** URL prefix LocalDiskStorage served objects under. */
const URL_PREFIX = '/uploads/';

const CONTENT_TYPE: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function env(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set — run through \`dotenv -e .env --\`.`);
  }
  return value;
}

/** Every file under `root`, as paths relative to it, POSIX-separated. */
async function walk(root: string, prefix = ''): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const found: string[] = [];
  for (const entry of entries) {
    const child = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await walk(root, child)));
    } else if (entry.isFile()) {
      found.push(child);
    }
  }
  return found;
}

async function main(): Promise<void> {
  const uploadsDir = process.env.UPLOAD_DIR ?? './uploads';
  const root = isAbsolute(uploadsDir)
    ? uploadsDir
    : join(process.cwd(), uploadsDir);
  const bucket = env('MINIO_BUCKET_PUBLIC');
  const baseUrl = env('MINIO_PUBLIC_BASE_URL').replace(/\/+$/, '');

  const client = new S3Client({
    endpoint: env('MINIO_ENDPOINT'),
    region: process.env.MINIO_REGION ?? 'us-east-1',
    credentials: {
      accessKeyId: env('MINIO_ACCESS_KEY'),
      secretAccessKey: env('MINIO_SECRET_KEY'),
    },
    forcePathStyle: true,
  });

  const files = (await walk(root)).slice(0, LIMIT);
  console.log(
    `${APPLY ? 'APPLY' : 'DRY RUN'} — ${files.length} file(s) under ${root}\n` +
      `target: ${bucket} at ${baseUrl}\n`,
  );
  if (files.length === 0) {
    console.log('Nothing to migrate.');
    return;
  }

  const ds = new DataSource({ ...dataSourceOptions, logging: false });
  await ds.initialize();

  let moved = 0;
  let skipped = 0;
  let orphaned = 0;

  try {
    for (const relPath of files) {
      const key = relPath.split(sep).join('/');
      const oldUrl = `${URL_PREFIX}${key}`;
      const newUrl = `${baseUrl}/${key}`;

      const rows = (await ds.query(
        `SELECT id FROM provider_photos WHERE url = $1`,
        [oldUrl],
      )) as { id: string }[];

      if (rows.length === 0) {
        // A file on disk no row points at. Left alone deliberately: deleting
        // data this script does not understand is not its job, and a human
        // should look at why it is there.
        console.log(`  orphan   ${key} (no provider_photos row)`);
        orphaned++;
        continue;
      }

      if (!APPLY) {
        console.log(`  would move ${key} -> ${newUrl}`);
        moved++;
        continue;
      }

      const body = await readFile(join(root, relPath));
      const ext = key.slice(key.lastIndexOf('.') + 1).toLowerCase();

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: CONTENT_TYPE[ext] ?? 'application/octet-stream',
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );

      // Verify before repointing. HEAD rather than a re-download: the size is
      // what a truncated PUT gets wrong, and comparing it costs one cheap
      // round trip instead of pulling every byte back over the wire.
      const head = await client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
      );
      const localSize = (await stat(join(root, relPath))).size;
      if (head.ContentLength !== localSize) {
        throw new Error(
          `Size mismatch for ${key}: local ${localSize}, remote ${String(head.ContentLength)}. ` +
            'Row NOT repointed. Re-run to retry this object.',
        );
      }

      await ds.query(`UPDATE provider_photos SET url = $1 WHERE url = $2`, [
        newUrl,
        oldUrl,
      ]);
      console.log(`  moved    ${key} (${rows.length} row(s) repointed)`);
      moved++;
    }
  } finally {
    await ds.destroy();
  }

  console.log(
    `\n${APPLY ? 'moved' : 'would move'}: ${moved} · skipped: ${skipped} · orphaned: ${orphaned}`,
  );
  if (!APPLY) {
    console.log('\nNothing was changed. Re-run with --apply to migrate.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
