/**
 * THE only place amounts convert for the gateway (docs/roadmap.md §12.1).
 * Zarinpal's API modes differ on Rial vs Toman — sending Rial where Toman is
 * expected (or vice versa) silently charges 10x or a tenth of the intended
 * price. Internally EVERYTHING is Rial (docs/roadmap.md §C.3); this function
 * is the last-edge conversion, called only from inside ZarinpalPaymentProvider
 * — never from PaymentsService, a controller, or ReservationsService.
 */
export function toGatewayAmount(
  amountRial: number,
  unit: 'IRR' | 'TMN',
): number {
  if (unit === 'IRR') {
    return amountRial;
  }
  if (amountRial % 10 !== 0) {
    throw new Error(`Rial amount ${amountRial} is not Toman-divisible`);
  }
  return amountRial / 10;
}
