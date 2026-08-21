/**
 * Provision the MinIO buckets and their access policies. Idempotent.
 *
 * TWO BUCKETS, TWO OPPOSITE POSTURES
 * ----------------------------------
 * `vaghty-public` — provider portfolio photos.
 *   Grants anonymous `s3:GetObject` on `/*` and **never** `s3:ListBucket`.
 *   That pairing is the whole design: keys are server-generated UUIDs, so with
 *   listing denied there is nothing to enumerate, and a public read needs no
 *   presign round-trip. Photos are fetched by every visitor to every profile —
 *   it is the hottest path in the product — so making that path free is worth
 *   more than making it private, given the objects are public by URL anyway.
 *
 * `vaghty-private` — IBAN documents, payout receipts, reconciliation CSVs,
 *   dispute evidence.
 *   No anonymous statement at all. Every read is a presigned GET the API issues
 *   after an authorisation check, expiring in ~120s.
 *
 * Usage:  yarn minio:bootstrap
 *         yarn minio:bootstrap --check   verify only, exit 1 on drift
 */
import 'reflect-metadata';
import {
  CreateBucketCommand,
  GetBucketPolicyCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const CHECK = process.argv.includes('--check');

const endpoint = process.env.MINIO_ENDPOINT ?? 'http://localhost:9000';
const publicBucket = process.env.MINIO_BUCKET_PUBLIC ?? 'vaghty-public';
const privateBucket = process.env.MINIO_BUCKET_PRIVATE ?? 'vaghty-private';

const client = new S3Client({
  endpoint,
  region: process.env.MINIO_REGION ?? 'us-east-1',
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY ?? '',
    secretAccessKey: process.env.MINIO_SECRET_KEY ?? '',
  },
  forcePathStyle: true,
});

/**
 * Anonymous read of objects, and nothing else.
 *
 * Note there is no `s3:ListBucket` statement and no `Resource` entry for the
 * bucket itself — only for `/*`. Adding either would let anyone walk the whole
 * catalog of every provider's photos, which is what the UUID keys exist to
 * prevent.
 */
const publicReadPolicy = (bucket: string): string =>
  JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'AnonymousObjectReadOnly',
        Effect: 'Allow',
        Principal: { AWS: ['*'] },
        Action: ['s3:GetObject'],
        Resource: [`arn:aws:s3:::${bucket}/*`],
      },
    ],
  });

async function bucketExists(bucket: string): Promise<boolean> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return true;
  } catch {
    return false;
  }
}

async function ensureBucket(bucket: string): Promise<boolean> {
  if (await bucketExists(bucket)) {
    console.log(`  bucket ${bucket}: exists`);
    return false;
  }
  if (CHECK) {
    console.error(`  bucket ${bucket}: MISSING`);
    return true;
  }
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  console.log(`  bucket ${bucket}: created`);
  return false;
}

async function currentPolicy(bucket: string): Promise<string | null> {
  try {
    const res = await client.send(
      new GetBucketPolicyCommand({ Bucket: bucket }),
    );
    return res.Policy ?? null;
  } catch {
    // MinIO returns NoSuchBucketPolicy when none is set — the correct state for
    // the private bucket, and drift for the public one.
    return null;
  }
}

async function main(): Promise<void> {
  console.log(`MinIO at ${endpoint}`);
  let drift = false;

  drift = (await ensureBucket(publicBucket)) || drift;
  drift = (await ensureBucket(privateBucket)) || drift;

  // ── public bucket: anonymous GetObject only ──────────────────────────────
  const wanted = publicReadPolicy(publicBucket);
  const actual = await currentPolicy(publicBucket);
  const matches =
    actual !== null &&
    JSON.stringify(JSON.parse(actual)) === JSON.stringify(JSON.parse(wanted));

  if (matches) {
    console.log(`  policy ${publicBucket}: correct`);
  } else if (CHECK) {
    console.error(`  policy ${publicBucket}: DRIFT`);
    drift = true;
  } else {
    await client.send(
      new PutBucketPolicyCommand({ Bucket: publicBucket, Policy: wanted }),
    );
    console.log(`  policy ${publicBucket}: applied (anonymous GetObject, no ListBucket)`);
  }

  // ── private bucket: assert it has NO anonymous policy ────────────────────
  const privatePolicy = await currentPolicy(privateBucket);
  if (privatePolicy === null) {
    console.log(`  policy ${privateBucket}: none (correct — presigned reads only)`);
  } else {
    // Never auto-remove: a policy someone deliberately added deserves a human
    // looking at it. But it is drift, and it is the kind that leaks receipts.
    console.error(
      `  policy ${privateBucket}: UNEXPECTED POLICY PRESENT — the private ` +
        'bucket must have no anonymous statement. Review it by hand:\n' +
        privatePolicy,
    );
    drift = true;
  }

  if (drift) {
    console.error(
      CHECK
        ? '\n❌ bucket configuration has drifted — run `yarn minio:bootstrap`'
        : '\n❌ manual review required (see above)',
    );
    process.exit(1);
  }
  console.log('\n✅ buckets and policies are correct');
}

main().catch((err) => {
  console.error('minio bootstrap failed:', err);
  process.exit(1);
});
