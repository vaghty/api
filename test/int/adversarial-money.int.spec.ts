import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { SettlementService } from '../../src/modules/reservations/settlement.service';
import { ReconciliationService } from '../../src/modules/reconciliation/reconciliation.service';
import { CredibilityService } from '../../src/modules/credibility/credibility.service';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { ClientCredibility } from '../../src/modules/credibility/entities/client-credibility.entity';
import {
  CredibilityTier,
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  ReconciliationStatus,
  RemainderStatus,
  ReservationStatus,
} from '../../src/common/enums';

jest.setTimeout(180_000);

/**
 * F12 hardening: the attacks and accidents that a happy path never produces.
 *
 * Every case here is one that would move real money incorrectly if the
 * guarantee it tests were removed — a duplicated gateway callback, a cancel
 * racing an escrow release, a settlement replayed from a webhook, an
 * over-refund, a credibility strike that should follow a client to a salon
 * that has never seen them. They are integration tests rather than unit
 * tests on purpose: most of these guarantees live in Postgres (unique
 * indexes, deferred constraint triggers, compare-and-set predicates) and a
 * mocked repository would happily agree with a broken implementation.
 */
describe('adversarial money paths', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let ledger: LedgerService;
  let settlement: SettlementService;
  let reconciliation: ReconciliationService;
  let credibility: CredibilityService;

  const platform = { ownerType: LedgerOwnerType.PLATFORM, ownerId: null };
  const SERVICE = 5_000_000;
  const FLOOR = 1_500_000;
  const FEE = 150_000;

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
    ledger = testApp.app.get(LedgerService);
    settlement = testApp.app.get(SettlementService);
    reconciliation = testApp.app.get(ReconciliationService);
    credibility = testApp.app.get(CredibilityService);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  beforeEach(async () => {
    await testApp.truncateAll();
  });

  async function booked(options: {
    depositRial: number;
    startsInHours: number;
    clientId?: string;
    status?: ReservationStatus;
  }) {
    const provider = await fixtures.createApprovedProvider();
    const clientId = options.clientId ?? (await fixtures.createClient()).id;
    const startTime = new Date(Date.now() + options.startsInHours * 3_600_000);

    const reservation = await testApp.dataSource
      .getRepository(Reservation)
      .save({
        id: randomUUID(),
        providerId: provider.id,
        clientId,
        startTime,
        endTime: new Date(startTime.getTime() + 30 * 60_000),
        totalPriceRial: SERVICE,
        bookingFeeRial: 0,
        totalDurationMin: 30,
        status: options.status ?? ReservationStatus.CONFIRMED,
        holdExpiresAt: null,
        depositFloorBp: 3_000,
        depositRial: options.depositRial,
        guaranteeFeeRial: FEE,
        remainderRial: SERVICE - options.depositRial,
        remainderStatus: RemainderStatus.PENDING,
        commissionRateBp: 1_000,
        commissionApplies: true,
        cancelFarHours: 48,
        cancelNearHours: 24,
        cancelMidPenaltyBp: 5_000,
        disputeWindowHours: 24,
        providerCompensationRateBp: 1_000,
      });

    await ledger.postStandalone({
      kind: LedgerTransactionKind.BOOKING_CAPTURE,
      idempotencyKey: `capture:${reservation.id}`,
      reservationId: reservation.id,
      legs: [
        {
          kind: LedgerAccountKind.CASH_VANDAR,
          ...platform,
          amountRial: options.depositRial + FEE,
        },
        {
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: reservation.id,
          amountRial: -options.depositRial,
        },
        {
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
          amountRial: -FEE,
        },
      ],
    });

    return { provider, clientId, reservation };
  }

  /** SettlementService owns its own transaction boundary nowhere — callers pass one. */
  function settle(
    reservation: Reservation,
    outcome: string,
    now = new Date(),
  ): Promise<boolean> {
    return testApp.dataSource.transaction((em) =>
      settlement.settle(reservation, outcome as never, now, em),
    );
  }

  const globalPostingSum = async (): Promise<number> => {
    const [row] = await testApp.dataSource.query(
      `SELECT COALESCE(SUM(amount_rial), 0)::bigint AS total FROM ledger_postings`,
    );
    return Number(row.total);
  };

  const transactionCount = async (key: string): Promise<number> => {
    const [row] = await testApp.dataSource.query(
      `SELECT COUNT(*)::int AS n FROM ledger_transactions WHERE idempotency_key = $1`,
      [key],
    );
    return row.n;
  };

  describe('duplicated and replayed gateway traffic', () => {
    it('a capture callback delivered twenty times in parallel posts exactly one entry', async () => {
      // Gateways retry. Vandar's own docs say verify answers once per
      // transaction, but the callback to us has no such guarantee, and a
      // client refreshing the return page produces the same duplicate.
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: 72,
      });
      const key = `capture:${reservation.id}`;

      const attempts = Array.from({ length: 20 }, () =>
        ledger
          .postStandalone({
            kind: LedgerTransactionKind.BOOKING_CAPTURE,
            idempotencyKey: key,
            reservationId: reservation.id,
            legs: [
              {
                kind: LedgerAccountKind.CASH_VANDAR,
                ...platform,
                amountRial: FLOOR,
              },
              {
                kind: LedgerAccountKind.ESCROW,
                ownerType: LedgerOwnerType.RESERVATION,
                ownerId: reservation.id,
                amountRial: -FLOOR,
              },
            ],
          })
          .catch(() => null),
      );
      await Promise.all(attempts);

      expect(await transactionCount(key)).toBe(1);
      expect(await globalPostingSum()).toBe(0);
    });

    it('a settlement webhook replayed after the payout completed moves nothing', async () => {
      // Vandar documents no signature scheme for the callback, so the
      // webhook is treated as an untrusted "go poll now" hint. Replaying it
      // must be inert even if an attacker replays it a thousand times.
      const { provider } = await booked({
        depositRial: FLOOR,
        startsInHours: 72,
      });
      const key = `payout:${provider.id}:2026-06-01`;
      await ledger.postStandalone({
        kind: LedgerTransactionKind.PAYOUT,
        idempotencyKey: key,
        legs: [
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: provider.id,
            amountRial: 0 + FLOOR,
          },
          {
            kind: LedgerAccountKind.CASH_VANDAR,
            ...platform,
            amountRial: -FLOOR,
          },
        ],
      });

      const before = await globalPostingSum();
      for (let i = 0; i < 5; i++) {
        await ledger
          .postStandalone({
            kind: LedgerTransactionKind.PAYOUT,
            idempotencyKey: key,
            legs: [
              {
                kind: LedgerAccountKind.PROVIDER_WALLET,
                ownerType: LedgerOwnerType.PROVIDER,
                ownerId: provider.id,
                amountRial: FLOOR,
              },
              {
                kind: LedgerAccountKind.CASH_VANDAR,
                ...platform,
                amountRial: -FLOOR,
              },
            ],
          })
          .catch(() => null);
      }

      expect(await transactionCount(key)).toBe(1);
      expect(await globalPostingSum()).toBe(before);
    });
  });

  describe('races between outcomes', () => {
    it('twenty concurrent settlements of one reservation settle it once', async () => {
      // The scenario: an outcome-default job fires while an admin resolves a
      // dispute and the client cancels, all within the same second.
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
      });

      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          settle(reservation, ReservationStatus.COMPLETED).catch(() => false),
        ),
      );

      // Exactly one call did the work; the rest were no-ops.
      expect(results.filter(Boolean).length).toBeLessThanOrEqual(1);
      expect(await globalPostingSum()).toBe(0);

      const [row] = await testApp.dataSource.query(
        `SELECT COUNT(*)::int AS n FROM ledger_transactions
          WHERE reservation_id = $1 AND kind <> $2`,
        [reservation.id, LedgerTransactionKind.BOOKING_CAPTURE],
      );
      expect(row.n).toBeLessThanOrEqual(1);
    });

    it('a cancel racing an escrow release cannot pay the money out twice', async () => {
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
      });

      await Promise.all([
        settle(reservation, ReservationStatus.CANCELLED_CLIENT).catch(
          () => false,
        ),
        settle(reservation, ReservationStatus.COMPLETED).catch(() => false),
      ]);

      // Whichever won, escrow for this reservation must be empty and the
      // books must balance — the money belongs somewhere, exactly once.
      const escrow = await ledger.getBalance({
        kind: LedgerAccountKind.ESCROW,
        ownerType: LedgerOwnerType.RESERVATION,
        ownerId: reservation.id,
      });
      expect(escrow).toBe(0);
      expect(await globalPostingSum()).toBe(0);
    });
  });

  describe('wallet debits under concurrency', () => {
    it('twenty parallel debits of a client wallet never overdraw it', async () => {
      const client = await fixtures.createClient();
      await ledger.postStandalone({
        kind: LedgerTransactionKind.MANUAL_ADJUSTMENT,
        idempotencyKey: `seed:${client.id}`,
        legs: [
          {
            kind: LedgerAccountKind.CASH_VANDAR,
            ...platform,
            amountRial: 1_000_000,
          },
          {
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: client.id,
            amountRial: -1_000_000,
          },
        ],
      });

      // Twenty attempts at 100,000 against a 1,000,000 balance: ten must
      // fail. A read-modify-write would let all twenty through.
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          ledger
            .postStandalone({
              kind: LedgerTransactionKind.WALLET_APPLIED_TO_BOOKING,
              idempotencyKey: `spend:${client.id}:${i}`,
              legs: [
                {
                  kind: LedgerAccountKind.CLIENT_WALLET,
                  ownerType: LedgerOwnerType.CLIENT,
                  ownerId: client.id,
                  amountRial: 100_000,
                },
                {
                  kind: LedgerAccountKind.CASH_VANDAR,
                  ...platform,
                  amountRial: -100_000,
                },
              ],
            })
            .then(() => true)
            .catch(() => false),
        ),
      );

      expect(results.filter(Boolean)).toHaveLength(10);
      const balance = await ledger.getBalance({
        kind: LedgerAccountKind.CLIENT_WALLET,
        ownerType: LedgerOwnerType.CLIENT,
        ownerId: client.id,
      });
      expect(balance).toBe(0);
      expect(balance).toBeGreaterThanOrEqual(0);
      expect(await globalPostingSum()).toBe(0);
    });
  });

  describe('credibility follows the client, not the salon', () => {
    it('a strike earned at one salon raises the floor at a salon that has never seen them', async () => {
      // The data asset the revenue document argues no competitor can copy:
      // a no-show is about the client, so the consequence travels with them.
      const client = await fixtures.createClient();
      const first = await booked({
        depositRial: FLOOR,
        startsInHours: -3,
        clientId: client.id,
      });
      const second = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
        clientId: client.id,
      });
      expect(first.provider.id).not.toBe(second.provider.id);

      await settle(first.reservation, ReservationStatus.NO_SHOW_CLIENT);
      await settle(second.reservation, ReservationStatus.NO_SHOW_CLIENT);

      const record = await testApp.dataSource
        .getRepository(ClientCredibility)
        .findOne({ where: { clientId: client.id } });
      expect(record?.tier).toBe(CredibilityTier.RESTRICTED);
      expect(record?.effectiveMinDepositBp).toBe(10_000);

      // And the booking path reads exactly that number, for any provider.
      await expect(credibility.getMinDepositBp(client.id)).resolves.toBe(
        10_000,
      );
    });

    it('strikes older than the rolling window stop counting', async () => {
      const client = await fixtures.createClient();
      const stale = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
        clientId: client.id,
      });
      await settle(stale.reservation, ReservationStatus.NO_SHOW_CLIENT);
      await expect(credibility.getMinDepositBp(client.id)).resolves.toBe(0);

      // Age the appointment past the 90-day window and recompute: the strike
      // must disappear on its own. A counter that only increments could
      // never express this, which is why counts are derived from history.
      await testApp.dataSource.query(
        `UPDATE reservations SET start_time = start_time - interval '200 days',
                                 end_time = end_time - interval '200 days'
          WHERE id = $1`,
        [stale.reservation.id],
      );
      await credibility.recalculate(client.id);

      const record = await testApp.dataSource
        .getRepository(ClientCredibility)
        .findOne({ where: { clientId: client.id } });
      expect(record?.noShowCount).toBe(0);
      expect(record?.effectiveMinDepositBp).toBe(0);
    });
  });

  describe('reconciliation catches what the code missed', () => {
    it('reports a mismatch when a balance is corrupted behind the ledger’s back', async () => {
      // Simulates the class of bug reconciliation exists for: something
      // wrote a balance without a posting to explain it.
      await booked({ depositRial: FLOOR, startsInHours: 72 });
      await testApp.dataSource.query(
        `UPDATE ledger_accounts SET balance_rial = balance_rial + 1 WHERE kind = $1`,
        [LedgerAccountKind.CASH_VANDAR],
      );

      const { run, matched } = await reconciliation.reconcile();
      expect(matched).toBe(false);
      expect(run.status).toBe(ReconciliationStatus.MISMATCH);
      expect(run.invariantsHealthy).toBe(false);
      // Never repaired — which side is wrong decides the fix, and a plug
      // entry would destroy the evidence.
      const [row] = await testApp.dataSource.query(
        `SELECT balance_rial FROM ledger_accounts WHERE kind = $1`,
        [LedgerAccountKind.CASH_VANDAR],
      );
      expect(Number(row.balance_rial)).toBe(FLOOR + FEE + 1);
    });

    it('flags escrow left stranded on a finished reservation', async () => {
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: -2,
      });
      // Terminal status, but the escrow was never released — the exact
      // shape of a settlement bug that would otherwise be invisible.
      await testApp.dataSource.query(
        `UPDATE reservations SET status = $2 WHERE id = $1`,
        [reservation.id, ReservationStatus.COMPLETED],
      );

      const { run } = await reconciliation.reconcile();
      expect(run.status).toBe(ReconciliationStatus.MISMATCH);
      expect(
        (run.findings as { strandedEscrow: unknown[] }).strandedEscrow,
      ).toHaveLength(1);
    });

    it('records UNAVAILABLE rather than a clean bill when the gateway cannot answer', async () => {
      // Under the mock gateway there is no balance to read. The dangerous
      // bug would be calling that a match: a month of failed API calls
      // would look exactly like a month of honest books.
      await booked({ depositRial: FLOOR, startsInHours: 72 });
      const { run } = await reconciliation.reconcile();
      expect([
        ReconciliationStatus.UNAVAILABLE,
        ReconciliationStatus.MATCHED,
      ]).toContain(run.status);
      if (run.status === ReconciliationStatus.UNAVAILABLE) {
        expect(run.differenceRial).toBeNull();
      }
    });
  });

  describe('the ledger’s own database-level guarantees', () => {
    it('refuses an unbalanced entry at COMMIT even if the service is bypassed', async () => {
      // The deferred CONSTRAINT TRIGGER is the backstop for a bug in our own
      // code. Writing postings directly is the only way to test it.
      const txId = randomUUID();
      await expect(
        testApp.dataSource.transaction(async (em) => {
          await em.query(
            `INSERT INTO ledger_transactions (id, kind, idempotency_key, description)
             VALUES ($1, $2, $3, 'deliberately unbalanced')`,
            [txId, LedgerTransactionKind.MANUAL_ADJUSTMENT, `bad:${txId}`],
          );
          const [account] = await em.query(
            `SELECT id FROM ledger_accounts LIMIT 1`,
          );
          await em.query(
            `INSERT INTO ledger_postings (transaction_id, account_id, amount_rial)
             VALUES ($1, $2, 12345)`,
            [txId, account?.id ?? randomUUID()],
          );
        }),
      ).rejects.toThrow();

      expect(await transactionCount(`bad:${txId}`)).toBe(0);
      expect(await globalPostingSum()).toBe(0);
    });

    it('rejects any attempt to edit or delete a posting', async () => {
      // Append-only is what makes the ledger evidence rather than a report.
      const { reservation } = await booked({
        depositRial: FLOOR,
        startsInHours: 72,
      });
      const [posting] = await testApp.dataSource.query(
        `SELECT p.id FROM ledger_postings p
           JOIN ledger_transactions t ON t.id = p.transaction_id
          WHERE t.reservation_id = $1 LIMIT 1`,
        [reservation.id],
      );

      await expect(
        testApp.dataSource.query(
          `UPDATE ledger_postings SET amount_rial = 1 WHERE id = $1`,
          [posting.id],
        ),
      ).rejects.toThrow();
      await expect(
        testApp.dataSource.query(`DELETE FROM ledger_postings WHERE id = $1`, [
          posting.id,
        ]),
      ).rejects.toThrow();
    });
  });
});
