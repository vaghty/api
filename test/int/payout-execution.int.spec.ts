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
import { PayoutExecutionService } from '../../src/modules/payouts/payout-execution.service';
import { SettlementReconcilerService } from '../../src/modules/payouts/settlement-reconciler.service';
import { ProviderPayoutAccountRepository } from '../../src/modules/payouts/repositories/provider-payout-account.repository';
import { VandarSettlementRepository } from '../../src/modules/payouts/repositories/vandar-settlement.repository';
import { PAYOUT_GATEWAY } from '../../src/common/interfaces/payout.port';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  VandarSettlementStatus,
} from '../../src/common/enums';

jest.setTimeout(180_000);

/**
 * Paying a provider, end to end against a real database with a stubbed
 * gateway.
 *
 * The gateway is stubbed rather than mocked away: these tests are about what
 * OUR side does with each answer Vandar can give — accepted, rejected,
 * returned by the bank — and the most important of those is the one where
 * the money comes back.
 */
describe('payout execution', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let ledger: LedgerService;
  let payouts: PayoutExecutionService;
  let reconciler: SettlementReconcilerService;
  let accounts: ProviderPayoutAccountRepository;
  let settlements: VandarSettlementRepository;

  const platform = { ownerType: LedgerOwnerType.PLATFORM, ownerId: null };
  const IBAN = 'IR260620000000203443585001';

  /** A controllable stand-in for Vandar. */
  const gateway = {
    submit: jest.fn(),
    inquire: jest.fn(),
    cancel: jest.fn(),
    bankHealth: jest.fn(),
    verifyIban: jest.fn(),
  };

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra, {
      overrideProviders: [{ token: PAYOUT_GATEWAY, useValue: gateway }],
    });
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
    ledger = testApp.app.get(LedgerService);
    payouts = testApp.app.get(PayoutExecutionService);
    reconciler = testApp.app.get(SettlementReconcilerService);
    accounts = testApp.app.get(ProviderPayoutAccountRepository);
    settlements = testApp.app.get(VandarSettlementRepository);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  beforeEach(async () => {
    await testApp.truncateAll();
    jest.clearAllMocks();
    gateway.submit.mockResolvedValue({
      status: 'accepted',
      snapshot: {
        trackId: 'x',
        gatewayId: 'stl-1',
        state: 'pending',
        amountRial: 0,
        wageRial: 0,
        receiptUrl: null,
      },
    });
  });

  const providerBalance = (id: string) =>
    ledger.getWalletBalance(LedgerAccountKind.PROVIDER_WALLET, id);
  const cash = () =>
    ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform });

  /** Cash the platform is holding for other reasons — escrow, earned fees. */
  async function fundPlatformCash(amountRial: number) {
    await ledger.postStandalone({
      kind: LedgerTransactionKind.BOOKING_CAPTURE,
      idempotencyKey: `float:${randomUUID()}`,
      legs: [
        { kind: LedgerAccountKind.CASH_VANDAR, ...platform, amountRial },
        {
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
          amountRial: -amountRial,
        },
      ],
    });
  }

  /** Give a provider an earned balance, the way a settled booking would. */
  async function owed(amountRial: number, verified = true) {
    const provider = await fixtures.createApprovedProvider();
    await ledger.postStandalone({
      kind: LedgerTransactionKind.ESCROW_RELEASE,
      idempotencyKey: `seed:${randomUUID()}`,
      legs: [
        { kind: LedgerAccountKind.CASH_VANDAR, ...platform, amountRial },
        {
          kind: LedgerAccountKind.PROVIDER_WALLET,
          ownerType: LedgerOwnerType.PROVIDER,
          ownerId: provider.id,
          amountRial: -amountRial,
        },
      ],
    });
    const account = await accounts.upsert(provider.id, { iban: IBAN });
    if (verified) {
      await accounts.markVerified(account.id, {
        ownerName: 'Sara Ahmadi',
        bankName: 'Bank Mellat',
      });
    }
    return provider;
  }

  describe('who gets paid', () => {
    it('drains a verified provider’s balance and submits it to the gateway', async () => {
      const provider = await owed(2_000_000);

      const result = await payouts.runPayouts();

      expect(result.submitted).toBe(1);
      // The wallet is emptied at the moment the payout is committed, not
      // when the bank confirms — the money is no longer theirs to spend.
      await expect(providerBalance(provider.id)).resolves.toBe(0);
      await expect(cash()).resolves.toBe(0);

      expect(gateway.submit).toHaveBeenCalledWith(
        expect.objectContaining({ amountRial: 2_000_000, iban: IBAN }),
      );
    });

    it('refuses to pay an unverified account', async () => {
      // An IBAN typo sends real money to a stranger, irreversibly.
      const provider = await owed(2_000_000, false);

      const result = await payouts.runPayouts();

      expect(result.submitted).toBe(0);
      expect(result.skipped[0]).toMatchObject({
        providerId: provider.id,
        reason: 'payout account not verified',
      });
      await expect(providerBalance(provider.id)).resolves.toBe(2_000_000);
      expect(gateway.submit).not.toHaveBeenCalled();
    });

    it('skips a provider with no account at all', async () => {
      const provider = await fixtures.createApprovedProvider();
      await ledger.postStandalone({
        kind: LedgerTransactionKind.ESCROW_RELEASE,
        idempotencyKey: `seed:${randomUUID()}`,
        legs: [
          {
            kind: LedgerAccountKind.CASH_VANDAR,
            ...platform,
            amountRial: 500_000,
          },
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: provider.id,
            amountRial: -500_000,
          },
        ],
      });

      const result = await payouts.runPayouts();
      expect(result.skipped[0]).toMatchObject({ reason: 'no payout account' });
    });

    it('never pays a provider whose balance is negative', async () => {
      // A compensation charge left them owing us; paying out would deepen it.
      const provider = await fixtures.createApprovedProvider();
      const client = await fixtures.createClient();
      await ledger.postStandalone({
        kind: LedgerTransactionKind.COMPENSATION,
        idempotencyKey: `seed:${randomUUID()}`,
        legs: [
          {
            kind: LedgerAccountKind.PROVIDER_WALLET,
            ownerType: LedgerOwnerType.PROVIDER,
            ownerId: provider.id,
            amountRial: 300_000,
          },
          {
            // Compensation moves between two liabilities; no cash leaves the
            // platform, which is exactly why a provider can go negative
            // while cash cannot.
            kind: LedgerAccountKind.CLIENT_WALLET,
            ownerType: LedgerOwnerType.CLIENT,
            ownerId: client.id,
            amountRial: -300_000,
          },
        ],
      });

      const result = await payouts.runPayouts();

      expect(result.considered).toBe(0);
      expect(gateway.submit).not.toHaveBeenCalled();
      await expect(providerBalance(provider.id)).resolves.toBe(-300_000);
    });

    it('is safe to run twice — a drained wallet is simply not seen again', async () => {
      const provider = await owed(2_000_000);

      await payouts.runPayouts();
      const second = await payouts.runPayouts();

      expect(second.considered).toBe(0);
      expect(gateway.submit).toHaveBeenCalledTimes(1);
      await expect(providerBalance(provider.id)).resolves.toBe(0);
    });

    it('sends our payout id as the gateway idempotency key', async () => {
      await owed(1_000_000);
      await payouts.runPayouts();

      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };
      const mirror = await settlements.findByTrackId(submitted.trackId);
      expect(mirror?.payoutId).toBe(submitted.trackId);
    });
  });

  describe('what the bank says', () => {
    it('records the fee and marks the payout paid when the transfer completes', async () => {
      await owed(2_000_000);
      // The platform holds other money — deposits in escrow, earned fees.
      // Without it the wage would overdraw cash, which the ledger correctly
      // refuses: you cannot pay a fee out of an account with nothing in it.
      await fundPlatformCash(1_000_000);
      await payouts.runPayouts();
      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };

      gateway.inquire.mockResolvedValue({
        trackId: submitted.trackId,
        gatewayId: 'stl-1',
        state: 'done',
        amountRial: 2_000_000,
        wageRial: 6_600,
        receiptUrl: 'https://vand.ar/abc',
      });

      const result = await reconciler.pollPending();

      expect(result.resolved).toBe(1);
      const mirror = await settlements.findByTrackId(submitted.trackId);
      expect(mirror?.status).toBe(VandarSettlementStatus.DONE);
      // Cash falls by the gateway's fee on top of the transfer itself.
      await expect(cash()).resolves.toBe(1_000_000 - 6_600);
    });

    it('re-credits the provider when the bank RETURNS the transfer', async () => {
      // The money never left, so the provider is still owed it. Leaving the
      // balance at zero would quietly strand their earnings.
      const provider = await owed(2_000_000);
      await payouts.runPayouts();
      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };
      await expect(providerBalance(provider.id)).resolves.toBe(0);

      gateway.inquire.mockResolvedValue({
        trackId: submitted.trackId,
        gatewayId: 'stl-1',
        state: 'returned',
        amountRial: 2_000_000,
        wageRial: 0,
        receiptUrl: null,
      });
      await reconciler.pollPending();

      await expect(providerBalance(provider.id)).resolves.toBe(2_000_000);
      await expect(cash()).resolves.toBe(2_000_000);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('a returned payout is picked up again by the next run', async () => {
      const provider = await owed(2_000_000);
      await payouts.runPayouts();
      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };
      gateway.inquire.mockResolvedValue({
        trackId: submitted.trackId,
        gatewayId: 'stl-1',
        state: 'returned',
        amountRial: 2_000_000,
        wageRial: 0,
        receiptUrl: null,
      });
      await reconciler.pollPending();

      const retry = await payouts.runPayouts();
      expect(retry.submitted).toBe(1);
      await expect(providerBalance(provider.id)).resolves.toBe(0);
    });

    it('reconciles a terminal settlement only once', async () => {
      await owed(2_000_000);
      await payouts.runPayouts();
      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };
      gateway.inquire.mockResolvedValue({
        trackId: submitted.trackId,
        gatewayId: 'stl-1',
        state: 'returned',
        amountRial: 2_000_000,
        wageRial: 0,
        receiptUrl: null,
      });

      await reconciler.pollPending();
      const mirror = await settlements.findByTrackId(submitted.trackId);
      await reconciler.applyOutcome(mirror!);

      // A second reversal would invent 2,000,000 Rial out of nothing.
      await expect(cash()).resolves.toBe(2_000_000);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('leaves a rejected submission pending for the poller rather than losing it', async () => {
      const provider = await owed(2_000_000);
      gateway.submit.mockResolvedValue({
        status: 'rejected',
        transient: false,
        code: 'not_enough_resource',
        reason: 'insufficient balance',
      });

      await payouts.runPayouts();

      // The wallet is still drained and the mirror still exists: the truth
      // about this transfer comes from Vandar, not from one response.
      const mirrors = await settlements.findAwaitingPoll(10);
      expect(mirrors).toHaveLength(1);
      await expect(providerBalance(provider.id)).resolves.toBe(0);
    });
  });

  describe('ledger integrity', () => {
    it('stays balanced across pay, return, and pay again', async () => {
      const provider = await owed(2_000_000);
      await payouts.runPayouts();
      const submitted = gateway.submit.mock.calls[0][0] as { trackId: string };
      gateway.inquire.mockResolvedValue({
        trackId: submitted.trackId,
        gatewayId: 'stl-1',
        state: 'returned',
        amountRial: 2_000_000,
        wageRial: 0,
        receiptUrl: null,
      });
      await reconciler.pollPending();
      await payouts.runPayouts();

      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        globalPostingSumRial: 0,
        unbalancedTransactionIds: [],
        driftedAccounts: [],
        healthy: true,
      });
      await expect(providerBalance(provider.id)).resolves.toBe(0);
    });
  });
});
