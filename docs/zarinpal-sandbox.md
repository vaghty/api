# Zarinpal Sandbox — Manual QA (Phase 12 DoD)

`docs/roadmap.md` §12 requires one real sandbox round-trip against Zarinpal
with zero code changes, as the actual correctness gate for `ZarinpalPaymentProvider`
(`src/modules/payments/adapters/zarinpal.provider.ts`). This has **not been run** —
there are no sandbox credentials available in the environment this code was
written in. This document is the checklist for whoever runs it.

## 1. Get sandbox credentials

Register at https://www.zarinpal.com and obtain a **sandbox** merchant id
(distinct from a production merchant id — Zarinpal issues these separately).

## 2. Configure the environment

In `.env` (not `.env.example`):

```
PAYMENT_PROVIDER=zarinpal
ZARINPAL_MERCHANT_ID=<your sandbox merchant id>
ZARINPAL_SANDBOX=true
CURRENCY_UNIT=IRR   # confirm against your Zarinpal account's expected unit — see step 4
PUBLIC_BASE_URL=<a URL Zarinpal's servers can reach for the callback — see note below>
```

**Note on `PUBLIC_BASE_URL`:** Zarinpal's servers call your callback URL from
the outside internet. `http://localhost:3000` only works if you tunnel it
(e.g. `ngrok http 3000`) and set `PUBLIC_BASE_URL` to the tunnel's HTTPS URL.

No code change should be required to flip `PAYMENT_PROVIDER` from `mock` to
`zarinpal` — that is itself part of what this manual test verifies (the
`useFactory` binding in `payments.module.ts` is config-driven).

## 3. Run the full checkout loop

1. `yarn build && yarn start` (or `yarn start:dev`) with the env above.
2. Create a hold: `POST /api/v1/reservations`.
3. Confirm it: `POST /api/v1/reservations/:id/confirm` — the returned
   `redirectUrl` should be a real `https://sandbox.zarinpal.com/pg/StartPay/...` URL.
4. Open that URL in a browser, complete the sandbox payment flow (Zarinpal's
   sandbox has a documented test-card / one-click "success" path).
5. Confirm Zarinpal redirects back to
   `{PUBLIC_BASE_URL}/api/v1/payments/callback/zarinpal?Authority=...&Status=OK`.
6. Confirm the browser lands on `FRONTEND_PAYMENT_SUCCESS_URL`.
7. `GET /api/v1/reservations/:id` — status should be `confirmed`.
8. `GET /api/v1/payments/:id` — status should be `succeeded`, with both
   `gatewayReference` (the Authority) and `gatewayVerificationRef` (Zarinpal's
   `ref_id`) populated.
9. Hit the same callback URL a second time (copy-paste it back into the
   browser) — should redirect to the success URL again with **no** second SMS
   in the logs and no duplicate reminder jobs.

## 4. The unit gotcha (docs/uranium.md §7)

Confirm which unit **your specific Zarinpal integration mode** actually
expects (Rial vs Toman) before trusting `CURRENCY_UNIT=IRR`. Getting this
wrong is a silent 10x pricing bug. `toGatewayAmount()`
(`src/modules/payments/currency.util.ts`) is the single conversion point —
if Zarinpal expects Toman, set `CURRENCY_UNIT=TMN` and re-run this whole
checklist to confirm the charged amount matches the reservation's Rial total
divided by 10.

## 5. Failure-path spot checks

- Abort the payment on Zarinpal's own page (decline/cancel) — confirm the
  callback redirects to `FRONTEND_PAYMENT_FAILURE_URL` and the reservation
  stays `held` (rebookable) until its hold expires.
- If feasible, simulate a network blip during verify (e.g. block outbound
  access to `api.zarinpal.com` briefly) — confirm a `payment-verification`
  retry job appears in the queue and the reservation still confirms once
  connectivity returns.

Record the outcome of each step (pass/fail, screenshots of the sandbox
receipt) before considering Phase 12 fully signed off per the roadmap.
