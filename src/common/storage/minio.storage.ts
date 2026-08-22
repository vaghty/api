import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { StoragePort } from '../interfaces/storage.port';
import { variantKeyFrom } from './variant-key.util';

const CONTENT_TYPE: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/**
 * S3-compatible StoragePort, backed by MinIO.
 *
 * The seam this slots into already existed — `StoragePort` was written in v1
 * with "S3-swappable later" in its own doc comment — so this is an adapter
 * swap, not a refactor. `PhotosService` is untouched: its magic-byte
 * validation, its pre-buffer photo-count check and its multipart truncation
 * detection are the security boundary and they stay exactly where they are.
 * Only the sink changes.
 *
 * WHY UPLOADS STILL GO THROUGH THE API
 * ------------------------------------
 * A presigned PUT direct to the bucket would keep the API off the data path
 * entirely, and that is the eventual target — but it would also open a window
 * in which an unvalidated object exists somewhere reachable. Phase 2 closes
 * that with a quarantine bucket plus a validate-and-copy job. Until then,
 * proxying writes costs a handful of requests per provider per lifetime and
 * regresses nothing.
 *
 * The READ path is where the performance actually is, and it is already
 * optimal: portfolio photos are fetched by every visitor to every profile, and
 * they are served straight from `vaghty-public` — a bucket that grants
 * anonymous `s3:GetObject` and never `s3:ListBucket`. Keys are UUIDs, so with
 * listing denied there is nothing to enumerate. No presign round-trip on the
 * hottest path in the product, and the objects never traverse the API's helmet
 * chain — which is what makes the `Cross-Origin-Resource-Policy: same-origin`
 * problem (doc 04 S3) disappear structurally rather than by patching a header.
 */
@Injectable()
export class MinioStorage implements StoragePort {
  private readonly client: S3Client;
  private readonly publicBucket: string;
  private readonly privateBucket: string;
  private readonly publicBaseUrl: string;
  private readonly presignTtlSeconds: number;

  constructor(config: ConfigService) {
    this.publicBucket = config.getOrThrow<string>('storage.minio.bucketPublic');
    this.privateBucket = config.getOrThrow<string>(
      'storage.minio.bucketPrivate',
    );
    this.publicBaseUrl = config
      .getOrThrow<string>('storage.minio.publicBaseUrl')
      .replace(/\/+$/, '');
    this.presignTtlSeconds = config.getOrThrow<number>(
      'storage.minio.presignTtlSeconds',
    );

    this.client = new S3Client({
      endpoint: config.getOrThrow<string>('storage.minio.endpoint'),
      region: config.getOrThrow<string>('storage.minio.region'),
      credentials: {
        accessKeyId: config.getOrThrow<string>('storage.minio.accessKey'),
        secretAccessKey: config.getOrThrow<string>('storage.minio.secretKey'),
      },
      // MinIO serves buckets as a path segment, not a DNS subdomain. Without
      // this the SDK builds `http://vaghty-public.localhost:9000/...`, which
      // resolves nowhere.
      forcePathStyle: true,
    });
  }

  async save(input: {
    buffer: Buffer;
    providerId: string;
    ext: 'jpg' | 'png' | 'webp';
  }): Promise<{ url: string }> {
    // Server-generated UUID, exactly as the local-disk adapter does: a
    // client-supplied name can never influence the key, so traversal is
    // structurally impossible rather than filtered.
    const key = `${input.providerId}/${randomUUID()}.${input.ext}`;

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.publicBucket,
        Key: key,
        Body: input.buffer,
        ContentType: CONTENT_TYPE[input.ext],
        // Immutable is safe because a "changed" photo is always a NEW key —
        // this adapter never overwrites — so a cached URL can never be stale.
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );

    return { url: `${this.publicBaseUrl}/${key}` };
  }

  /**
   * Puts a derivative under `{stem}-{width}.webp`, sharing the original's
   * UUID stem so one prefix names the whole set.
   *
   * Same immutability argument as `save`, and it holds for the same reason:
   * the stem is a UUID this adapter generated, a re-uploaded photo gets a new
   * one, and nothing is ever overwritten — so a year-long immutable cache on
   * a derivative can never go stale either.
   *
   * `originalUrl` is re-validated as ours before its key is derived; a URL
   * from anywhere else is refused rather than turned into a PUT against an
   * arbitrary key.
   */
  async saveVariant(input: {
    originalUrl: string;
    buffer: Buffer;
    width: number;
  }): Promise<{ url: string }> {
    if (!input.originalUrl.startsWith(`${this.publicBaseUrl}/`)) {
      throw new Error(
        `Refusing to derive a variant key from a foreign URL: ${input.originalUrl}`,
      );
    }
    const originalKey = input.originalUrl.slice(this.publicBaseUrl.length + 1);
    const key = variantKeyFrom(originalKey, input.width);

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.publicBucket,
        Key: key,
        Body: input.buffer,
        ContentType: CONTENT_TYPE.webp,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );

    return { url: `${this.publicBaseUrl}/${key}` };
  }

  async remove(url: string): Promise<void> {
    // Only touch objects we ourselves produced. Anything outside our own base
    // URL is ignored rather than turned into a delete against an arbitrary key.
    if (!url.startsWith(`${this.publicBaseUrl}/`)) {
      return;
    }
    const key = url.slice(this.publicBaseUrl.length + 1);

    // S3 DeleteObject is already idempotent — deleting a missing key succeeds —
    // which matches StoragePort's contract without a special case.
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.publicBucket, Key: key }),
    );
  }

  /**
   * A short-lived read URL for a PRIVATE object — IBAN documents, payout
   * receipts, reconciliation CSVs, dispute evidence.
   *
   * `vaghty-private` carries no anonymous statement at all, so this is the only
   * way to read from it, and the caller is responsible for having authorised
   * the request first. The TTL is deliberately short (default 120s): the link
   * is for an immediate download, not something to paste into a chat.
   */
  presignPrivateRead(key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.privateBucket,
        Key: key,
        // Force a download and stop the browser sniffing a type out of the
        // bytes — a private object should never render inline in the app's
        // own origin.
        ResponseContentDisposition: 'attachment',
      }),
      { expiresIn: this.presignTtlSeconds },
    );
  }

  /**
   * Boot-time reachability probe, called by the health check.
   *
   * A storage backend that is unreachable should surface as a failing
   * readiness probe, not as a photo upload failing for one provider an hour
   * later.
   */
  async checkHealth(): Promise<void> {
    await Promise.all([
      this.client.send(new HeadBucketCommand({ Bucket: this.publicBucket })),
      this.client.send(new HeadBucketCommand({ Bucket: this.privateBucket })),
    ]);
  }
}
