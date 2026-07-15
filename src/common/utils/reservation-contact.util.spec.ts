import { canExposeCounterpartyPhone } from './reservation-contact.util';
import { ReservationStatus } from '../enums';

describe('canExposeCounterpartyPhone', () => {
  it.each([
    ReservationStatus.CONFIRMED,
    ReservationStatus.COMPLETED,
    ReservationStatus.NO_SHOW_CLIENT,
    ReservationStatus.NO_SHOW_PROVIDER,
  ])('%s -> true (payment has verified)', (status) => {
    expect(canExposeCounterpartyPhone(status)).toBe(true);
  });

  it.each([
    ReservationStatus.HELD,
    ReservationStatus.CANCELLED_CLIENT,
    ReservationStatus.CANCELLED_PROVIDER,
  ])('%s -> false (unpaid or cancelled)', (status) => {
    expect(canExposeCounterpartyPhone(status)).toBe(false);
  });

  it('is exhaustive over every ReservationStatus value — no status silently falls through', () => {
    const allStatuses = Object.values(ReservationStatus);
    for (const status of allStatuses) {
      expect(() => canExposeCounterpartyPhone(status)).not.toThrow();
    }
    expect(allStatuses).toHaveLength(7);
  });
});
