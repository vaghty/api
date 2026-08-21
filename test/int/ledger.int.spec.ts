import { randomUUID } from 'crypto';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { LedgerAccount } from '../../src/modules/ledger/entities/ledger-account.entity';
import { LedgerPosting } from '../../src/modules/ledger/entities/ledger-posting.entity';
import { JournalEntry } from '../../src/modules/ledger/journal-entry';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../src/common/enums';

jest.setTimeout(180_000);

/**
 * The ledger's guarantees are only worth anything if the DATABASE enforces
 * them, so every assertion here runs against real Postgres. The unit specs
 * prove the service reasons correctly; this proves the schema does not let a
 * bug through even when the service is bypassed entirely.
 *
 * Four properties, in order of how much money they protect:
 *   1. entries balance (deferred constraint trigger, checked at COMMIT)
 *   2. postings are immutable (append-only trigger)
 *   3. re-posting an idempotency key is a no-op, even from parallel callers
 *   4. a guarded account cannot be overdrawn, even under concurrent debits
 */
describe('ledger — database-enforced invariants', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let ledger: LedgerService;

  const platform = { ownerType: LedgerOwnerType.PLATFORM, ownerId: null };

  // owner_id is a uuid column, so fixtures must be real UUIDs rather than
  // readable labels. Named here so assertions stay legible.
  const RES_1 = randomUUID();
  const RES_2 = randomUUID();
  const CLIENT_1 = randomUUID();
  const PROV_1 = randomUUID();

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    ledger = testApp.app.get(LedgerService);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  beforeEach(async () => {
    await testApp.truncateAll();
  });

  /** A booking capture: cash in, split between escrow and the guarantee fee. */
  function captureEntry(
    reservationId: string,
    depositRial: number,
    feeRial: number,
    key = `capture:${reservationId}`,
  ): JournalEntry {
    return {
      kind: LedgerTransactionKind.BOOKING_CAPTURE,
      idempotencyKey: key,
      reservationId,
      legs: [
        {
          kind: LedgerAccountKind.CASH_VANDAR,
          ...platform,
          amountRial: depositRial + feeRial,
        },
        {
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: reservationId,
          amountRial: -depositRial,
        },
        {
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
          amountRial: -feeRial,
        },
      ],
    };
  }

  describe('balanced entries', () => {
    it('posts a balanced entry and moves every balance in the right direction', async () => {
      await ledger.postStandalone(captureEntry(RES_1, 2_500_000, 150_000));

      // Cash is debit-normal, escrow and revenue credit-normal — all three
      // read as positive natural balances.
      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(2_650_000);
      await expect(
        ledger.getBalance({
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: RES_1,
        }),
      ).resolves.toBe(2_500_000);
      await expect(
        ledger.getBalance({
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
        }),
      ).resolves.toBe(150_000);
    });

    it('keeps every invariant satisfied after a realistic sequence', async () => {
      await ledger.postStandalone(captureEntry(RES_1, 2_500_000, 150_000));
      await ledger.postStandalone(captureEntry(RES_2, 900_000, 27_000));
      await ledger.postStandalone({
        kind: LedgerTransactionKind.ESCROW_RELEASE,
        idempotencyKey: 'release:res-1',
        reservationId: RES_1,
        legs: [
          {
            kind: LedgerAccountKind.ESCROW,
            ownerType: LedgerOwnerType.RESERVATION,
            ownerId: RES_1,
            amountRial: 2_500_000,
          },
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: PROV_1,
            amountRial: -2_250_000,
          },
          {
            kind: LedgerAccountKind.REVENUE_COMMISSION,
            ...platform,
            amountRial: -250_000,
          },
        ],
      });

      const report = await ledger.checkInvariants();
      expect(report).toMatchObject({
        globalPostingSumRial: 0,
        unbalancedTransactionIds: [],
        driftedAccounts: [],
        healthy: true,
      });

      // Escrow fully drained; the provider holds their share.
      await expect(
        ledger.getBalance({
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: RES_1,
        }),
      ).resolves.toBe(0);
      await expect(
        ledger.getWalletBalance(LedgerAccountKind.PROVIDER_WALLET, PROV_1),
      ).resolves.toBe(2_250_000);
    });

    it('rejects an unbalanced entry at COMMIT even when the service guard is bypassed', async () => {
      // Write postings directly, defeating findJournalEntryProblem entirely.
      // The deferred trigger is the only thing standing here — which is the
      // point of it being in the database rather than in TypeScript.
      await expect(
        testApp.dataSource.transaction(async (em) => {
          const [txn] = (await em.query(
            `INSERT INTO ledger_transactions (kind, idempotency_key)
             VALUES ('booking_capture', 'hand-written-unbalanced') RETURNING id`,
          )) as Array<{ id: string }>;
          const [account] = (await em.query(
            `INSERT INTO ledger_accounts (kind, type, owner_type, owner_id)
             VALUES ('cash_vandar', 'asset', 'platform', NULL) RETURNING id`,
          )) as Array<{ id: string }>;
          const [other] = (await em.query(
            `INSERT INTO ledger_accounts (kind, type, owner_type, owner_id)
             VALUES ('escrow', 'liability', 'reservation', gen_random_uuid()) RETURNING id`,
          )) as Array<{ id: string }>;
          await em.query(
            `INSERT INTO ledger_postings (transaction_id, account_id, amount_rial)
             VALUES ($1, $2, 1000), ($1, $3, -900)`,
            [txn.id, account.id, other.id],
          );
        }),
      ).rejects.toThrow(/unbalanced/i);

      // The whole transaction rolled back, so nothing survives.
      await expect(
        testApp.dataSource.getRepository(LedgerPosting).count(),
      ).resolves.toBe(0);
    });

    it('rejects a single-leg entry at COMMIT', async () => {
      await expect(
        testApp.dataSource.transaction(async (em) => {
          const [txn] = (await em.query(
            `INSERT INTO ledger_transactions (kind, idempotency_key)
             VALUES ('manual_adjustment', 'hand-written-one-leg') RETURNING id`,
          )) as Array<{ id: string }>;
          const [account] = (await em.query(
            `INSERT INTO ledger_accounts (kind, type, owner_type, owner_id)
             VALUES ('cash_vandar', 'asset', 'platform', NULL) RETURNING id`,
          )) as Array<{ id: string }>;
          // Sums to zero on its own, but one leg is not double-entry.
          await em.query(
            `INSERT INTO ledger_postings (transaction_id, account_id, amount_rial)
             VALUES ($1, $2, 1000)`,
            [txn.id, account.id],
          );
        }),
      ).rejects.toThrow(/at least 2/i);
    });
  });

  describe('append-only postings', () => {
    it('refuses to update a posting', async () => {
      await ledger.postStandalone(captureEntry(RES_1, 1_000_000, 30_000));
      await expect(
        testApp.dataSource.query(`UPDATE ledger_postings SET amount_rial = 1`),
      ).rejects.toThrow(/append-only/i);
    });

    it('refuses to delete a posting', async () => {
      await ledger.postStandalone(captureEntry(RES_1, 1_000_000, 30_000));
      await expect(
        testApp.dataSource.query(`DELETE FROM ledger_postings`),
      ).rejects.toThrow(/append-only/i);
    });
  });

  describe('idempotency', () => {
    it('treats a replayed key as a no-op', async () => {
      const entry = captureEntry(RES_1, 2_500_000, 150_000);
      const first = await ledger.postStandalone(entry);
      const second = await ledger.postStandalone(entry);

      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.transaction.id).toBe(first.transaction.id);

      // Three legs total, not six — the money moved exactly once.
      await expect(
        testApp.dataSource.getRepository(LedgerPosting).count(),
      ).resolves.toBe(3);
      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(2_650_000);
    });

    it('posts once when twenty callers race on the same key', async () => {
      // The real shape of the risk: a gateway retrying its callback while a
      // BullMQ retry runs, and a user refreshing the page.
      const entry = captureEntry(RES_1, 500_000, 15_000);
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () => ledger.postStandalone(entry)),
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      expect(fulfilled).toHaveLength(20);

      await expect(
        testApp.dataSource.getRepository(LedgerPosting).count(),
      ).resolves.toBe(3);
      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(515_000);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });
  });

  describe('concurrency', () => {
    it('keeps a balance exact under fifty concurrent credits to one account', async () => {
      await Promise.all(
        Array.from({ length: 50 }, () =>
          ledger.postStandalone(captureEntry(randomUUID(), 100_000, 3_000)),
        ),
      );

      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(50 * 103_000);
      // Cached balance and posting sum agree — no lost update.
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('never overdraws a client wallet under concurrent debits', async () => {
      // Fund the wallet with exactly three bookings' worth.
      await ledger.postStandalone({
        kind: LedgerTransactionKind.PROVIDER_FAULT_REFUND,
        idempotencyKey: 'refund:seed',
        legs: [
          {
            kind: LedgerAccountKind.CASH_VANDAR,
            ...platform,
            amountRial: 300_000,
          },
          {
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: CLIENT_1,
            amountRial: -300_000,
          },
        ],
      });

      // Ten callers each try to spend 100,000. At most three can succeed.
      const attempts = await Promise.allSettled(
        Array.from({ length: 10 }, (_unused, index) =>
          ledger.postStandalone({
            kind: LedgerTransactionKind.WALLET_APPLIED_TO_BOOKING,
            idempotencyKey: `wallet-spend:${index}`,
            legs: [
              {
                kind: LedgerAccountKind.CLIENT_WALLET,
                ownerType: LedgerOwnerType.CLIENT,
                ownerId: CLIENT_1,
                amountRial: 100_000,
              },
              {
                kind: LedgerAccountKind.ESCROW,
                ownerType: LedgerOwnerType.RESERVATION,
                ownerId: randomUUID(),
                amountRial: -100_000,
              },
            ],
          }),
        ),
      );

      const succeeded = attempts.filter((r) => r.status === 'fulfilled').length;
      expect(succeeded).toBe(3);

      const balance = await ledger.getWalletBalance(
        LedgerAccountKind.CLIENT_WALLET,
        CLIENT_1,
      );
      expect(balance).toBe(0);
      expect(balance).toBeGreaterThanOrEqual(0);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('lets a provider wallet go negative, because a receivable is real', async () => {
      // Compensation charged to a provider who has not earned yet.
      await ledger.postStandalone({
        kind: LedgerTransactionKind.COMPENSATION,
        idempotencyKey: 'compensate:res-1',
        legs: [
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: PROV_1,
            amountRial: 500_000,
          },
          {
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: CLIENT_1,
            amountRial: -500_000,
          },
        ],
      });

      await expect(
        ledger.getWalletBalance(LedgerAccountKind.PROVIDER_WALLET, PROV_1),
      ).resolves.toBe(-500_000);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });
  });

  describe('account identity', () => {
    it('creates exactly one account per identity under concurrent first use', async () => {
      await Promise.all(
        Array.from({ length: 20 }, () =>
          ledger.postStandalone(captureEntry(randomUUID(), 50_000, 1_500)),
        ),
      );

      // One shared cash account and one shared revenue account, despite
      // twenty concurrent first-touches of each.
      const accounts = await testApp.dataSource
        .getRepository(LedgerAccount)
        .find();
      const cash = accounts.filter(
        (a) => a.kind === LedgerAccountKind.CASH_VANDAR,
      );
      const revenue = accounts.filter(
        (a) => a.kind === LedgerAccountKind.REVENUE_GUARANTEE_FEE,
      );
      expect(cash).toHaveLength(1);
      expect(revenue).toHaveLength(1);
    });

    it('refuses a duplicate platform singleton, NULL owner notwithstanding', async () => {
      await testApp.dataSource.query(
        `INSERT INTO ledger_accounts (kind, type, owner_type, owner_id)
         VALUES ('revenue_commission', 'revenue', 'platform', NULL)`,
      );
      // Without NULLS NOT DISTINCT this second insert would succeed and
      // quietly split commission revenue across two accounts.
      await expect(
        testApp.dataSource.query(
          `INSERT INTO ledger_accounts (kind, type, owner_type, owner_id)
           VALUES ('revenue_commission', 'revenue', 'platform', NULL)`,
        ),
      ).rejects.toThrow();
    });
  });
});
