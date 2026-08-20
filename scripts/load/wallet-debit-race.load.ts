/**
 * Load/concurrency script (F12 hardening): hammers one client wallet with
 * simultaneous debits against a REAL Postgres, each on its own connection.
 *
 * The Jest integration spec proves this guarantee against an in-process
 * app. This proves they survive a real network stack and a real connection
 * pool — which is where the interesting failures live. A pool that hands
 * two requests the same connection, or a driver that silently retries a
 * timed-out statement, would produce a double spend that no in-process test
 * could reproduce.
 *
 * The invariant under test is the one the whole ledger rests on: a wallet
 * whose account forbids negatives must NEVER go below zero, no matter how
 * many debits arrive at once, and the sum of all postings must stay exactly
 * zero throughout.
 *
 * Usage: `docker compose up -d` then, from backend/:
 *   yarn ts-node scripts/load/wallet-debit-race.load.ts
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { connect, seedClients } from './db';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://vaghty:vaghty@localhost:5432/vaghty';
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 40);
const SEEDED_RIAL = 1_000_000;
const DEBIT_RIAL = 100_000;
/** Exactly half the attempts can be funded; the rest must be refused. */
const EXPECTED_SUCCESSES = SEEDED_RIAL / DEBIT_RIAL;

/**
 * Posts a two-legged entry through raw SQL, mirroring what LedgerService
 * does — including the guarded debit. Deliberately does NOT import from
 * src/: these scripts stay standalone operational tooling, and re-stating
 * the guard here is also a second opinion on whether the guard is really
 * what makes this safe (if the script's copy is enough, the safety is in
 * the SQL, which is exactly the claim being tested).
 */
async function guardedDebit(
  db: Client,
  walletAccountId: string,
  cashAccountId: string,
  amountRial: number,
): Promise<boolean> {
  const client = db;
  await client.query('BEGIN');
  try {
    const txId = randomUUID();
    await client.query(
      `INSERT INTO ledger_transactions (id, kind, idempotency_key, description)
       VALUES ($1, 'wallet_applied_to_booking', $2, 'load: wallet debit race')`,
      [txId, `load-debit:${txId}`],
    );
    await client.query(
      `INSERT INTO ledger_postings (id, transaction_id, account_id, amount_rial)
       VALUES ($1, $2, $3, $4), ($5, $2, $6, $7)`,
      [
        randomUUID(),
        txId,
        walletAccountId,
        amountRial,
        randomUUID(),
        cashAccountId,
        -amountRial,
      ],
    );

    // The compare-and-set that makes this safe. A read-then-write here
    // would let every concurrent attempt through.
    const updated = await client.query(
      `UPDATE ledger_accounts
          SET balance_rial = balance_rial - $2
        WHERE id = $1 AND balance_rial >= $2
        RETURNING id`,
      [walletAccountId, amountRial],
    );
    if (updated.rowCount !== 1) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `UPDATE ledger_accounts SET balance_rial = balance_rial - $2 WHERE id = $1`,
      [cashAccountId, amountRial],
    );
    await client.query('COMMIT');
    return true;
  } catch {
    await client.query('ROLLBACK');
    return false;
  }
}

async function accountId(
  db: Client,
  kind: string,
  ownerType: string,
  ownerId: string | null,
  type: string,
  allowNegative: boolean,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO ledger_accounts (id, kind, owner_type, owner_id, type, balance_rial, allow_negative)
     VALUES ($1, $2, $3, $4, $5, 0, $6)
     ON CONFLICT DO NOTHING`,
    [id, kind, ownerType, ownerId, type, allowNegative],
  );
  const found = await db.query(
    `SELECT id FROM ledger_accounts
      WHERE kind = $1 AND owner_type = $2 AND owner_id IS NOT DISTINCT FROM $3`,
    [kind, ownerType, ownerId],
  );
  return found.rows[0].id as string;
}

async function main(): Promise<void> {
  const setup = await connect(DATABASE_URL);
  let walletId: string;
  let cashId: string;

  try {
    console.log(`Seeding one client wallet with ${SEEDED_RIAL} Rial ...`);
    const [client] = await seedClients(setup, 1);
    walletId = await accountId(
      setup,
      'client_wallet',
      'client',
      client.id,
      'liability',
      false,
    );
    cashId = await accountId(
      setup,
      'cash_vandar',
      'platform',
      null,
      'asset',
      false,
    );

    const seedTx = randomUUID();
    await setup.query(
      `INSERT INTO ledger_transactions (id, kind, idempotency_key, description)
       VALUES ($1, 'manual_adjustment', $2, 'load: seed wallet')`,
      [seedTx, `load-seed:${seedTx}`],
    );
    await setup.query(
      `INSERT INTO ledger_postings (id, transaction_id, account_id, amount_rial)
       VALUES ($1, $2, $3, $4), ($5, $2, $6, $7)`,
      [
        randomUUID(),
        seedTx,
        cashId,
        SEEDED_RIAL,
        randomUUID(),
        walletId,
        -SEEDED_RIAL,
      ],
    );
    await setup.query(
      `UPDATE ledger_accounts SET balance_rial = $2 WHERE id = $1`,
      [cashId, SEEDED_RIAL],
    );
    await setup.query(
      `UPDATE ledger_accounts SET balance_rial = $2 WHERE id = $1`,
      [walletId, SEEDED_RIAL],
    );
  } finally {
    await setup.end();
  }

  // One connection per attempt, so these are genuinely concurrent
  // transactions rather than serialised statements on a shared session.
  console.log(
    `Firing ${CONCURRENCY} concurrent debits of ${DEBIT_RIAL} Rial each ` +
      `against a ${SEEDED_RIAL} Rial balance ...`,
  );
  const connections = await Promise.all(
    Array.from({ length: CONCURRENCY }, () => connect(DATABASE_URL)),
  );

  let successes = 0;
  let refusals = 0;
  try {
    const outcomes = await Promise.all(
      connections.map((db) => guardedDebit(db, walletId, cashId, DEBIT_RIAL)),
    );
    successes = outcomes.filter(Boolean).length;
    refusals = outcomes.length - successes;
  } finally {
    await Promise.all(connections.map((db) => db.end()));
  }

  const verify = await connect(DATABASE_URL);
  let finalBalance: number;
  let postingSum: number;
  try {
    const balance = await verify.query(
      `SELECT balance_rial FROM ledger_accounts WHERE id = $1`,
      [walletId],
    );
    finalBalance = Number(balance.rows[0].balance_rial);
    const sum = await verify.query(
      `SELECT COALESCE(SUM(amount_rial), 0)::bigint AS total FROM ledger_postings`,
    );
    postingSum = Number(sum.rows[0].total);
  } finally {
    await verify.end();
  }

  console.log('--- Result ---');
  console.log(`  funded debits:       ${successes} (expected ${EXPECTED_SUCCESSES})`);
  console.log(`  refused debits:      ${refusals}`);
  console.log(`  final wallet balance:${finalBalance} Rial`);
  console.log(`  global posting sum:  ${postingSum} (must be 0)`);

  const pass =
    successes === EXPECTED_SUCCESSES &&
    finalBalance === 0 &&
    postingSum === 0;
  console.log(
    pass
      ? 'PASS: the wallet was spent exactly once over, never overdrawn, books balanced.'
      : 'FAIL: see counts above. A balance below zero or a non-zero posting sum is a money-correctness incident.',
  );
  process.exitCode = pass ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
