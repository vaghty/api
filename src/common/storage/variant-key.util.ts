/**
 * Derives a derivative's key from its original's key: `{stem}-{width}.webp`.
 *
 * Shared by both adapters so the two cannot disagree about what a variant of
 * a given object is called. That matters more than it looks: the local and
 * MinIO adapters have to produce byte-identical layouts, or the
 * migrate-uploads-to-minio script would move originals and orphan every
 * derivative.
 *
 * The stem is everything before the LAST dot, so `.../abc-123.jpg` becomes
 * `.../abc-123-320.webp`. A key with no dot keeps its whole self as the stem
 * rather than losing the last path segment.
 */
export function variantKeyFrom(originalKey: string, width: number): string {
  const lastDot = originalKey.lastIndexOf('.');
  const lastSlash = originalKey.lastIndexOf('/');
  // A dot before the last slash belongs to a directory name, not to this
  // file — treat that as "no extension" rather than truncating the path.
  const stem =
    lastDot > lastSlash && lastDot !== -1
      ? originalKey.slice(0, lastDot)
      : originalKey;
  return `${stem}-${width}.webp`;
}
