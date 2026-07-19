import {
  Entity,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
  OneToMany,
  Check,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  ProviderStatus,
  SubscriptionStatus,
  ProviderCategory,
  Language,
} from '../../../common/enums';
import { ProviderPhoto } from './provider-photo.entity';
import { Service } from './service.entity';
import { WorkingHours } from './working-hours.entity';
import { Exception } from './exception.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { Payout } from '../../payouts/entities/payout.entity';

@Entity('providers')
@Check(`"category" IN ('barber', 'tattoo_artist', 'makeup_artist', 'other')`)
export class Provider extends BaseEntity {
  /** Public URL slug: vaghty.com/:username. Lowercase/slug-format is enforced in the DTO layer, not here. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 40 })
  username: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'timestamptz', nullable: true })
  phoneVerifiedAt: Date | null;

  @Column({ type: 'varchar', length: 120 })
  displayName: string;

  /** Checked varchar, not a native Postgres enum — see ProviderCategory's doc comment in common/enums. */
  @Column({ type: 'varchar', length: 30, default: ProviderCategory.OTHER })
  category: ProviderCategory;

  @Column({ type: 'text', nullable: true })
  bio: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  address: string | null;

  /**
   * Gates public visibility — profile is served at /public/providers/:username
   * only while 'approved'. Providers are 'approved' by default: there is no
   * admin-approval gate to go public (vetting is out-of-band). 'suspended'
   * remains the admin disable switch to pull a profile back.
   */
  @Index()
  @Column({
    type: 'enum',
    enum: ProviderStatus,
    default: ProviderStatus.APPROVED,
  })
  status: ProviderStatus;

  @Column({
    type: 'enum',
    enum: SubscriptionStatus,
    default: SubscriptionStatus.TRIALING,
  })
  subscriptionStatus: SubscriptionStatus;

  /**
   * Language for SMS and other out-of-band messages to this provider. HTTP
   * responses use the per-request resolved language instead — this column
   * exists because queue processors have no request to resolve from.
   */
  @Column({ type: 'enum', enum: Language, default: Language.FA })
  preferredLang: Language;

  /** Nullable self-reference (provider-to-provider) for referral-chain measurement — same pattern and rationale as Client.referredBy. Instrumentation only in this pass. */
  @ManyToOne(() => Provider, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'referred_by_id' })
  referredBy: Provider | null;

  @Column({ type: 'uuid', nullable: true })
  referredById: string | null;

  /**
   * Secret path segment for this provider's read-only iCalendar feed
   * (`/calendar/{token}.ics`). Null until they enable the feed.
   *
   * Stored in plaintext, unlike refresh tokens, and that is a deliberate
   * trade-off rather than an oversight. A calendar URL has to be re-readable:
   * the provider pastes it into a phone, then a tablet, then a replacement
   * phone a year later, and a hash-only column would force a rotation — which
   * silently breaks every device already subscribed — every time they need to
   * see it again. What the token grants is read access to the provider's own
   * booking times and client first names: no credentials, no money movement,
   * no write path. Rotation is one tap, and revocation is immediate.
   */
  @Column({
    type: 'varchar',
    length: 64,
    nullable: true,
    unique: true,
    name: 'calendar_feed_token',
  })
  calendarFeedToken: string | null;

  @OneToMany(() => ProviderPhoto, (photo) => photo.provider)
  photos: ProviderPhoto[];

  @OneToMany(() => Service, (service) => service.provider)
  services: Service[];

  @OneToMany(() => WorkingHours, (workingHours) => workingHours.provider)
  workingHours: WorkingHours[];

  @OneToMany(() => Exception, (exception) => exception.provider)
  exceptions: Exception[];

  @OneToMany(() => Reservation, (reservation) => reservation.provider)
  reservations: Reservation[];

  @OneToMany(() => Payout, (payout) => payout.provider)
  payouts: Payout[];
}
