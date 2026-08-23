import { AdminPaymentResponse } from './admin-payment.response';
import { Payment } from '../../payments/entities/payment.entity';
import {
  PaymentGateway,
  PaymentPurpose,
  PaymentStatus,
} from '../../../common/enums';

/**
 * `refundableRial` is the only computed field on this DTO, and it is the
 * ceiling the refund screen validates a typed amount against before an
 * operator confirms an irreversible outbound movement. Every branch of it is
 * pinned here, because the failure modes are silent: a ceiling that is too
 * high produces a REFUND_WINDOW_CLOSED after the confirmation, and a ceiling
 * that is too low blocks a refund the client is owed.
 */
function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'payment-1',
    reservationId: 'res-1',
    purpose: PaymentPurpose.DEPOSIT,
    gateway: PaymentGateway.VANDAR,
    amountRial: 1_000_000,
    status: PaymentStatus.SUCCEEDED,
    gatewayReference: 'A0000001',
    gatewayVerificationRef: '99',
    verifiedAt: new Date('2026-08-01T10:00:00Z'),
    createdAt: new Date('2026-08-01T09:00:00Z'),
    reservation: {
      clientId: 'client-1',
      startTime: new Date('2026-08-02T07:00:00Z'),
      client: { name: 'Ali', phone: '+989120000001' },
      provider: { displayName: 'Sara', username: 'sara' },
    },
    ...overrides,
  } as unknown as Payment;
}

describe('AdminPaymentResponse.refundableRial', () => {
  it('a clean succeeded payment is refundable in full', () => {
    expect(AdminPaymentResponse.fromEntity(makePayment(), 0)).toMatchObject({
      refundedRial: 0,
      refundableRial: 1_000_000,
    });
  });

  it('subtracts what has already gone back', () => {
    expect(
      AdminPaymentResponse.fromEntity(makePayment(), 700_000),
    ).toMatchObject({ refundedRial: 700_000, refundableRial: 300_000 });
  });

  it('a fully refunded payment offers nothing further', () => {
    expect(
      AdminPaymentResponse.fromEntity(makePayment(), 1_000_000).refundableRial,
    ).toBe(0);
  });

  it.each([
    PaymentStatus.PENDING,
    PaymentStatus.FAILED,
    PaymentStatus.REFUNDED,
  ])('%s is not refundable, despite a positive amount', (status) => {
    // The trap this pins: `amountRial - refunded` is 1,000,000 for a payment
    // that never landed. Offering that as refundable would invite an operator
    // to send back money the platform never received, and RefundService would
    // refuse it only AFTER the confirmation step had been passed.
    const response = AdminPaymentResponse.fromEntity(
      makePayment({ status }),
      0,
    );
    expect(response.amountRial).toBe(1_000_000);
    expect(response.refundableRial).toBe(0);
  });

  it('never goes negative if the refunded total somehow exceeds the capture', () => {
    expect(
      AdminPaymentResponse.fromEntity(makePayment(), 1_500_000).refundableRial,
    ).toBe(0);
  });

  it('carries the identity an operator searches by', () => {
    expect(AdminPaymentResponse.fromEntity(makePayment(), 0)).toMatchObject({
      clientName: 'Ali',
      clientPhone: '+989120000001',
      providerDisplayName: 'Sara',
      providerUsername: 'sara',
    });
  });
});
