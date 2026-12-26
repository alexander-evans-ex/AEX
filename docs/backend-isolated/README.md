# AEEX Passport — Isolated Sandbox Apps Script Backend

Standalone sandbox backend package. It is **not** part of the Production
`AEXDBSEND` project, does not serve shows/projects, and contains no
production Sheet/Drive IDs and no secret values.

| File | Purpose |
|---|---|
| `Code.gs` | Entry routing only: passport sandbox actions, live mode refused |
| `PassportV2.gs` | Full sandbox logic (reserve, pay-verify, register, webhook, refund, waitlist, admin, reconciliation) |
| `appsscript.json` | V8 manifest, minimal scopes, web app execute-as-deployer / anyone-anonymous |
| `tests/passport-isolated.test.mjs` | Node simulation tests (no Google/Stripe/Gmail access) |

Run tests: `node --test tests/passport-isolated.test.mjs` (15 tests).

## What it guarantees

- **Isolation:** reads only the spreadsheet/folder named in Script
  Properties; tabs are `PassportRegistrations_TEST`, `Waitlist_TEST`,
  `AuditLog_TEST`. Any request with `testMode:false` is refused.
- **Payment truth:** nothing is marked Paid from the browser. The backend
  re-retrieves the Stripe Checkout Session with the test key and requires
  `livemode=false`, `payment_status=paid`, `amount_total=10000`,
  `currency=usd`, matching `client_reference_id`, and the configured
  test price **and** product in line items.
- **100 cap:** reserve + payment application run under `LockService`;
  30-minute holds; expired holds release; paid + refunded-with-edition +
  active holds count against 100. Sold out → free waitlist, no payment.
- **Editions:** assigned at verified payment as max-ever + 1 (`001/100` …
  `100/100`). Refunded editions are retained on the row and **never reused**.
- **Refunded = cancelled, terminal:** cannot complete registration,
  re-register, be resurrected by a replayed checkout webhook or
  reconciliation, move to Processing/Ready/Shipped/Completed, be collected,
  or pass `adminVerifyEntry`. Confirmation/resume/email all read Cancelled.
- **Email (Resend, send-only):** from
  `Alexander Evans Experience <passport@alexanderevansco.com>` unless
  `RESEND_FROM` overrides. Subjects match the deployed Dec 24 versions
  ("Complete your registration", "Your AEX Passport is confirmed",
  "Your AEX Passport refund status"). Branded table CTA
  (16px/20px, 16×28 padding, Outlook `mso-padding-alt`).
  `EmailStatus`, `CustomerEmailStatus/Id/SentAt`,
  `AdminEmailStatus/Id/SentAt`, `LastEmailKind`, `EmailRetryCount`,
  `LastEmailError`, `EmailHistory` are tracked per row. A side already
  **Sent for that kind is never resent**; admin retry only sends
  Failed/Pending sides and never creates a duplicate row. Resend
  `Idempotency-Key` is per kind+order (retries get a `-retryN` suffix).
- **Photos:** uploaded to the sandbox Drive folder only, sharing forced
  Private. Admin list returns `hasPhoto` only — no photo link, no address.
  `adminPhoto` (token-gated) verifies the file lives in the sandbox folder
  and returns a `no-store` base64 thumbnail (original only if ≤1.5 MB).
  The frontend must keep the admin token input masked (`type=password`)
  and clear it after load.
- **Fulfillment:** Pickup → Processing → Ready for Pickup → Completed
  (collected). Ship → Processing → Shipped (tracking required) →
  Completed. Cross-method and unpaid transitions are rejected server-side.
- **Audit:** reserve/complete/register/webhook/refund/admin/reconcile
  actions append to `AuditLog_TEST` (no secrets, no photo/address data).

## Setup (Eddy creates Google resources + enters secrets himself)

Kelly does not need, and must not receive, any secret value.

