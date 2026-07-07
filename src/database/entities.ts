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
];
