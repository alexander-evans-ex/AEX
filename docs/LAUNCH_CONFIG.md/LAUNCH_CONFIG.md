# AEX Passport — Launch Config (SANDBOX/PREVIEW ONLY)

Live is DISABLED by default: `CONFIG.live.enabled=false` in `src/passport-v2.js`, `V2_LIVE_ENABLED=false` in backend. No merge/publish/live payments in this pass.

## Config split
- Sandbox: testMode=true, writes to `PassportRegistrations_TEST` / `Waitlist_TEST`, Stripe TEST payment link with `client_reference_id=<orderReference>`, capacity 100, reservation hold 30 minutes.
- Live (future, Eddy only): testMode=false, writes to `PassportRegistrations` / `Waitlist`, live Stripe link + live webhook. Do not enable until policies below are approved.

## Names only — Eddy sets values (never commit/chat values)
Vercel env: `STRIPE_WEBHOOK_SECRET`, `PASSPORT_BACKEND_URL`, `PASSPORT_SHARED_SECRET`
Apps Script Script Properties: `ADMIN_TOKEN`, `PASSPORT_SHARED_SECRET` (same value as Vercel), `STRIPE_SECRET_KEY` or `STRIPE_TEST_SECRET_KEY`, optional `PASSPORT_BASE_URL`, `ADMIN_EMAIL`, `SEND_STATUS_EMAILS` (default off).

## Eddy's manual steps before any live launch
1. Set the Vercel env vars above (Preview first, Production only at launch).
2. In Stripe (test mode first) add webhook endpoint `https://<preview-domain>/api/stripe-webhook`, events `checkout.session.completed` + `charge.refunded`; copy its signing secret into Vercel `STRIPE_WEBHOOK_SECRET` yourself.
3. Set Apps Script properties `ADMIN_TOKEN` + `PASSPORT_SHARED_SECRET` yourself (Project Settings > Script Properties — not opened in this pass).
4. Set `PASSPORT_BASE_URL` to the final customer-facing base URL so recovery/confirmation email links are correct.
5. Approve policies (below), replace placeholder copy, then flip live flags + live Stripe link in a separate reviewed PR. Merge/publish only on Eddy's instruction.
6. Decide disposition of existing TEST rows 2-14 in production tab (kept untouched; moving/deleting needs Eddy approval).

## Policies PENDING Eddy's final approval (mechanisms built, terms NOT invented)
Shipping, refunds (incl. refunded-edition reuse — default in code: do NOT reuse, flag `EditionFlag`), pickup, edition terms, photo retention. All customer copy says "pending final approval — placeholder only".

## Preview routes (sandbox)
- Admin demo + token gate: `/?passport=admin` → "Preview DEMO dashboard" (fictional data) or enter token for real sandbox rows. Token in sessionStorage only; backend serves no customer data without valid `ADMIN_TOKEN`.
- Confirmation: `/?passport=confirmed&ref=<ORDERREF>` (edition, name, fulfillment, next-steps placeholder; no Stripe session id).
- Resume paid/incomplete: `/?passport=resume&ref=<ORDERREF>` — banner "Payment received — complete your registration. You will not be asked to pay again."
- Sold out / waitlist: shown automatically when 100 paid+reserved; preview at `/?passport=waitlist` (free, no payment).

## Backend (AEXDBSEND, same deployment)
`docs/backend/PassportV2.gs` is the repo copy of the Apps Script file added after `Passport.gs`; its `handlePassport` overrides legacy passport handlers (same pattern Passport.gs used). `doGet` shows/projects untouched. Legacy Code.gs passport functions remain in place (overridden, not deleted) — see `docs/legacy-backup/README.md`; remove only in a separate reviewed pass after shows/projects verification.
Editor functions: `setupPassportV2()` (dated backup tab, TEST/Waitlist tabs, status migration/backfill, TEST-only edition backfill), `reconcileStripeSessions()` (logs counts only), `cleanupExpiredReservations()`, `simulatePassportV2Tests()` (TEST-tab race/expiry/webhook-duplicate/refund simulation, no emails sent).

## Tests
`node --test tests/` — webhook signature (valid/tampered/wrong-secret/stale/missing) + event-id idempotency with a FAKE secret. Live webhook delivery cannot be tested until Eddy sets env + Stripe endpoint.
Email previews: `docs/email-previews.html` (confirmation, recovery, incomplete, waitlist, refund — order ref + edition, no session ids).
