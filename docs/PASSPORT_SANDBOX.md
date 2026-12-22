# Passport hardening - sandbox only (PR #2, do not merge)

Preview: https://aex-git-passport-hardenin-0a83b6-alexanderevansexpcoms-projects.vercel.app/#passport
Sandbox Payment Link (preview Register, hostname-aware so live is unchanged):
https://buy.stripe.com/test_00w4gBcic8km6ZDfuk0ZW01
redirecting to the preview with ?session_id={CHECKOUT_SESSION_ID}#passport.

## Wiring
- `src/passport-hardening.js` sets `window.AEX_PASSPORT_ENDPOINT` on sandbox
  hostnames only to the existing AEXDBSEND Apps Script web app deployment
  AKfycbz6Ya-bFI_p1nxqLjXs9FdjtHBfho1BgZT2rQLItPXRCdOQV-8xoKca4GRVPmC9jnyAyw (v20).
- Root cause of 'Valid email is required': the old fall-through submit handler
  dropped the form email, the Stripe session id and the photo. The sandbox
  handler now intercepts submit and posts a flat payload with the exact
  `email` key (plus aliases), `type: passport`, session_id, TEST-prefixed
  name, `testMode: true`, and the photo as base64 for Drive upload.
- No session (unpaid) => status `Application Incomplete`, never Paid.
  With a session the browser claims only `Pending verification`; the server
  verifies paid + $100 USD + sandbox + email match before Paid. Without
  Script Property `STRIPE_TEST_SECRET_KEY` the server records pending
  verification, never Paid. Duplicate session_id is blocked on device and
  server-side for verified rows. Incomplete submits list the missing items
  and retain all entered fields for recovery. Declined cards stay in Stripe
  Checkout and create no Paid record.
- TEST data: names are TEST-prefixed, `testMode` is recorded, and the payload
  requests `PassportRegistrations_TEST`. Verify rows in the Sheet and
  confirmation send state in the `EmailStatus` column / execution logs only;
  do not open a personal inbox. Never mix TEST rows with production.

## Eddy step (one at a time)
1. In Apps Script project AEXDBSEND > Project Settings > Script Properties,
   add `STRIPE_TEST_SECRET_KEY` with the Stripe sandbox secret key value
   (never in GitHub/chat). Then retest the preview paid journey; only then
   can a paid TEST row become Paid and confirmation email be verified.
   `RESEND_API_KEY` is likewise required for email sending if absent.

No merge, no live payment link change, no extra permissions, design preserved.
Run tests: `node --test tests/passport-hardening.test.mjs`
