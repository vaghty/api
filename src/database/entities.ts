import { Client } from '../modules/clients/entities/client.entity';
import { Provider } from '../modules/providers/entities/provider.entity';
import { ProviderPhoto } from '../modules/providers/entities/provider-photo.entity';
import { Service } from '../modules/providers/entities/service.entity';
import { WorkingHours } from '../modules/providers/entities/working-hours.entity';
import { Exception } from '../modules/providers/entities/exception.entity';
import { Reservation } from '../modules/reservations/entities/reservation.entity';
import { ReservationLineItem } from '../modules/reservations/entities/reservation-line-item.entity';
import { Dispute } from '../modules/reservations/entities/dispute.entity';
import { Payment } from '../modules/payments/entities/payment.entity';
import { Payout } from '../modules/payouts/entities/payout.entity';
import { PayoutLineItem } from '../modules/payouts/entities/payout-line-item.entity';
import { Notification } from '../modules/notifications/entities/notification.entity';
import { OtpCode } from '../modules/auth/entities/otp-code.entity';
import { RefreshToken } from '../modules/auth/entities/refresh-token.entity';
import { Admin } from '../modules/admin/entities/admin.entity';
import { PlatformSetting } from '../modules/platform-settings/entities/platform-setting.entity';
import { LedgerAccount } from '../modules/ledger/entities/ledger-account.entity';
import { LedgerTransaction } from '../modules/ledger/entities/ledger-transaction.entity';
import { LedgerPosting } from '../modules/ledger/entities/ledger-posting.entity';
import { VandarCredential } from '../modules/payments/vandar/entities/vandar-credential.entity';
import { ProviderKnownClient } from '../modules/attribution/entities/provider-known-client.entity';
import { ProviderDeeplink } from '../modules/attribution/entities/provider-deeplink.entity';
import { BookingAttribution } from '../modules/attribution/entities/booking-attribution.entity';
import { SettlementRequest } from '../modules/reservations/entities/settlement-request.entity';
import { ProviderPayoutAccount } from '../modules/payouts/entities/provider-payout-account.entity';
import { VandarSettlement } from '../modules/payouts/entities/vandar-settlement.entity';
import { VandarWebhookEvent } from '../modules/payouts/entities/vandar-webhook-event.entity';
import { RefundRequest } from '../modules/payments/entities/refund-request.entity';
import { ClientCredibility } from '../modules/credibility/entities/client-credibility.entity';
import { ReconciliationRun } from '../modules/reconciliation/entities/reconciliation-run.entity';
import { SubscriptionPlan } from '../modules/subscriptions/entities/subscription-plan.entity';
import { ProviderSubscription } from '../modules/subscriptions/entities/provider-subscription.entity';
import { ProviderCreditEntry } from '../modules/subscriptions/entities/provider-credit-entry.entity';
import { ProviderCreditBalance } from '../modules/subscriptions/entities/provider-credit-balance.entity';
import { VisibilityPlacement } from '../modules/visibility/entities/visibility-placement.entity';
import { Lead } from '../modules/leads/entities/lead.entity';
import { Vertical } from '../modules/verticals/entities/vertical.entity';
import { Review } from '../modules/reviews/entities/review.entity';

/**
 * The explicit list of every TypeORM entity in the app, used by both the app
 * DataSource (app.module.ts) and the CLI DataSource (data-source.ts). Keeping
 * this list explicit rather than glob-based means a new entity that isn't
 * added here fails at compile time instead of silently missing from
 * migrations.
 */
export const entities = [
  Client,
  Provider,
  ProviderPhoto,
  Service,
  WorkingHours,
  Exception,
  Reservation,
  ReservationLineItem,
  Dispute,
  Payment,
  Payout,
  PayoutLineItem,
  Notification,
  OtpCode,
  RefreshToken,
  Admin,
  PlatformSetting,
  LedgerAccount,
  LedgerTransaction,
  LedgerPosting,
  VandarCredential,
  ProviderKnownClient,
  ProviderDeeplink,
  BookingAttribution,
  SettlementRequest,
  ProviderPayoutAccount,
  VandarSettlement,
  VandarWebhookEvent,
  RefundRequest,
  ClientCredibility,
  ReconciliationRun,
  SubscriptionPlan,
  ProviderSubscription,
  ProviderCreditEntry,
  ProviderCreditBalance,
  VisibilityPlacement,
  Review,
  Vertical,
  Lead,
];
