import { LedgerService } from './ledger.service';
import { JournalEntry } from './journal-entry';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../common/enums';

/** Account id derived from identity so assertions can name accounts readably. */
function accountIdFor(kind: string, ownerId: string | null): string {
  return `acct:${kind}:${ownerId ?? ''}`;
}

function makeDeps() {
  const em = { marker: 'entity-manager' };
  const dataSource = {
    transaction: jest.fn((cb: (m: unknown) => unknown) => cb(em)),
  };
  // Explicit generics rather than inferred ones: without them the mocks'
  // `.mock.calls` tuples infer as `[]`, and the ordering/sign assertions
  // below could not read their arguments.
  type Identity = { kind: string; ownerType: string; ownerId: string | null };
  type PostingRow = {
    transactionId: string;
    accountId: string;
    amountRial: number;
  };

  const accountRepository = {
    getOrCreate: jest.fn<
      Promise<{ id: string; balanceRial: number }>,
      [Identity, unknown, unknown]
    >((identity) =>
      Promise.resolve({
        id: accountIdFor(identity.kind, identity.ownerId),
        balanceRial: 0,
      }),
    ),
    applyDelta: jest.fn<Promise<boolean>, [string, number, unknown]>(() =>
      Promise.resolve(true),
    ),
    findByIdentity: jest.fn<
      Promise<{ balanceRial: number } | null>,
      [Identity, unknown?]
    >(() => Promise.resolve(null)),
    listByOwner: jest.fn<Promise<unknown[]>, [string, string]>(() =>
      Promise.resolve([]),
    ),
    findBalanceDrift: jest.fn<
      Promise<Array<{ id: string; balanceRial: number; postedRial: number }>>,
      []
    >(() => Promise.resolve([])),
  };
  const transactionRepository = {
    insertIfAbsent: jest.fn<
      Promise<{ created: boolean; transaction: { id: string } }>,
      [unknown, unknown]
    >(() => Promise.resolve({ created: true, transaction: { id: 'txn-1' } })),
  };
  const postingRepository = {
    insertMany: jest.fn<Promise<unknown[]>, [PostingRow[], unknown]>(() =>
      Promise.resolve([]),
    ),
    sumAllPostings: jest.fn<Promise<number>, []>(() => Promise.resolve(0)),
    findUnbalancedTransactionIds: jest.fn<Promise<string[]>, []>(() =>
      Promise.resolve([]),
    ),
  };
  return {
    em,
    dataSource,
    accountRepository,
    transactionRepository,
    postingRepository,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): LedgerService {
  return new LedgerService(
    deps.dataSource as never,
    deps.accountRepository as never,
    deps.transactionRepository as never,
    deps.postingRepository as never,
  );
}

/** A booking capture: 2,650,000 in, split into escrow and the guarantee fee. */
function captureEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    kind: LedgerTransactionKind.BOOKING_CAPTURE,
    idempotencyKey: 'capture:payment-1',
    reservationId: 'res-1',
    paymentId: 'payment-1',
    legs: [
      {
        kind: LedgerAccountKind.CASH_VANDAR,
        ownerType: LedgerOwnerType.PLATFORM,
        ownerId: null,
        amountRial: 2_650_000,
      },
      {
        kind: LedgerAccountKind.ESCROW,
        ownerType: LedgerOwnerType.RESERVATION,
        ownerId: 'res-1',
        amountRial: -2_500_000,
      },
      {
        kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
        ownerType: LedgerOwnerType.PLATFORM,
        ownerId: null,
        amountRial: -150_000,
      },
    ],
    ...overrides,
  };
}

