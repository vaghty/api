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

/**
 * ── Vandar unit firewall ──────────────────────────────────────────────────
 *
 * Vandar is not internally consistent about units, and the inconsistency is
 * per-endpoint rather than per-service (docs/vandar.md §2):
 *
 *   POST ipg.vandar.io/api/v4/send      amount  →  RIAL
 *   POST .../settlement/store           amount  →  TOMAN
 *   GET  .../balance                    wallet  ←  TOMAN
 *   POST .../transaction/:id/refund     amount  →  TOMAN
 *
 * A single `toGatewayAmount(amount, unit)` cannot protect against this,
 * because the mistake it guards against is picking the wrong `unit` in the
 * first place. Naming the endpoint in the function removes the choice: there
 * is no argument to get wrong. A grep test asserts no Vandar adapter touches
 * a raw `amount` field except through one of these.
 */

/** IPG takes Rial, so this is an identity — but a CHECKED one. */
export function toIpgAmountRial(amountRial: number): number {
  assertWholePositiveRial(amountRial, 'toIpgAmountRial');
  return amountRial;
}

/**
 * Settlement takes Toman. An amount that is not a whole number of Toman
 * cannot be settled without silently losing or inventing up to 9 Rial, so it
 * is rejected rather than rounded — a payout must equal the ledger exactly.
 */
export function toSettlementAmountToman(amountRial: number): number {
  assertWholePositiveRial(amountRial, 'toSettlementAmountToman');
  if (amountRial % 10 !== 0) {
    throw new Error(
      `toSettlementAmountToman: ${amountRial} Rial is not a whole number of Toman`,
    );
  }
  return amountRial / 10;
}

/** Refund takes Toman, same discipline as settlement. */
export function toRefundAmountToman(amountRial: number): number {
  assertWholePositiveRial(amountRial, 'toRefundAmountToman');
  if (amountRial % 10 !== 0) {
    throw new Error(
      `toRefundAmountToman: ${amountRial} Rial is not a whole number of Toman`,
    );
  }
  return amountRial / 10;
}

/**
 * Convert a Toman figure Vandar reported back into our internal Rial.
 * Used for the balance endpoint and for the wage fields on settlements.
 */
export function fromTomanResponse(amountToman: number): number {
  if (!Number.isInteger(amountToman) || amountToman < 0) {
    throw new Error(
      `fromTomanResponse expects a non-negative integer Toman amount, got ${amountToman}`,
    );
  }
  return amountToman * 10;
}

function assertWholePositiveRial(amountRial: number, caller: string): void {
  if (!Number.isInteger(amountRial)) {
    throw new Error(`${caller}: ${amountRial} is not an integer Rial amount`);
  }
  if (amountRial <= 0) {
    throw new Error(`${caller}: amount must be positive, got ${amountRial}`);
  }
}
