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
 * `vaghty-quarantine` — inbound uploads awaiting validation (write path
 *   phase 2, post-MVP). Created now, with its 24-hour expiry lifecycle
 *   already in place, so the bucket can never exist without the rule that
 *   stops abandoned objects accumulating forever.
 *
 * HARDENING APPLIED HERE (03-vaghty-design-and-architecture.md §17)
 * ----------------------------------------------------------------
 * Versioning on `vaghty-private`, SSE-S3 on all three buckets, a CORS
 * allow-list of exact origins on `vaghty-public`, and the quarantine
 * lifecycle. Each is re-asserted on every run and reported as drift under
 * `--check`, because a hardening step applied once and never verified is a
 * hardening step that silently disappears the next time somebody recreates a
 * bucket by hand.
 *
 * NOT DONE HERE, AND WHY:
 *   - **Service accounts instead of root.** MinIO issues these through its
 *     ADMIN API (`mc admin user svcacct add`), not the S3 API this script
 *     speaks, and `mc` is not installed in this environment. Left as an
 *     explicit ops step in the runbook rather than half-implemented against
 *     an admin endpoint this script has no other reason to talk to.
 *   - **Object-lock retention on financial prefixes.** Object lock can only
 *     be enabled AT BUCKET CREATION (`ObjectLockEnabledForBucket`), and
 *     `vaghty-private` already exists. Retrofitting means recreating the
 *     bucket, which is a data migration, not a bootstrap step.
 *   - **Console exposure and the backup mirror** are deployment concerns
 *     (compose/ingress and a scheduled `mc mirror`), not bucket state.
 *
 * Usage:  yarn minio:bootstrap
 *         yarn minio:bootstrap --check   verify only, exit 1 on drift
 */