1. **Google Sheet (new, sandbox-only):** create e.g.
   `AEEX Passport SANDBOX — DO NOT USE FOR PRODUCTION`.
   Do not copy production rows into it. Tabs/headers are created by
   `setupSandboxBackend()`; you may also pre-create them:
   - `PassportRegistrations_TEST` — headers in `V2_HEADERS` (PassportV2.gs)
   - `Waitlist_TEST` — headers in `V2_WAITLIST_HEADERS`
   - `AuditLog_TEST` — `Timestamp, Actor, Action, OrderReference, Result, Detail`
   Keep sharing restricted to Eddy (and only people who must see test PII).
2. **Drive folder (new, private):** create e.g.
   `AEEX Passport Sandbox Photos (Private)`. Sharing: **Restricted**.
   Do not reuse the production photo folder.
3. **Apps Script project (new, standalone):** create e.g.
   `AEEX Passport Sandbox Backend`. Replace `Code.gs`, add `PassportV2.gs`,
   and set the manifest to `appsscript.json` (Project Settings →
   "Show appsscript.json"). Do not add this code to `AEXDBSEND`.
   Scopes requested: spreadsheets, drive, external_request.
   (Drive scope is needed because the photo folder is pre-created by Eddy;
   the code only accesses the configured folder/file IDs — it never lists
   or searches Drive. If a future version creates its own folder,
   `drive.file` can replace it.)
4. **Script Properties** (Project Settings → Script Properties).
   Eddy enters every value himself, in his own browser:
   | Property | Value |
   |---|---|
   | `SANDBOX_SPREADSHEET_ID = 1U9CPuKBT9NTs5rFf0-A1l_2UpOLYT-uvVHBGSZZFtrI (created Dec 25, 2026)
   | `SANDBOX_PHOTO_FOLDER_ID = 1gYnMz9QdW2Ygdh-i9cg3_ePuQgDs2RWb (created Dec 25, 2026)
   | `ADMIN_TOKEN` | Fresh random token, sandbox-only (not the production one) |
   | `PASSPORT_SHARED_SECRET` | Fresh random secret; same value goes in Vercel Preview |
   | `STRIPE_TEST_SECRET_KEY` | Stripe **test** secret/restricted key (`sk_test_`/`rk_test_`; live keys are rejected in code) |
   | `STRIPE_TEST_PRICE_ID` | Sandbox $100 price ID |
   | `STRIPE_TEST_PRODUCT_ID` | Sandbox Passport product ID |
   | `RESEND_API_KEY` | Resend sending-only key for the verified domain |
   | `RESEND_FROM` | Optional; default `Alexander Evans Experience <passport@alexanderevansco.com>` |
   | `BUSINESS_EMAIL` | Admin-copy recipient (Eddy-controlled test inbox) |
   | `PASSPORT_BASE_URL` | Vercel Preview origin, no trailing slash |
5. **Run `setupSandboxBackend()`** once in the editor and authorize.
   It creates tabs/headers and logs which property **names** are
   set/missing (never values), folder reachability, and whether the
   Stripe key looks like a test key.
6. **Deploy → New deployment → Web app:** Execute as **Me**,
   Who has access **Anyone**. Copy the `/exec` URL.
   This URL is configuration, not a secret, but treat it as internal.
7. **Vercel Preview env only** (never Production):
   - `PASSPORT_BACKEND_URL` = the new sandbox `/exec` URL
   - `PASSPORT_SHARED_SECRET` = same value Eddy put in Script Properties
   - `STRIPE_WEBHOOK_SECRET` = signing secret of the sandbox webhook
     destination that points at the Preview `/api/webhook`
   Redeploy Preview after changing env vars. Remember Preview
   Deployment Protection blocks Stripe's unauthenticated POST (401) —
   webhook delivery tests need the temporary automation bypass procedure
   already proven Dec 24, then delete the bypass secret and strip the
   endpoint query immediately after.
