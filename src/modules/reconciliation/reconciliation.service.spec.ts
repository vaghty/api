import { ReconciliationService } from './reconciliation.service';
import { ReconciliationStatus } from '../../common/enums';

function makeDeps() {
  const stored: Record<string, unknown> = {
    id: 'run-1',
    runDate: '2026-06-01',
    status: ReconciliationStatus.PENDING,
  };
  return {
    stored,
    runs: {
      findByDate: jest.fn().mockResolvedValue(null),
      insert: jest.fn().mockResolvedValue(stored),
      update: jest.fn().mockResolvedValue(undefined),
      findLastMatched: jest.fn().mockResolvedValue(null),
      listRecent: jest.fn().mockResolvedValue([]),
    },
    ledger: {
      checkInvariants: jest.fn().mockResolvedValue({
        globalPostingSumRial: 0,
        unbalancedTransactionIds: [],
        driftedAccounts: [],
        healthy: true,
      }),
    },
    finance: {
      liabilities: jest.fn().mockResolvedValue({
        escrowOutstandingRial: 4_000_000,
        clientLiabilityRial: 1_000_000,
        providerLiabilityRial: 2_000_000,
        providerDebitRial: 0,
        cashVandarRial: 7_000_000,
      }),
      findStrandedEscrow: jest.fn().mockResolvedValue([]),
    },
    gateway: {
      balance: jest
        .fn()
        .mockResolvedValue({ totalRial: 7_000_000, availableRial: 7_000_000 }),
    },
  };
}

function makeService(
  deps: ReturnType<typeof makeDeps>,
  gateway: unknown = deps.gateway,
): ReconciliationService {
  return new ReconciliationService(
    deps.runs as never,
    deps.ledger as never,
    deps.finance as never,
    gateway as never,
  );
}

const NOW = new Date('2026-06-01T20:00:00Z');