describe('LedgerService', () => {
  describe('post', () => {
    it('writes one posting per leg and reports the entry as created', async () => {
      const deps = makeDeps();
      const result = await makeService(deps).post(
        captureEntry(),
        deps.em as never,
      );

      expect(result.created).toBe(true);
      expect(deps.postingRepository.insertMany).toHaveBeenCalledTimes(1);

      const postings = deps.postingRepository.insertMany.mock.calls[0][0];
      expect(postings).toHaveLength(3);
      expect(postings.every((p) => p.transactionId === 'txn-1')).toBe(true);
    });

    it('applies the natural-balance sign per account type', async () => {
      const deps = makeDeps();
      await makeService(deps).post(captureEntry(), deps.em as never);

      const applied = new Map(
        deps.accountRepository.applyDelta.mock.calls.map((call) => [
          call[0],
          call[1],
        ]),
      );

      // Cash is debit-normal: a positive posting raises it as-is.
      expect(applied.get(accountIdFor('cash_vandar', null))).toBe(2_650_000);
      // Escrow and revenue are credit-normal: a negative posting RAISES them.
      expect(applied.get(accountIdFor('escrow', 'res-1'))).toBe(2_500_000);
      expect(applied.get(accountIdFor('revenue_guarantee_fee', null))).toBe(
        150_000,
      );
    });

    it('touches accounts in identity order so concurrent entries cannot deadlock', async () => {
      const deps = makeDeps();
      await makeService(deps).post(captureEntry(), deps.em as never);

      const order = deps.accountRepository.applyDelta.mock.calls.map(
        (call) => call[0],
      );
      expect(order).toEqual([...order].sort());
    });

    it('passes the caller’s EntityManager to every write', async () => {
      const deps = makeDeps();
      await makeService(deps).post(captureEntry(), deps.em as never);

      expect(deps.transactionRepository.insertIfAbsent).toHaveBeenCalledWith(
        expect.anything(),
        deps.em,
      );
      for (const call of deps.accountRepository.applyDelta.mock.calls) {
        expect(call[2]).toBe(deps.em);
      }
    });

    describe('idempotency', () => {
      it('does nothing at all when the key was already posted', async () => {
        const deps = makeDeps();
        deps.transactionRepository.insertIfAbsent.mockResolvedValue({
          created: false,
          transaction: { id: 'txn-existing' },
        });

        const result = await makeService(deps).post(
          captureEntry(),
          deps.em as never,
        );

        expect(result).toEqual({
          created: false,
          transaction: { id: 'txn-existing' },
        });
        // The whole guarantee: no second set of postings, no second balance move.
        expect(deps.postingRepository.insertMany).not.toHaveBeenCalled();
        expect(deps.accountRepository.applyDelta).not.toHaveBeenCalled();
        expect(deps.accountRepository.getOrCreate).not.toHaveBeenCalled();
      });

      it('is safe to replay: two posts move money once', async () => {
        const deps = makeDeps();
        const service = makeService(deps);

        await service.post(captureEntry(), deps.em as never);
        deps.transactionRepository.insertIfAbsent.mockResolvedValue({
          created: false,
          transaction: { id: 'txn-1' },
        });
        await service.post(captureEntry(), deps.em as never);

        expect(deps.postingRepository.insertMany).toHaveBeenCalledTimes(1);
        expect(deps.accountRepository.applyDelta).toHaveBeenCalledTimes(3);
      });
    });

    describe('validation', () => {
      it('refuses an unbalanced entry before writing anything', async () => {
        const deps = makeDeps();
        const bad = captureEntry({
          legs: [
            {
              kind: LedgerAccountKind.CASH_VANDAR,
              ownerType: LedgerOwnerType.PLATFORM,
              ownerId: null,
              amountRial: 2_650_000,
            },
            {
              kind: LedgerAccountKind.ESCROW,
              ownerType: LedgerOwnerType.RESERVATION,
              ownerId: 'res-1',
              amountRial: -2_500_000,
            },
          ],
        });

        await expect(
          makeService(deps).post(bad, deps.em as never),
        ).rejects.toMatchObject({ code: 'LEDGER_IMBALANCE' });
        expect(
          deps.transactionRepository.insertIfAbsent,
        ).not.toHaveBeenCalled();
      });

      it('refuses a single-leg entry', async () => {
        const deps = makeDeps();
        await expect(
          makeService(deps).post(
            captureEntry({
              legs: [
                {
                  kind: LedgerAccountKind.CASH_VANDAR,
                  ownerType: LedgerOwnerType.PLATFORM,
                  ownerId: null,
                  amountRial: 1_000,
                },
              ],
            }),
            deps.em as never,
          ),
        ).rejects.toMatchObject({ code: 'LEDGER_IMBALANCE' });
      });

      it('refuses an entry with no idempotency key', async () => {
        const deps = makeDeps();
        await expect(
          makeService(deps).post(
            captureEntry({ idempotencyKey: '' }),
            deps.em as never,
          ),
        ).rejects.toMatchObject({ code: 'LEDGER_IMBALANCE' });
      });
    });

    describe('overdraft protection', () => {
      it('rejects a debit that would push a guarded account negative', async () => {
        const deps = makeDeps();
        // The conditional UPDATE matched no rows: the guard fired.
        deps.accountRepository.applyDelta.mockResolvedValue(false);

        await expect(
          makeService(deps).post(
            captureEntry({
              kind: LedgerTransactionKind.WALLET_APPLIED_TO_BOOKING,
              idempotencyKey: 'wallet:res-9',
              legs: [
                {
                  kind: LedgerAccountKind.CLIENT_WALLET,
                  ownerType: LedgerOwnerType.CLIENT,
                  ownerId: 'client-1',
                  amountRial: 500_000,
                },
                {
                  kind: LedgerAccountKind.ESCROW,
                  ownerType: LedgerOwnerType.RESERVATION,
                  ownerId: 'res-9',
                  amountRial: -500_000,
                },
              ],
            }),
            deps.em as never,
          ),
        ).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' });
      });

      it('throws before postings are written, so nothing is half-applied', async () => {
        const deps = makeDeps();
        deps.accountRepository.applyDelta.mockResolvedValue(false);

        await expect(
          makeService(deps).post(captureEntry(), deps.em as never),
        ).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' });
        expect(deps.postingRepository.insertMany).not.toHaveBeenCalled();
      });
    });
  });

  describe('postStandalone', () => {
    it('opens its own transaction and posts inside it', async () => {
      const deps = makeDeps();
      const result = await makeService(deps).postStandalone(captureEntry());

      expect(deps.dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(result.created).toBe(true);
    });
  });

  describe('getBalance', () => {
    it('reports zero for an account that has never been used', async () => {
      const deps = makeDeps();
      const balance = await makeService(deps).getBalance({
        kind: LedgerAccountKind.CLIENT_WALLET,
        ownerType: LedgerOwnerType.CLIENT,
        ownerId: 'client-unknown',
      });
      expect(balance).toBe(0);
    });

    it('reports the stored natural balance when the account exists', async () => {
      const deps = makeDeps();
      deps.accountRepository.findByIdentity.mockResolvedValue({
        balanceRial: 250_000,
      });

      const balance = await makeService(deps).getWalletBalance(
        LedgerAccountKind.CLIENT_WALLET,
        'client-1',
      );
      expect(balance).toBe(250_000);
    });

    it('maps each wallet kind to its matching owner type', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await service.getWalletBalance(
        LedgerAccountKind.PROVIDER_WALLET,
        'prov-1',
      );
      expect(deps.accountRepository.findByIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ ownerType: LedgerOwnerType.PROVIDER }),
        undefined,
      );

      await service.getWalletBalance(
        LedgerAccountKind.CLIENT_WALLET,
        'client-1',
      );
      expect(deps.accountRepository.findByIdentity).toHaveBeenLastCalledWith(
        expect.objectContaining({ ownerType: LedgerOwnerType.CLIENT }),
        undefined,
      );
    });
  });

  describe('checkInvariants', () => {
    it('reports healthy when all three checks pass', async () => {
      const deps = makeDeps();
      const report = await makeService(deps).checkInvariants();

      expect(report).toMatchObject({
        globalPostingSumRial: 0,
        unbalancedTransactionIds: [],
        driftedAccounts: [],
        healthy: true,
      });
    });

    it('reports unhealthy when the global posting sum is non-zero', async () => {
      const deps = makeDeps();
      deps.postingRepository.sumAllPostings.mockResolvedValue(500);

      const report = await makeService(deps).checkInvariants();
      expect(report.healthy).toBe(false);
      expect(report.globalPostingSumRial).toBe(500);
    });

    it('reports unhealthy when an account balance has drifted from its postings', async () => {
      const deps = makeDeps();
      deps.accountRepository.findBalanceDrift.mockResolvedValue([
        { id: 'acct-1', balanceRial: 100, postedRial: 90 },
      ] as never);

      const report = await makeService(deps).checkInvariants();
      expect(report.healthy).toBe(false);
      expect(report.driftedAccounts).toHaveLength(1);
    });

    it('reports unhealthy when an entry does not balance', async () => {
      const deps = makeDeps();
      deps.postingRepository.findUnbalancedTransactionIds.mockResolvedValue([
        'txn-bad',
      ] as never);

      const report = await makeService(deps).checkInvariants();
      expect(report.healthy).toBe(false);
      expect(report.unbalancedTransactionIds).toEqual(['txn-bad']);
    });
  });
});
