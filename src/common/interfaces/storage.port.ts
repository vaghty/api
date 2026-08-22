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

  /**
   * Persists a resized derivative of an already-saved object, under a key
   * derived from that object's own key (`{stem}-{width}.webp`).
   *
   * Takes the ORIGINAL'S URL rather than a caller-supplied key, deliberately.
   * `save()` generates the UUID itself precisely so that no caller can ever
   * influence a storage key; letting the derivative path accept a key would
   * hand back exactly the traversal surface that design closed. Deriving from
   * a URL the adapter itself produced — and which it re-validates as its own,
   * the same way `remove` does — keeps that property intact while still
   * grouping an original and its variants under one stem, so one prefix names
   * the whole set.
   *
   * Derivatives are always WebP; the width is the key's only variable part.
   */
  saveVariant(input: {
    originalUrl: string;
    buffer: Buffer;
    width: number;
  }): Promise<{ url: string }>;

  /** Deletes a previously-saved file by its URL. Idempotent: a missing file is not an error. */
  remove(url: string): Promise<void>;

  /**
   * Asserts the backend is reachable and the credentials are valid.
   *
   * OPTIONAL because it is not a universally meaningful question. Local disk
   * either has a writable directory or the process could not have started;
   * an object store can be up, down, or up-but-refusing-our-key, and those
   * are three different operational situations. An adapter that implements
   * this is saying "there is a remote thing here that can independently
   * fail"; one that omits it is saying there is not.
   *
   * Rejects on failure. Callers (the boot probe and the readiness endpoint)
   * decide what a failure means — they are not the same decision.
   */
  checkHealth?(): Promise<void>;
}

export const STORAGE_PORT = Symbol('STORAGE_PORT');