describe('ReconciliationService.reconcile', () => {
  it('matches when the gateway balance equals the ledger cash account', async () => {
    const deps = makeDeps();
    const { matched } = await makeService(deps).reconcile(NOW);

    expect(matched).toBe(true);
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        status: ReconciliationStatus.MATCHED,
        differenceRial: 0,
      }),
    );
  });

  it('dates the run in Tehran, not UTC', async () => {
    // Iran runs at a fixed UTC+3:30, so 21:00 UTC is already the 2nd there.
    // Dating it 2026-06-01 would collide with that day's existing run and
    // leave the 2nd with none.
    const deps = makeDeps();
    await makeService(deps).reconcile(new Date('2026-06-01T21:00:00Z'));
    expect(deps.runs.insert).toHaveBeenCalledWith(
      expect.objectContaining({ runDate: '2026-06-02' }),
    );
  });

  it('flags a mismatch on a single Rial of drift', async () => {
    // No tolerance by design: every amount here is an integer Rial, so a
    // one-Rial gap is a bug, and a threshold would hide its small version.
    const deps = makeDeps();
    deps.gateway.balance.mockResolvedValue({
      totalRial: 6_999_999,
      availableRial: 6_999_999,
    });
    const { matched } = await makeService(deps).reconcile(NOW);

    expect(matched).toBe(false);
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        status: ReconciliationStatus.MISMATCH,
        differenceRial: -1,
      }),
    );
  });

  it('reports UNAVAILABLE, not MATCHED, when the gateway cannot answer', async () => {
    // The dangerous version of this bug is treating "no answer" as "zero
    // difference" — a month of failed API calls would look like clean books.
    const deps = makeDeps();
    deps.gateway.balance.mockResolvedValue(null);
    const { run } = await makeService(deps).reconcile(NOW);
    expect(run.status).toBeDefined();
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        status: ReconciliationStatus.UNAVAILABLE,
        differenceRial: null,
      }),
    );
  });

  it('survives a throwing gateway and still checks its own invariants', async () => {
    const deps = makeDeps();
    deps.gateway.balance.mockRejectedValue(new Error('connect ETIMEDOUT'));
    await makeService(deps).reconcile(NOW);

    expect(deps.ledger.checkInvariants).toHaveBeenCalled();
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ status: ReconciliationStatus.UNAVAILABLE }),
    );
  });

  it('runs the internal sweep with no gateway bound at all', async () => {
    const deps = makeDeps();
    await makeService(deps, null).reconcile(NOW);
    expect(deps.ledger.checkInvariants).toHaveBeenCalled();
  });

  it('is a mismatch when our own invariants fail, even if the cash agrees', async () => {
    const deps = makeDeps();
    deps.ledger.checkInvariants.mockResolvedValue({
      globalPostingSumRial: 5_000,
      unbalancedTransactionIds: ['tx-1'],
      driftedAccounts: [],
      healthy: false,
    });
    const { matched } = await makeService(deps).reconcile(NOW);

    expect(matched).toBe(false);
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        status: ReconciliationStatus.MISMATCH,
        invariantsHealthy: false,
      }),
    );
  });

  it('is a mismatch when escrow is stranded on a finished reservation', async () => {
    const deps = makeDeps();
    deps.finance.findStrandedEscrow.mockResolvedValue([
      { reservationId: 'res-1', balanceRial: 900_000, status: 'completed' },
    ]);
    const { matched } = await makeService(deps).reconcile(NOW);
    expect(matched).toBe(false);
  });

  it('records the findings rather than repairing anything', async () => {
    const deps = makeDeps();
    deps.ledger.checkInvariants.mockResolvedValue({
      globalPostingSumRial: 5_000,
      unbalancedTransactionIds: ['tx-1'],
      driftedAccounts: [{ id: 'acc-1', balanceRial: 1, postedRial: 2 }],
      healthy: false,
    });
    await makeService(deps).reconcile(NOW);

    const [, update] = deps.runs.update.mock.calls[0] as [
      string,
      { findings: Record<string, unknown> },
    ];
    const findings = update.findings;
    expect(findings).toMatchObject({
      globalPostingSumRial: 5_000,
      unbalancedTransactionIds: ['tx-1'],
      driftedAccounts: [{ id: 'acc-1' }],
    });
  });

  it('reuses the existing row when a day is reconciled twice', async () => {
    const deps = makeDeps();
    deps.runs.findByDate.mockResolvedValue(deps.stored);
    await makeService(deps).reconcile(NOW);
    expect(deps.runs.insert).not.toHaveBeenCalled();
    expect(deps.runs.update).toHaveBeenCalledWith('run-1', expect.anything());
  });

  it('snapshots the liabilities alongside the verdict', async () => {
    const deps = makeDeps();
    await makeService(deps).reconcile(NOW);
    expect(deps.runs.update).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        escrowOutstandingRial: 4_000_000,
        clientLiabilityRial: 1_000_000,
        providerLiabilityRial: 2_000_000,
      }),
    );
  });
});

describe('ReconciliationService.lastMatched', () => {
  it('is null when the books have never been proven to agree', async () => {
    const deps = makeDeps();
    await expect(makeService(deps).lastMatched()).resolves.toBeNull();
  });

  it('reports the age of the last clean run in hours', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-03T00:00:00Z'));
    const deps = makeDeps();
    deps.runs.findLastMatched.mockResolvedValue({
      runDate: '2026-06-01',
      completedAt: new Date('2026-06-01T00:00:00Z'),
      createdAt: new Date('2026-06-01T00:00:00Z'),
    });
    await expect(makeService(deps).lastMatched()).resolves.toEqual({
      runDate: '2026-06-01',
      ageHours: 48,
    });
    jest.useRealTimers();
  });

  it('falls back to createdAt for a row that never completed', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-02T00:00:00Z'));
    const deps = makeDeps();
    deps.runs.findLastMatched.mockResolvedValue({
      runDate: '2026-06-01',
      completedAt: null,
      createdAt: new Date('2026-06-01T00:00:00Z'),
    });
    await expect(makeService(deps).lastMatched()).resolves.toEqual({
      runDate: '2026-06-01',
      ageHours: 24,
    });
    jest.useRealTimers();
  });
});
