/**
 * Thousands-separated Rial amount for user-facing text (SMS today; any
 * future admin UI). docs/roadmap.md §13.1: "amounts pre-formatted with
 * thousands separators" — templates never see a raw number.
 */
export function formatRial(amountRial: number): string {
  return amountRial.toLocaleString('en-US');
}
