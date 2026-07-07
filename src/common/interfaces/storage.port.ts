/**
 * Abstraction over photo storage so local disk (v1) can become S3-compatible
 * object storage later without touching photos.service or the controller.
 * Consumers depend on STORAGE_PORT, never on a concrete storage class —
 * swapping the implementation is a one-line binding change in StorageModule.
 */
export interface StoragePort {
  /** Persists the buffer, returns a public URL path (e.g. /uploads/{providerId}/{uuid}.webp). */
  save(input: {
    buffer: Buffer;
    providerId: string;
    ext: 'jpg' | 'png' | 'webp';
  }): Promise<{ url: string }>;

  /** Deletes a previously-saved file by its URL. Idempotent: a missing file is not an error. */
  remove(url: string): Promise<void>;
}

export const STORAGE_PORT = Symbol('STORAGE_PORT');
