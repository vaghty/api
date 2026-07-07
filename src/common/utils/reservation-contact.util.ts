import { ReservationStatus } from '../enums';

/**
 * The product-spec security rule ("never expose a client's phone number to
 * anyone except the matched provider, and only after payment") boiled down to
 * one boolean. A reservation only reaches CONFIRMED once payment is verified
 * server-to-server, so counterparty phone numbers are safe to reveal from
 * CONFIRMED onward — never while still HELD (unpaid) or once cancelled.
 *
 * This is the ONE shared unit behind the "contact-exchange" rule used by the
 * clients module (Phase 6), the providers module (Phase 7), and the
 * reservation detail endpoint (Phase 11). Each of those builds its own
 * response DTO shape (the field is `providerPhone` in one, `clientPhone` in
 * another), so only this predicate is shared — not a DTO or mapper class —
 * to avoid forcing those modules into a cross-module DTO dependency.
 */
export function canExposeCounterpartyPhone(status: ReservationStatus): boolean {
  switch (status) {
    case ReservationStatus.CONFIRMED:
    case ReservationStatus.COMPLETED:
    case ReservationStatus.NO_SHOW_CLIENT:
    case ReservationStatus.NO_SHOW_PROVIDER:
      return true;
    case ReservationStatus.HELD:
    case ReservationStatus.CANCELLED_CLIENT:
    case ReservationStatus.CANCELLED_PROVIDER:
      return false;
  }
}