8. **Stripe sandbox webhook destination** (correct sandbox account only):
   events `checkout.session.completed` + `charge.refunded`, endpoint =
   Preview `/api/webhook`. The Vercel function verifies the Stripe
   signature, then forwards with the shared secret; this backend
   re-verifies the session/charge against Stripe before writing Paid/Refunded.
9. **Smoke test with designated test accounts only:** reserve → sandbox
   checkout (4242) → recovery email → complete registration with photo →
   confirmation email → admin list/photo/entry-verify → duplicate webhook
   resend (no new row/email) → refund (cancelled everywhere, entry denied)
   → `adminReconcile` rerun (idempotent, audit-logged).

## Missed-webhook reconciliation

`adminReconcile` (admin token; or editor `reconcileMissedWebhooksEditor()`)
lists Stripe test checkout sessions from the last 30 days (max 100) and,
per session: skips live/unpaid, sends non-`AEX-TEST-` references to manual
review, never resurrects refunded/cancelled rows, skips already-paid
same-session rows, flags already-paid different-session rows, and only
then re-retrieves the session with line items and applies the full
$100/USD/price/product validation before marking Paid + assigning an
edition + sending the recovery email. Reruns are idempotent; the run
summary is audit-logged. Use it after any 401/protection incident instead
of manually marking rows Paid — there is intentionally **no** manual
"mark Paid" action.

## Versioning, backup, rollback

- Every code change = new Apps Script deployment **version** with a note
  (date + commit). Keep the previous version; rollback = redeploy the
  prior version on the same deployment (URL unchanged), or point Vercel
  Preview `PASSPORT_BACKEND_URL` back to the prior deployment URL.
- Before any schema-affecting change, duplicate the sandbox Sheet
  (File → Make a copy, dated) — sandbox data is disposable, but test
  evidence (editions, email IDs) is worth keeping through launch review.
- Property changes: rotate `ADMIN_TOKEN` / `PASSPORT_SHARED_SECRET` /
  Resend / Stripe test keys in Eddy’s own browser; update Vercel Preview
  to match; redeploy Preview; rerun smoke test. Never paste values in
  chat, Git, screenshots, or logs.
- This package is not in the repo yet. When Eddy approves, add it under
  e.g. `docs/backend-isolated/` on `passport-hardening-sandbox` only —
  no merge to `main` without his explicit approval.

## Isolation checklist (verify before first test payment)

- [ ] New Sheet, new folder, new Apps Script project — none shared with
      Production/`AEXDBSEND`; production IDs appear nowhere in code/props
- [ ] Sheet + folder sharing = Restricted; no "anyone with link"
- [ ] All property values are sandbox/test/fresh (new admin token + shared
      secret; `sk_test_`/`rk_test_` key; test price/product)
- [ ] Vercel vars set on **Preview only**; Production env untouched
- [ ] Stripe destination is in the payment sandbox account, 2 events only
- [ ] `setupSandboxBackend()` log shows no missing properties
- [ ] Test emails go only to Eddy-controlled aliases; Gmail CTA checked
      on mobile + desktop by Eddy (Kelly does not open the inbox)
- [ ] Duplicate + refund + reconcile tests pass; bypass secret deleted
      and endpoint query stripped after webhook tests

## Known gaps requiring Eddy

1. Creating the Sheet/folder/Apps Script project and entering all Script
   Property values (credentials never pass through Kelly/chat).
2. Authorizing the script's OAuth scopes and creating the web-app deployment.
3. Vercel Preview env entry + Stripe sandbox destination/secret handling
   in his own browser (passkey), including temporary bypass lifecycle.
4. Gmail visual verification (CTA clipping, labels, counts) via screenshots.
5. Policy decisions still pending his approval: shipping/refund/pickup/
   edition-reuse (code currently never reuses), photo retention. Email and
   confirmation copy deliberately states no terms until he approves them.
6. Partial refunds are held for manual review by design; Eddy decides
   whether partial-refund policy should cancel or keep the passport.
