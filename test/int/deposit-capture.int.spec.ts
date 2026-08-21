import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import {
  startTestInfra,
  stopTestInfra,
  TestInfra,
} from '../support/containers';
import { createTestApp, TestApp } from '../support/test-app';
import { createFixtures, Fixtures } from '../support/fixtures';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { AttributionService } from '../../src/modules/attribution/attribution.service';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { LedgerAccountKind, LedgerOwnerType } from '../../src/common/enums';

jest.setTimeout(180_000);

/**
 * The deposit model, end to end against a real database: a client books, pays
 * a deposit of their choosing plus the guarantee fee, and the money lands in
 * the ledger as a balanced entry with the deposit held in escrow.
 *
 * These assert Rial amounts from the revenue document rather than round
 * numbers, because the whole point of the pivot is that those specific
 * figures come out right.
 */
describe('deposit booking and capture', () => {
  let infra: TestInfra;
  let testApp: TestApp;
  let fixtures: Fixtures;
  let ledger: LedgerService;
  let attribution: AttributionService;

  const platform = { ownerType: LedgerOwnerType.PLATFORM, ownerId: null };

  beforeAll(async () => {
    infra = await startTestInfra();
    testApp = await createTestApp(infra);
    fixtures = createFixtures(testApp.dataSource, testApp.app.get(JwtService));
    ledger = testApp.app.get(LedgerService);
    attribution = testApp.app.get(AttributionService);
  });

  afterAll(async () => {
    await testApp.close();
    await stopTestInfra(infra);
  });

  beforeEach(async () => {
    await testApp.truncateAll();
  });

  /** A 5,000,000 Rial service — the revenue doc's worked example. */
  async function bookable(depositFloorBp = 3_000) {
    const provider = await fixtures.createApprovedProvider();
    await fixtures.createFullWeekWorkingHours(provider.id);
    const service = await fixtures.createService(provider.id, {
      priceRial: 5_000_000,
      depositFloorBp,
    });
    const client = await fixtures.createClient();
    const token = fixtures.mintAccessToken({
      sub: client.id,
      role: 'client',
      phone: client.phone,
    });
    return { provider, service, client, token };
  }

  /** Next Tuesday at noon UTC — comfortably inside working hours and the horizon. */
  function futureSlot(): string {
    const when = new Date();
    when.setUTCDate(when.getUTCDate() + 7);
    when.setUTCHours(12, 0, 0, 0);
    return when.toISOString();
  }

  async function hold(
    token: string,
    providerUsername: string,
    serviceId: string,
    body: Record<string, unknown> = {},
  ) {
    return request(testApp.app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerUsername,
        serviceIds: [serviceId],
        startTime: futureSlot(),
        ...body,
      });
  }

  describe('the deposit band', () => {
    it('defaults to the floor when the client does not choose', async () => {
      const { provider, service, token } = await bookable();

      const res = await hold(token, provider.username, service.id);
      expect(res.status).toBe(201);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      // 30% of 5,000,000, plus 3% of the service price as the guarantee.
      expect(saved.depositRial).toBe(1_500_000);
      expect(saved.guaranteeFeeRial).toBe(150_000);
      expect(saved.remainderRial).toBe(3_500_000);
    });

    it('accepts a client paying above the floor, and charges the same fee', async () => {
      const { provider, service, token } = await bookable();

      const res = await hold(token, provider.username, service.id, {
        depositRial: 2_500_000,
      });
      expect(res.status).toBe(201);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.depositRial).toBe(2_500_000);
      expect(saved.remainderRial).toBe(2_500_000);
      // The fee follows the service price, not the deposit — paying more must
      // never cost more (docs/سند-مدل-درآمدی-Vaghty.md §2.2).
      expect(saved.guaranteeFeeRial).toBe(150_000);
    });

    it('accepts a client prepaying in full', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id, {
        depositRial: 5_000_000,
      });
      expect(res.status).toBe(201);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.remainderRial).toBe(0);
      expect(saved.remainderStatus).toBe('not_due');
    });

    it('rejects a deposit below the floor', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id, {
        depositRial: 1_499_999,
      });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('DEPOSIT_BELOW_FLOOR');
    });

    it('rejects prepaying more than the service costs', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id, {
        depositRial: 5_000_001,
      });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('DEPOSIT_ABOVE_TOTAL');
    });

    it("honours a provider's higher floor — a bridal package at 70%", async () => {
      const { provider, service, token } = await bookable(7_000);
      const res = await hold(token, provider.username, service.id);
      expect(res.status).toBe(201);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.depositFloorBp).toBe(7_000);
      expect(saved.depositRial).toBe(3_500_000);
    });
  });

  describe('the pricing snapshot', () => {
    it('freezes every rate the settlement rules will need', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      // Settlement must never re-read platform_settings; everything it needs
      // lives on the row.
      expect(saved.commissionRateBp).toBe(1_000);
      expect(saved.cancelFarHours).toBe(48);
      expect(saved.cancelNearHours).toBe(24);
      expect(saved.cancelMidPenaltyBp).toBe(5_000);
      expect(saved.disputeWindowHours).toBe(24);
      expect(saved.providerCompensationRateBp).toBe(1_000);
      expect(saved.settlementSettledAt).toBeNull();
    });

    it('stops writing the retired flat booking fee', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id);
      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.bookingFeeRial).toBe(0);
    });
  });

  describe('commission attribution', () => {
    it('charges a first booking that Vaghty sourced', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.commissionApplies).toBe(true);
    });

    it('waives commission on a booking that came through the deeplink', async () => {
      const { provider, service, token } = await bookable();
      const link = await attribution.createDeeplink(provider.id, 'instagram');

      const res = await hold(token, provider.username, service.id, {
        deeplinkToken: link.token,
      });
      expect(res.status).toBe(201);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.commissionApplies).toBe(false);
    });

    it("waives commission for a client already on the provider's roster", async () => {
      const { provider, service, client, token } = await bookable();
      await attribution.addKnownClients(provider.id, [{ phone: client.phone }]);

      const res = await hold(token, provider.username, service.id);
      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.commissionApplies).toBe(false);
    });

    it('still charges commission when the roster entry was added AFTER the booking', async () => {
      // The anti-abuse rule: back-filling numbers must not retroactively
      // waive commission on bookings already made.
      const { provider, service, client, token } = await bookable();
      const res = await hold(token, provider.username, service.id);

      await attribution.addKnownClients(provider.id, [{ phone: client.phone }]);

      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.commissionApplies).toBe(true);
    });

    it('records the attribution evidence alongside the decision', async () => {
      const { provider, service, token } = await bookable();
      const link = await attribution.createDeeplink(provider.id, 'cards');
      const res = await hold(token, provider.username, service.id, {
        deeplinkToken: link.token,
      });

      const rows = (await testApp.dataSource.query(
        `SELECT source, deeplink_id FROM booking_attributions WHERE reservation_id = $1`,
        [res.body.id],
      )) as Array<{ source: string; deeplink_id: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].source).toBe('deeplink');
      expect(rows[0].deeplink_id).toBe(link.id);
    });

    it('treats an unknown deeplink token as a direct booking rather than failing', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id, {
        deeplinkToken: 'not-a-real-token',
      });
      // The client still gets to book; the provider simply earns no exemption.
      expect(res.status).toBe(201);
      const saved = await testApp.dataSource
        .getRepository(Reservation)
        .findOneByOrFail({ id: res.body.id });
      expect(saved.commissionApplies).toBe(true);
    });
  });

  describe('capture posts to the ledger', () => {
    /** Drive the mock gateway all the way through confirm. */
    async function payFor(reservationId: string, token: string) {
      const confirm = await request(testApp.app.getHttpServer())
        .post(`/api/v1/reservations/${reservationId}/confirm`)
        .set('Authorization', `Bearer ${token}`)
        .send();
      expect(confirm.status).toBe(200);

      const url = new URL(confirm.body.redirectUrl);
      const callback = await request(testApp.app.getHttpServer())
        .get(`/api/v1/payments/callback/mock${url.search}`)
        .send();
      expect([200, 302]).toContain(callback.status);
    }

    it('records cash in, the deposit in escrow, and the fee as revenue', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id, {
        depositRial: 2_500_000,
      });
      await payFor(res.body.id, token);

      // 2,500,000 deposit + 150,000 fee.
      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(2_650_000);
      await expect(
        ledger.getBalance({
          kind: LedgerAccountKind.ESCROW,
          ownerType: LedgerOwnerType.RESERVATION,
          ownerId: res.body.id,
        }),
      ).resolves.toBe(2_500_000);
      await expect(
        ledger.getBalance({
          kind: LedgerAccountKind.REVENUE_GUARANTEE_FEE,
          ...platform,
        }),
      ).resolves.toBe(150_000);

      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });

    it('is idempotent under a duplicate gateway callback', async () => {
      const { provider, service, token } = await bookable();
      const res = await hold(token, provider.username, service.id);

      const confirm = await request(testApp.app.getHttpServer())
        .post(`/api/v1/reservations/${res.body.id}/confirm`)
        .set('Authorization', `Bearer ${token}`)
        .send();
      const url = new URL(confirm.body.redirectUrl);

      // Gateways really do re-call callbacks, and users refresh.
      await request(testApp.app.getHttpServer())
        .get(`/api/v1/payments/callback/mock${url.search}`)
        .send();
      await request(testApp.app.getHttpServer())
        .get(`/api/v1/payments/callback/mock${url.search}`)
        .send();

      // 1,500,000 floor + 150,000 fee, counted once.
      await expect(
        ledger.getBalance({ kind: LedgerAccountKind.CASH_VANDAR, ...platform }),
      ).resolves.toBe(1_650_000);
      await expect(ledger.checkInvariants()).resolves.toMatchObject({
        healthy: true,
      });
    });
  });
});
