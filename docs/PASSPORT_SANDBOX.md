# Passport hardening — sandbox only (do not merge to live without Eddy review)

Sandbox Payment Link: https://buy.stripe.com/test_aFa6oJ6XS4464Rv4PG0ZW00
No live Stripe, no secrets in chat/GitHub, shipping/refund policy still pending.

## What this branch does
- `src/passport-hardening.js`: captures `session_id` + email on the Stripe return,
  removes `session_id` from the visible URL, adds an email field + hidden
  `session_id` to the existing `#passport-form` (design preserved), prefills the
  payment-link email, blocks duplicate submits on the device, and posts to
  `window.AEX_PASSPORT_ENDPOINT` when Eddy sets it after deploying Apps Script.
- `passport-apps-script.gs`: verifies the Checkout Session server-side with the
  test secret key, rejects live keys/sessions, is idempotent by `session_id`
  (duplicate = no second row/email), records statuses Paid / Application
  Incomplete / Processing / Ready for Pickup / Shipped / Completed, supports
  incomplete-application recovery by email+session, strips passport-number/DOB/
  SSN/card fields, and sends send-only confirmation/status email via Resend.
- `tests/passport-hardening.test.mjs`: fictional-data tests (success, declined/
  unpaid, abandoned/expired, duplicate, live rejection, privacy stripping).
  Run: `node --test tests/passport-hardening.test.mjs`

## Eddy manual step 1 — Stripe redirect (Dashboard, sandbox/test mode)
1. Stripe Dashboard > toggle Test mode ON (sandbox) > Product catalog / Payment Links.
2. Open the payment link for `test_aFa6oJ6XS4464Rv4PG0ZW00` > Edit (… menu).
3. Under "After payment" choose "Redirect customers to your website" and set:
   `https://YOUR-SITE/passport?session_id={CHECKOUT_SESSION_ID}`
   (keep the literal `{CHECKOUT_SESSION_ID}` placeholder; replace only YOUR-SITE
   and the path if the passport page path differs). Save.
4. Do not switch to live mode and do not create a live link for this test.

## Eddy manual step 2 — Apps Script secret (never chat/GitHub)
1. Open the Apps Script project bound to the orders Sheet; paste
   `passport-apps-script.gs` as a new script file.
2. Project Settings (gear) > Script Properties > Add script property:
   `STRIPE_TEST_SECRET_KEY` = your Stripe test secret/restricted key (`sk_test_`/`rk_test_`),
   copied by you directly from Stripe Dashboard (test mode) > Developers > API keys.
3. Deploy > New deployment > Web app > Execute as: Me; access as required for the
   site form. Copy the Web App URL and set it in the site as
   `window.AEX_PASSPORT_ENDPOINT = '<web app url>'` before the module loads
   (or hand the URL — not any key — back for a follow-up commit).

## Eddy manual step 3 — Resend (send-only business email)
1. Resend > verify the sending domain (DNS records Resend shows you).
2. Resend > API Keys > create a sending-only key.
3. Add Script Properties yourself: `RESEND_API_KEY` (that key),
   `RESEND_FROM` (e.g. `AEX <no-reply@your-domain>`), `BUSINESS_EMAIL`
   (business inbox that receives a copy), `PASSPORT_RECOVERY_URL`
   (e.g. `https://YOUR-SITE/passport`). Never paste keys in chat/GitHub.
   Until these exist, confirmations are recorded as pending_configuration.

## Sandbox test checklist (fictional data only)
- Success: card 4242 4242 4242 4242, any future expiry/CVC, test@example.com.
  Expect redirect with session_id, form prefilled, server-verified row = Paid,
  one confirmation email.
- Declined: card 4000 0000 0000 0002. Expect no Paid row (unpaid/Application Incomplete).
- Abandoned: start checkout, close/expire it. Expect abandoned/Application Incomplete, recoverable.
- Duplicate: resubmit/refresh the same session. Expect duplicate=true, one row, one email.
- Status flow: in Apps Script run setOrderStatus('cs_test_...','Processing'), then
  Ready for Pickup / Shipped / Completed; customer gets a status email each time.
