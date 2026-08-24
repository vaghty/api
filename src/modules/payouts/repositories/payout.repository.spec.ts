import { PayoutRepository } from './payout.repository';

interface ContextRow {
  provider_id: string;
  display_name: string;
  phone: string;
  balance_rial: string | null;
  has_account: boolean;
  verified: boolean;
}

function makeRepository(rows: ContextRow[]): {
  repository: PayoutRepository;
  query: jest.Mock;
} {
  const query = jest.fn().mockResolvedValue(rows);
  const repo = { manager: { query } };
  return { repository: new PayoutRepository(repo as never), query };
}

function row(overrides: Partial<ContextRow> = {}): ContextRow {
  return {
    provider_id: 'provider-a',
    display_name: 'آرایشگاه سارا',
    phone: '+989120000000',
    balance_rial: '250000',
    has_account: true,
    verified: true,
    ...overrides,
  };
}

/**
 * These cover the one decision in this repository that moves money: whether
 * the operator running the batch is told a provider may be paid.
 *
 * The precedence is the same one `EarningsService` applies to the provider's
 * own view, and it is asserted here rather than left implicit because the two
 * screens describing the same provider differently is the failure that costs
 * a support call — or a transfer that should not have been made.
 */
describe('PayoutRepository.findProviderContexts', () => {
  it('asks the database nothing when there are no providers', async () => {
    const { repository, query } = makeRepository([]);

    await expect(repository.findProviderContexts([])).resolves.toEqual(
      new Map(),
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('reads a whole batch in one query rather than one per row', async () => {
    const { repository, query } = makeRepository([
      row({ provider_id: 'provider-a' }),
      row({ provider_id: 'provider-b' }),
      row({ provider_id: 'provider-c' }),
    ]);

    const contexts = await repository.findProviderContexts([
      'provider-a',
      'provider-b',
      'provider-c',
    ]);

    expect(query).toHaveBeenCalledTimes(1);
    expect(contexts.size).toBe(3);
  });

  it('clears the block for a verified account with a positive balance', async () => {
    const { repository } = makeRepository([row()]);

    const context = await repository.findProviderContexts(['provider-a']);

    expect(context.get('provider-a')).toEqual({
      displayName: 'آرایشگاه سارا',
      phone: '+989120000000',
      walletBalanceRial: 250_000,
      blockedReason: null,
    });
  });

  it('blocks a negative wallet — money owed to the platform', async () => {
    const { repository } = makeRepository([row({ balance_rial: '-40000' })]);

    const context = await repository.findProviderContexts(['provider-a']);

    expect(context.get('provider-a')?.walletBalanceRial).toBe(-40_000);
    expect(context.get('provider-a')?.blockedReason).toBe('negative_balance');
  });

  it('reports the missing account before the negative balance', async () => {
    // Both are true. The account is the one the provider can act on, and it
    // is also the one that makes the transfer impossible rather than merely
    // unwise, so it is the reason an operator is shown.
    const { repository } = makeRepository([
      row({ has_account: false, verified: false, balance_rial: '-40000' }),
    ]);

    const context = await repository.findProviderContexts(['provider-a']);

    expect(context.get('provider-a')?.blockedReason).toBe('no_account');
  });

  it('distinguishes an unverified account from a missing one', async () => {
    const { repository } = makeRepository([
      row({ has_account: true, verified: false }),
    ]);

    const context = await repository.findProviderContexts(['provider-a']);

    expect(context.get('provider-a')?.blockedReason).toBe('account_unverified');
  });

  it('treats a provider with no wallet account as zero, not as in debt', async () => {
    // The ledger account is created on the first posting, so its absence
    // means nothing has settled yet — which is not a debt and must not read
    // as one.
    const { repository } = makeRepository([row({ balance_rial: null })]);

    const context = await repository.findProviderContexts(['provider-a']);

    expect(context.get('provider-a')?.walletBalanceRial).toBe(0);
    expect(context.get('provider-a')?.blockedReason).toBeNull();
  });
});
