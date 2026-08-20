import { CreditsService } from './credits.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import { CreditEntryReason, CreditKind } from '../../common/enums';

function makeDeps(metered = true) {
  const em = { marker: 'em' };
  return {
    em,
    dataSource: {
      transaction: jest.fn((fn: (m: unknown) => Promise<unknown>) => fn(em)),
    },
    credits: {
      insertEntry: jest.fn().mockResolvedValue(true),
      credit: jest.fn().mockResolvedValue(undefined),
      tryDebit: jest.fn().mockResolvedValue(true),
      getBalance: jest.fn().mockResolvedValue(42),
    },
    config: { get: jest.fn().mockReturnValue(metered) },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): CreditsService {
  return new CreditsService(
    deps.dataSource as never,
    deps.credits as never,
    deps.config as never,
  );
}

const grantInput = {
  providerId: 'p1',
  kind: CreditKind.SMS,
  amount: 300,
  reason: CreditEntryReason.PLAN_GRANT,
  idempotencyKey: 'plan-sms:sub-1:2026-06-01',
};

describe('CreditsService.grant', () => {
  it('records the entry and moves the balance', async () => {
    const deps = makeDeps();
    await expect(makeService(deps).grant(grantInput)).resolves.toBe(true);
    expect(deps.credits.insertEntry).toHaveBeenCalledWith(
      expect.objectContaining({ deltaCredits: 300 }),
      deps.em,
    );
    expect(deps.credits.credit).toHaveBeenCalledWith(
      'p1',
      CreditKind.SMS,
      300,
      deps.em,
    );
  });

  it('is a no-op on a repeated key, so a retried renewal grants one month', async () => {
    const deps = makeDeps();
    deps.credits.insertEntry.mockResolvedValue(false);
    await expect(makeService(deps).grant(grantInput)).resolves.toBe(false);
    expect(deps.credits.credit).not.toHaveBeenCalled();
  });

  it('ignores a zero or negative grant rather than recording noise', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).grant({ ...grantInput, amount: 0 }),
    ).resolves.toBe(false);
    expect(deps.credits.insertEntry).not.toHaveBeenCalled();
  });

  it('grants even while metering is off, so balances accrue before launch', async () => {
    // Only *spending* is gated by the flag. A plan that granted nothing
    // until launch day would leave every existing subscriber at zero.
    const deps = makeDeps(false);
    await expect(makeService(deps).grant(grantInput)).resolves.toBe(true);
  });

  it('joins the caller’s transaction when given one', async () => {
    const deps = makeDeps();
    const outer = { outer: true };
    await makeService(deps).grant({ ...grantInput, em: outer as never });
    expect(deps.dataSource.transaction).not.toHaveBeenCalled();
    expect(deps.credits.credit).toHaveBeenCalledWith(
      'p1',
      CreditKind.SMS,
      300,
      outer,
    );
  });
});

const consumeInput = {
  providerId: 'p1',
  kind: CreditKind.SMS,
  amount: 1,
  idempotencyKey: 'sms:notification-1',
};

describe('CreditsService.consume', () => {
  it('records the spend and debits the balance', async () => {
    const deps = makeDeps();
    await makeService(deps).consume(consumeInput);
    expect(deps.credits.insertEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        deltaCredits: -1,
        reason: CreditEntryReason.CONSUMPTION,
      }),
      deps.em,
    );
    expect(deps.credits.tryDebit).toHaveBeenCalled();
  });

  it('blocks rather than billing when the provider has run out', async () => {
    // The revenue doc is explicit: overage blocks. A surprise invoice is how
    // a small salon learns to distrust a platform.
    const deps = makeDeps();
    deps.credits.tryDebit.mockResolvedValue(false);
    await expect(makeService(deps).consume(consumeInput)).rejects.toThrow(
      DomainException,
    );
  });

  it('charges nothing at all while the feature is off', async () => {
    // Metering sends before a single package has been sold would stop salons
    // messaging their own clients.
    const deps = makeDeps(false);
    await makeService(deps).consume(consumeInput);
    expect(deps.credits.insertEntry).not.toHaveBeenCalled();
    expect(deps.credits.tryDebit).not.toHaveBeenCalled();
  });

  it('does not charge twice for the same send', async () => {
    const deps = makeDeps();
    deps.credits.insertEntry.mockResolvedValue(false);
    await makeService(deps).consume(consumeInput);
    expect(deps.credits.tryDebit).not.toHaveBeenCalled();
  });

  it('ignores a zero-amount consumption', async () => {
    const deps = makeDeps();
    await makeService(deps).consume({ ...consumeInput, amount: 0 });
    expect(deps.credits.insertEntry).not.toHaveBeenCalled();
  });
});

describe('CreditsService.balance', () => {
  it('reads through to the repository', async () => {
    const deps = makeDeps();
    await expect(
      makeService(deps).balance('p1', CreditKind.VISIBILITY),
    ).resolves.toBe(42);
  });
});
