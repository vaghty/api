import { DataSource, DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';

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
 * Listed explicitly rather than via a glob (`**\/*.entity.ts`) — one place
 * that's guaranteed to break loudly at compile time if a new entity gets
 * added to a module but forgotten here, instead of silently missing from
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

export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'uranium',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME ?? 'uranium',
  entities,
  migrations: ['dist/database/migrations/*.js'],
  namingStrategy: new SnakeNamingStrategy(),
  // Always false outside a throwaway local sandbox. Migrations are the only
  // source of truth for schema changes — auto-sync can silently drop or
  // alter columns in ways no one reviewed.
  synchronize: false,
};

export const AppDataSource = new DataSource(dataSourceOptions);