import 'reflect-metadata';
import {
  CreateBucketCommand,
  GetBucketEncryptionCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketPolicyCommand,
  GetBucketVersioningCommand,
  HeadBucketCommand,
  PutBucketEncryptionCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand,
  PutBucketVersioningCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const CHECK = process.argv.includes('--check');

const endpoint = process.env.MINIO_ENDPOINT ?? 'http://localhost:9000';
const publicBucket = process.env.MINIO_BUCKET_PUBLIC ?? 'vaghty-public';
const privateBucket = process.env.MINIO_BUCKET_PRIVATE ?? 'vaghty-private';
const quarantineBucket =
  process.env.MINIO_BUCKET_QUARANTINE ?? 'vaghty-quarantine';

/**
 * Browser origins allowed to read from `vaghty-public` with credentials-free
 * CORS. An EXACT allow-list, never `*`.
 *
 * `*` would be tempting and nearly harmless here — the objects are already
 * anonymously readable by URL — but it also allows any site to fetch and
 * re-read the bytes cross-origin, which is what turns a public bucket into
 * somebody else's free image CDN. The list is the same three origins the API
 * itself serves.
 */
const corsOrigins = (
  process.env.MINIO_CORS_ORIGINS ??
  'http://localhost:5173,http://localhost:5174,http://localhost:5175'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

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

/**
 * Applies a setting unless `--check`, in which case a mismatch is reported as
 * drift and nothing is written.
 *
 * Every hardening step below goes through this, so `--check` is a genuine
 * audit of bucket state rather than a subset of it that somebody remembered
 * to wire up.
 */
async function reconcile(
  label: string,
  isCorrect: () => Promise<boolean>,
  apply: () => Promise<void>,
): Promise<boolean> {
  if (await isCorrect()) {
    console.log(`  ${label}: correct`);
    return false;
  }
  if (CHECK) {
    console.error(`  ${label}: DRIFT`);
    return true;
  }
  await apply();
  console.log(`  ${label}: applied`);
  return false;
}

/** SSE-S3 at rest. MinIO encrypts with its own managed key; no KMS to run. */
async function ensureEncryption(bucket: string): Promise<boolean> {
  return reconcile(
    `encryption ${bucket}`,
    async () => {
      try {
        const current = await client.send(
          new GetBucketEncryptionCommand({ Bucket: bucket }),
        );
        return (
          current.ServerSideEncryptionConfiguration?.Rules?.some(
            (rule) =>
              rule.ApplyServerSideEncryptionByDefault?.SSEAlgorithm === 'AES256',
          ) ?? false
        );
      } catch {
        return false;
      }
    },
    async () => {
      try {
        await client.send(
          new PutBucketEncryptionCommand({
            Bucket: bucket,
            ServerSideEncryptionConfiguration: {
              Rules: [
                {
                  ApplyServerSideEncryptionByDefault: {
                    SSEAlgorithm: 'AES256',
                  },
                },
              ],
            },
          }),
        );
      } catch (err) {
        // MinIO's SSE-S3 needs a KMS. Without one it answers 501
        // NotImplemented, which is an ENVIRONMENT gap, not bucket drift —
        // so it is reported precisely and loudly instead of taking the whole
        // bootstrap down with a stack trace that says nothing actionable.
        if (String(err).includes('KMS is not configured')) {
          throw new Error(
            `Cannot enable SSE-S3 on ${bucket}: this MinIO has no KMS. ` +
              'Set MINIO_KMS_SECRET_KEY on the minio service (see docker-compose.yml) ' +
              'and restart it, then re-run this script.',
          );
        }
        throw err;
      }
    },
  );
}

/**
 * Versioning on the private bucket only.
 *
 * Financial records are the artefacts an auditor asks for, and an overwrite
 * of one should be recoverable. The public bucket deliberately stays
 * unversioned: its keys are UUIDs and nothing is ever overwritten, so
 * versioning there would store nothing but cost storage.
 */
async function ensureVersioning(bucket: string): Promise<boolean> {
  return reconcile(
    `versioning ${bucket}`,
    async () => {
      const current = await client.send(
        new GetBucketVersioningCommand({ Bucket: bucket }),
      );
      return current.Status === 'Enabled';
    },
    async () => {
      await client.send(
        new PutBucketVersioningCommand({
          Bucket: bucket,
          VersioningConfiguration: { Status: 'Enabled' },
        }),
      );
    },
  );
}

/**
 * Verifies the CORS allow-list BEHAVIOURALLY, by asking the server.
 *
 * MinIO does not implement `PutBucketCors` — cross-origin policy is a SERVER
 * setting (`MINIO_API_CORS_ALLOW_ORIGIN`), not bucket state — so there is
 * nothing here to apply. What there is, is something better than reading
 * configuration back: send a real request carrying an `Origin` header and see
 * what the server actually says.
 *
 * Two probes, because one proves nothing on its own:
 *   - an allowed origin MUST be reflected  → the app can load images
 *   - a hostile origin must NOT be         → the bucket is not a free CDN
 *
 * A server configured with `*` passes the first probe and fails the second,
 * which is exactly the misconfiguration worth catching and exactly the one a
 * config read would have reported as "set".
 */
async function ensureCors(bucket: string): Promise<boolean> {
  const allowed = corsOrigins[0];
  const hostile = 'https://not-vaghty.example';
  const probe = `${endpoint.replace(/\/+$/, '')}/${bucket}/cors-probe-does-not-exist`;

  async function allowOriginFor(origin: string): Promise<string | null> {
    const res = await fetch(probe, { headers: { Origin: origin } });
    return res.headers.get('access-control-allow-origin');
  }

  try {
    const [forAllowed, forHostile] = await Promise.all([
      allowOriginFor(allowed),
      allowOriginFor(hostile),
    ]);

    if (forHostile !== null) {
      console.error(
        `  cors ${bucket}: DRIFT — an arbitrary origin (${hostile}) is allowed ` +
          `(got "${forHostile}"). Set MINIO_API_CORS_ALLOW_ORIGIN to an exact ` +
          'list and restart minio. Never `*`.',
      );
      return true;
    }
    if (forAllowed === null) {
      console.error(
        `  cors ${bucket}: DRIFT — the app origin ${allowed} is NOT allowed. ` +
          'Set MINIO_API_CORS_ALLOW_ORIGIN on the minio service and restart it.',
      );
      return true;
    }
    console.log(
      `  cors ${bucket}: correct (${allowed} allowed, arbitrary origins refused)`,
    );
    return false;
  } catch (err) {
    console.error(`  cors ${bucket}: could not be probed — ${String(err)}`);
    return true;
  }
}

/**
 * 24-hour expiry on the quarantine bucket.
 *
 * The bucket does not do anything yet — the presigned-PUT write path is
 * post-MVP — but the rule ships with it, because a quarantine bucket without
 * an expiry rule is just an unbounded pile of unvalidated uploads, and the
 * moment to notice that is not after it has been filling for six months.
 */
async function ensureQuarantineLifecycle(bucket: string): Promise<boolean> {
  return reconcile(
    `lifecycle ${bucket}`,
    async () => {
      try {
        const current = await client.send(
          new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }),
        );
        return (
          current.Rules?.some(
            (rule) =>
              rule.Status === 'Enabled' && rule.Expiration?.Days === 1,
          ) ?? false
        );
      } catch {
        return false;
      }
    },
    async () => {
      await client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: bucket,
          LifecycleConfiguration: {
            Rules: [
              {
                ID: 'expire-unvalidated-uploads',
                Status: 'Enabled',
                Filter: { Prefix: '' },
                Expiration: { Days: 1 },
              },
            ],
          },
        }),
      );
    },
  );
}

async function main(): Promise<void> {
  console.log(`MinIO at ${endpoint}`);
  let drift = false;

  drift = (await ensureBucket(publicBucket)) || drift;
  drift = (await ensureBucket(privateBucket)) || drift;
  drift = (await ensureBucket(quarantineBucket)) || drift;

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

  // ── §17 hardening, re-asserted every run ────────────────────────────────
  for (const bucket of [publicBucket, privateBucket, quarantineBucket]) {
    drift = (await ensureEncryption(bucket)) || drift;
  }
  drift = (await ensureVersioning(privateBucket)) || drift;
  drift = (await ensureCors(publicBucket)) || drift;
  drift = (await ensureQuarantineLifecycle(quarantineBucket)) || drift;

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
