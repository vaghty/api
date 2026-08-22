import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { DomainException } from '../../common/exceptions/domain.exception';
import { ReservationStatus } from '../../common/enums';
import { buildIcs, type IcsEvent } from './ics.util';
import { CalendarFeedResponse } from './dto/calendar-feed.response';

/**
 * A read-only iCalendar subscription feed of a provider's bookings.
 *
 * Chosen over a Google/Apple Calendar API integration on purpose: an ICS feed
 * needs no OAuth, no per-vendor app review, and no third-party availability —
 * which matters here, because Google's APIs are unreliable from Iran. The
 * cost is refresh latency the client controls, not us: Apple honours the
 * REFRESH-INTERVAL hint, Google refreshes subscribed feeds on its own 8–24h
 * schedule regardless. That latency is why SMS, not this feed, is the
 * reminder channel — see providers/docs/roadmap.md.
 */
@Injectable()
export class CalendarService {
  /** How far back the feed reaches. Enough for a provider to scroll to last
   *  week's appointments; not so far that the payload grows without bound. */
  private static readonly PAST_DAYS = 30;
  /** Matches the maximum booking horizon, so the feed always covers every
   *  booking that can exist. */
  private static readonly FUTURE_DAYS = 120;
  private static readonly REFRESH_MINUTES = 15;

  /** Statuses that represent time actually taken. A cancelled booking is
   *  emitted too, as STATUS:CANCELLED, so a subscribed client removes an
   *  event it had already synced rather than leaving a ghost on the phone. */
  private static readonly VISIBLE_STATUSES = [
    ReservationStatus.CONFIRMED,
    ReservationStatus.COMPLETED,
    ReservationStatus.NO_SHOW_CLIENT,
    ReservationStatus.NO_SHOW_PROVIDER,
    ReservationStatus.CANCELLED_CLIENT,
    ReservationStatus.CANCELLED_PROVIDER,
  ];

  constructor(
    private readonly providerRepository: ProviderRepository,
    private readonly reservationRepository: ReservationRepository,
    private readonly config: ConfigService,
  ) {}

  async getFeed(providerId: string): Promise<CalendarFeedResponse> {
    const provider = await this.providerRepository.findById(providerId);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    return this.toFeedResponse(provider.calendarFeedToken);
  }

  /**
   * Creates the feed, or rotates an existing one.
   *
   * Rotation is destructive by design: every device already subscribed to the
   * old URL stops receiving updates. That is the entire point of the control
   * — it is how a provider revokes a link they shared or synced somewhere
   * they no longer trust — so the UI must say so before calling this.
   */
  async regenerate(providerId: string): Promise<CalendarFeedResponse> {
    const provider = await this.providerRepository.findById(providerId);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    // 32 bytes base64url ≈ 43 chars, ~256 bits. The URL is the only
    // credential, so it has to be far beyond guessable.
    const token = randomBytes(32).toString('base64url');
    await this.providerRepository.setCalendarFeedToken(providerId, token);
    return this.toFeedResponse(token);
  }

  async revoke(providerId: string): Promise<void> {
    await this.providerRepository.setCalendarFeedToken(providerId, null);
  }

  /**
   * Renders the feed for a token. Returns null rather than throwing when the
   * token is unknown, so the controller can answer 404 without distinguishing
   * "never existed" from "revoked" — both are equally not-your-business to an
   * unauthenticated caller.
   */
  async renderByToken(token: string, now = new Date()): Promise<string | null> {
    const provider =
      await this.providerRepository.findByCalendarFeedToken(token);
    if (!provider) return null;

    const from = new Date(now);
    from.setUTCDate(from.getUTCDate() - CalendarService.PAST_DAYS);
    const to = new Date(now);
    to.setUTCDate(to.getUTCDate() + CalendarService.FUTURE_DAYS);

    const rows = await this.reservationRepository.listForCalendarFeed(
      provider.id,
      from,
      to,
    );

    const events = rows
      .filter((r) => CalendarService.VISIBLE_STATUSES.includes(r.status))
      .map((r) => this.toEvent(r, provider.address));

    return buildIcs({
      name: provider.displayName
        ? `نوبت‌های ${provider.displayName}`
        : 'نوبت‌های وقتی',
      description: 'نوبت‌های رزروشده در وقتی',
      refreshIntervalMinutes: CalendarService.REFRESH_MINUTES,
      events,
      now,
    });
  }

  private toEvent(
    reservation: {
      id: string;
      startTime: Date;
      endTime: Date;
      status: ReservationStatus;
      totalPriceRial: number;
      client?: { name: string | null; phone: string } | null;
      lineItems?: { serviceNameSnapshot: string }[];
    },
    address: string | null,
  ): IcsEvent {
    const cancelled =
      reservation.status === ReservationStatus.CANCELLED_CLIENT ||
      reservation.status === ReservationStatus.CANCELLED_PROVIDER;

    const clientName = reservation.client?.name?.trim() ?? '';
    const services = (reservation.lineItems ?? [])
      .map((item) => item.serviceNameSnapshot)
      .join('، ');

    const title = clientName || 'مشتری';
    const summary = services ? `${title} — ${services}` : title;

    const descriptionParts = [services && `خدمات: ${services}`];
    // The phone-exposure rule holds here exactly as it does in the DTOs:
    // a counterparty phone only exists once the booking is confirmed.
    if (!cancelled && reservation.client?.phone) {
      descriptionParts.push(`تماس: ${reservation.client.phone}`);
    }

    return {
      // Stable across regenerations, and namespaced so it can never collide
      // with a UID from another calendar the provider subscribes to.
      uid: `reservation-${reservation.id}@vaghty.com`,
      start: reservation.startTime,
      end: reservation.endTime,
      summary: cancelled ? `(لغو شد) ${summary}` : summary,
      description: descriptionParts.filter(Boolean).join('\n') || undefined,
      location: address ?? undefined,
      status: cancelled ? 'CANCELLED' : 'CONFIRMED',
      // Emitted for the clients that honour alarms on subscribed calendars.
      // Many do not — which is why this is a convenience, not the product's
      // reminder mechanism.
      alarms: cancelled
        ? []
        : [{ minutesBefore: 120, description: `نوبت: ${summary}` }],
    };
  }

  private toFeedResponse(token: string | null): CalendarFeedResponse {
    if (!token) {
      return { enabled: false, url: null, webcalUrl: null };
    }
    // This API's own origin: the feed is `/api/v1/calendar/…`, served by this
    // process. Not the uploads origin, which happens to be the same string
    // today and stops being the day storage moves behind a CDN — the exact
    // trap `app.publicBaseUrl`'s definition was written to close.
    const base = this.config
      .getOrThrow<string>('app.publicBaseUrl')
      .replace(/\/$/, '');
    const url = `${base}/api/v1/calendar/${token}.ics`;
    return {
      enabled: true,
      url,
      // webcal:// makes a phone open its calendar app and offer to subscribe,
      // instead of downloading a file the provider then has to find.
      webcalUrl: url.replace(/^https?:\/\//, 'webcal://'),
    };
  }
}
