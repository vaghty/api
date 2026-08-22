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
@Check(`"latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90)`)
@Check(`"longitude" IS NULL OR ("longitude" BETWEEN -180 AND 180)`)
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

  /**
   * The provider's vertical. A varchar with an FK to `verticals.slug`, NOT a
   * native Postgres enum and no longer a CHECK constraint either
   * (AddDiscoveryAndVerticals): the legal set lives in the `verticals` table,
   * so opening a new market is one INSERT rather than a migration plus a
   * redeploy (`02-…md` §2.5 — verticals are configuration, not code).
   *
   * The type is still `ProviderCategory` because every slug the application
   * code refers to BY NAME is in that enum. It is a convenience over known
   * rows, not the set of legal values — the database will happily hold a slug
   * the enum has never heard of, and search, the taxonomy endpoint and the
   * admin surface all handle that correctly because they read the table.
   */
  @Column({ type: 'varchar', length: 30, default: ProviderCategory.OTHER })
  category: ProviderCategory;

  @Column({ type: 'text', nullable: true })
  bio: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  address: string | null;

  /**
   * Discovery's coarse filter, and the only one most searches will use — a
   * person looking for a barber searches a city or a neighbourhood far more
   * often than they draw a radius. Free text rather than an FK to a cities
   * table: Iran's administrative divisions are not a list this product should
   * be in the business of maintaining, and `GET /public/search` matches it
   * case-insensitively.
   */
  @Index()
  @Column({ type: 'varchar', length: 80, nullable: true })
  city: string | null;

  /**
   * Decimal degrees, WGS-84. Both nullable and, per CHK_providers_geo_pair,
   * null TOGETHER — half a coordinate is not a partially locatable provider,
   * it is a row that would silently render on the Greenwich meridian.
   *
   * `double precision`, not `numeric`: this is a measurement fed to
   * trigonometry, not money. The float-versus-integer rule in CLAUDE.md is
   * about Rial, and applying it here would mean casting on every distance
   * computation to defend against an error of a few centimetres.
   */
  @Column({ type: 'double precision', nullable: true })
  latitude: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude: number | null;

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
