import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const passportGs = fs.readFileSync(path.join(root, 'PassportV2.gs'), 'utf8');
const codeGs = fs.readFileSync(path.join(root, 'Code.gs'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'appsscript.json'), 'utf8'));

// Load the .gs files in a VM. Top level only declares vars/functions;
// Apps Script services are stubbed so nothing external can be touched.
const sandbox = {
  console,
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => '' }) },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }),
  },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  SpreadsheetApp: { openById: () => { throw new Error('no google in tests'); } },
  DriveApp: { getFolderById: () => { throw new Error('no google in tests'); },
    Access: { PRIVATE: 'PRIVATE' }, Permission: { NONE: 'NONE' } },
  UrlFetchApp: { fetch: () => { throw new Error('no network in tests'); } },
  Utilities: { getUuid: () => '12345678-1234-1234-1234-123456789abc',
    base64Decode: () => [], base64Encode: () => '', newBlob: () => ({}) },
  Logger: { log() {} },
};
vm.createContext(sandbox);
vm.runInContext(passportGs, sandbox);
vm.runInContext(codeGs, sandbox);
const L = sandbox;
const NOW = Date.parse('2026-12-25T12:00:00Z');
const paidRow = (n, extra = {}) => ({
  PaymentStatus: 'Paid', RegistrationStatus: 'Complete',
  Fulfillment: 'Pickup', FulfillmentStatus: 'Not Started',
  EditionNumber: L.logicFmtEdition_(n), OrderReference: `AEX-TEST-P${n}`,
  StripeSessionId: `cs_test_${n}`, ...extra,
});
const reservedRow = (minsFromNow, extra = {}) => ({
  PaymentStatus: 'Reserved', RegistrationStatus: 'Incomplete',
  ReservationExpiresAt: new Date(NOW + minsFromNow * 60000).toISOString(),
  OrderReference: 'AEX-TEST-RES', ...extra,
});

test('cap: 100 paid/refunded-edition/active-reserved seats = sold out', () => {
  const rows = [];
  for (let i = 1; i <= 98; i++) rows.push(paidRow(i));
  rows.push(paidRow(99, { PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled' }));
  rows.push(reservedRow(10));
  assert.equal(L.logicCountTaken_(rows, NOW), 100);
  assert.deepEqual(
    (({ allowed, soldOut }) => ({ allowed, soldOut }))(L.logicDecideReserve_(rows, NOW, 100)),
    { allowed: false, soldOut: true });
});

test('cap race simulation: sequential locked reserves never exceed cap', () => {
  // Simulates LockService serialization: each attempt re-reads taken count.
  const rows = [];
  for (let i = 1; i <= 99; i++) rows.push(paidRow(i));
  let granted = 0;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (L.logicDecideReserve_(rows, NOW, 100).allowed) {
      granted++;
      rows.push(reservedRow(30, { OrderReference: `AEX-TEST-RACE${attempt}` }));
    }
  }
  assert.equal(granted, 1);
  assert.equal(L.logicCountTaken_(rows, NOW), 100);
});

test('expired hold releases seat; active hold does not', () => {
  const rows = [];
  for (let i = 1; i <= 99; i++) rows.push(paidRow(i));
  rows.push(reservedRow(-1)); // expired 1 minute ago
  assert.equal(L.logicReservationExpired_(rows[99], NOW), true);
  assert.equal(L.logicDecideReserve_(rows, NOW, 100).allowed, true);
  rows[99] = reservedRow(29);
  assert.equal(L.logicDecideReserve_(rows, NOW, 100).allowed, false);
});

test('editions: next is max+1, refunded edition never reused, 100 is last', () => {
  const rows = [paidRow(1),
    paidRow(2, { PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled' }),
    paidRow(3)];
  assert.equal(L.logicNextEdition_(rows), 4);
  assert.equal(L.logicFmtEdition_(4), '004/100');
  assert.equal(L.logicNextEdition_([paidRow(100)]), 101); // caller rejects >100
  assert.equal(L.logicNextEdition_([]), 1); // live/sandbox counter can start 001
});

test('refunded guard: cannot collect, ship, ready, complete, or enter', () => {
  const refunded = paidRow(4, {
    PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled',
    RegistrationStatus: 'Cancelled',
  });
  for (const next of ['Processing', 'Ready for Pickup', 'Shipped', 'Completed', 'Not Started']) {
    assert.equal(L.logicFulfillmentTransition_(refunded, next).ok, false, next);
    assert.equal(L.logicFulfillmentTransition_(refunded, next).error,
      'order_refunded_cancelled', next);
  }
  assert.equal(L.logicFulfillmentTransition_(refunded, 'Cancelled').ok, true);
  assert.deepEqual({ ...L.logicEntryValid_(refunded) },
    { valid: false, reason: 'order_refunded_cancelled' });
  assert.equal(L.logicIsPaid_(refunded), false);
});

test('fulfillment: pickup collect flow and shipping flow enforced', () => {
  const pickup = paidRow(5);
  assert.equal(L.logicFulfillmentTransition_(pickup, 'Completed').error,
    'not_ready_for_pickup');
  assert.equal(L.logicFulfillmentTransition_(pickup, 'Shipped').error,
    'shipped_requires_ship_fulfillment');
  assert.equal(L.logicFulfillmentTransition_(pickup, 'Ready for Pickup').ok, true);
  assert.equal(L.logicFulfillmentTransition_(
    { ...pickup, FulfillmentStatus: 'Ready for Pickup' }, 'Completed').ok, true);
  const ship = paidRow(6, { Fulfillment: 'Ship' });
  assert.equal(L.logicFulfillmentTransition_(ship, 'Ready for Pickup').error,
    'ready_for_pickup_requires_pickup_fulfillment');
  assert.equal(L.logicFulfillmentTransition_(ship, 'Shipped').ok, true);
  assert.equal(L.logicFulfillmentTransition_(
    { ...ship, FulfillmentStatus: 'Shipped' }, 'Completed').ok, true);
  assert.equal(L.logicEntryValid_(paidRow(7)).valid, true);
  assert.equal(L.logicEntryValid_(
    paidRow(8, { RegistrationStatus: 'Incomplete' })).valid, false);
});

test('duplicate webhook: event id lookup finds prior row', () => {
  const rows = [paidRow(9, { StripeEventIds: 'evt_1,evt_2' }), paidRow(10)];
  assert.equal(L.logicEventSeen_(rows, 'evt_2').OrderReference, 'AEX-TEST-P9');
  assert.equal(L.logicEventSeen_(rows, 'evt_new'), null);
  assert.equal(L.logicEventSeen_(rows, ''), null);
});

test('email retry: only Failed/Pending sides, never Sent', () => {
  assert.deepEqual({ ...L.logicEmailRetryDecision_({
    CustomerEmailStatus: 'Sent (confirmation)',
    AdminEmailStatus: 'Sent (confirmation)' }) },
    { retryCustomer: false, retryAdmin: false, alreadySent: true });
  assert.deepEqual({ ...L.logicEmailRetryDecision_({
    CustomerEmailStatus: 'Failed (recovery)',
    AdminEmailStatus: 'Sent (recovery)' }) },
    { retryCustomer: true, retryAdmin: false, alreadySent: false });
  assert.deepEqual({ ...L.logicEmailRetryDecision_({
    CustomerEmailStatus: 'Pending', AdminEmailStatus: 'Failed (recovery)' }) },
    { retryCustomer: true, retryAdmin: true, alreadySent: false });
});

const goodSession = (extra = {}) => ({
  id: 'cs_test_good', livemode: false, payment_status: 'paid',
  amount_total: 10000, currency: 'usd',
  client_reference_id: 'AEX-TEST-ABC123', payment_intent: 'pi_test_1',
  customer_details: { email: 'buyer@example.com', name: 'Buyer' },
  line_items: { data: [{ price: { id: 'price_test_x', product: 'prod_test_x' } }] },
  ...extra,
});
const expected = {
  amountCents: 10000, currency: 'usd', priceId: 'price_test_x',
  productId: 'prod_test_x', orderReference: 'AEX-TEST-ABC123',
};

test('stripe session validation: $100/USD/price/product/test-mode only', () => {
  assert.equal(L.logicValidateStripeSession_(goodSession(), expected).ok, true);
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ amount_total: 15000 }), expected).error, 'amount_mismatch');
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ amount_total: 4500 }), expected).error, 'amount_mismatch');
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ currency: 'eur' }), expected).error, 'currency_mismatch');
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ livemode: true }), expected).error, 'live_session_rejected');
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ payment_status: 'unpaid' }), expected).error, 'session_not_paid');
  assert.equal(L.logicValidateStripeSession_(goodSession({
    line_items: { data: [{ price: { id: 'price_other', product: 'prod_test_x' } }] },
  }), expected).error, 'price_or_product_mismatch');
  assert.equal(L.logicValidateStripeSession_(goodSession({
    line_items: { data: [{ price: { id: 'price_test_x', product: 'prod_other' } }] },
  }), expected).error, 'price_or_product_mismatch');
  assert.equal(L.logicValidateStripeSession_(
    goodSession({ client_reference_id: 'AEX-TEST-OTHER' }), expected).error,
    'order_reference_mismatch');
});

test('refund charge validation: full test refund only, partial = manual review', () => {
  assert.equal(L.logicValidateRefundCharge_(
    { livemode: false, amount_refunded: 10000 }).ok, true);
  assert.equal(L.logicValidateRefundCharge_(
    { livemode: false, amount_refunded: 5000 }).error,
    'partial_refund_manual_review');
  assert.equal(L.logicValidateRefundCharge_(
    { livemode: true, amount_refunded: 10000 }).error, 'live_charge_rejected');
  assert.equal(L.logicValidateRefundCharge_(
    { livemode: false, amount_refunded: 0 }).error, 'refund_not_verified');
});

test('reconciliation decisions: recover missed, never resurrect, idempotent', () => {
  const s = goodSession();
  assert.equal(L.logicReconcileDecision_(s, null).action, 'process');
  assert.equal(L.logicReconcileDecision_(s, reservedRow(5)).action, 'process');
  assert.deepEqual({ ...L.logicReconcileDecision_(s,
    paidRow(11, { StripeSessionId: 'cs_test_good' })) },
    { action: 'skip', reason: 'already_paid_same_session' });
  assert.equal(L.logicReconcileDecision_(s,
    paidRow(12, { StripeSessionId: 'cs_test_other' })).action, 'manual_review');
  assert.deepEqual({ ...L.logicReconcileDecision_(s,
    paidRow(13, { PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled' })) },
    { action: 'skip', reason: 'refunded_cancelled_never_resurrect' });
  assert.equal(L.logicReconcileDecision_(
    goodSession({ client_reference_id: '' }), null).action, 'manual_review');
  assert.equal(L.logicReconcileDecision_(
    goodSession({ client_reference_id: 'AEX-LIVE1' }), null).action, 'manual_review');
  assert.equal(L.logicReconcileDecision_(
    goodSession({ livemode: true }), null).reason, 'live_session');
  assert.equal(L.logicReconcileDecision_(
    goodSession({ payment_status: 'unpaid' }), null).reason, 'not_paid');
});

test('email html: table CTA, cancelled refund labels, no session id/placeholder', () => {
  // v2BaseUrl_ reads a property (stubbed empty); link shape still checked.
  const refund = L.v2EmailHtml_('refund', {
    FullName: 'Test Holder', OrderReference: 'AEX-TEST-ABC123',
    EditionNumber: '004/100', Fulfillment: 'Pickup',
    PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled',
  });
  assert.match(refund, /role="presentation"/);
  assert.match(refund, /mso-padding-alt:16px 28px/);
  assert.match(refund, /line-height:20px/);
  assert.match(refund, /Payment: <b>Refunded<\/b>/);
  assert.match(refund, /Registration: <b>Cancelled<\/b>/);
  assert.match(refund, /Fulfillment: <b>Cancelled<\/b> \(was Pickup\)/);
  assert.match(refund, /not valid for pickup or entry/);
  assert.doesNotMatch(refund, /placeholder|cs_test|cs_live/i);
  const recovery = L.v2EmailHtml_('recovery', {
    FullName: 'Test Holder', OrderReference: 'AEX-TEST-ABC123',
    EditionNumber: '004/100', PaymentStatus: 'Paid',
    RegistrationStatus: 'Incomplete',
  });
  assert.match(recovery, /Complete your registration/);
  assert.match(recovery, /passport=resume&ref=AEX-TEST-ABC123/);
  assert.equal(L.v2EmailSubject_('confirmation'), 'Your AEX Passport is confirmed');
  assert.equal(L.v2EmailSubject_('refund'), 'Your AEX Passport refund status');
});

test('isolation static checks: no production IDs, no MailApp, props-only config', () => {
  const all = passportGs + codeGs;
  assert.doesNotMatch(all, new RegExp(['174r', 'UENh', 'BQ6S'].join('')));
  assert.doesNotMatch(all, /MailApp|getFoldersByName|PassportRegistrations'(?!,)/);
  assert.doesNotMatch(all, /sk_(live|test)_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]{8,}|re_[A-Za-z0-9]{16,}/);
  for (const name of [
    'SANDBOX_SPREADSHEET_ID', 'SANDBOX_PHOTO_FOLDER_ID', 'ADMIN_TOKEN',
    'PASSPORT_SHARED_SECRET', 'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PRICE_ID',
    'STRIPE_TEST_PRODUCT_ID', 'RESEND_API_KEY', 'RESEND_FROM',
    'BUSINESS_EMAIL', 'PASSPORT_BASE_URL',
  ]) assert.match(all, new RegExp(name), name);
  assert.match(passportGs, /api\.resend\.com\/emails/);
  assert.match(passportGs, /passport@alexanderevansexp\.com/);
  assert.match(passportGs, /LockService\.getScriptLock/);
  assert.match(codeGs, /live_mode_not_enabled_in_sandbox_backend/);
  assert.doesNotMatch(codeGs, /AEXShows|AEXProjects|doGet.*shows/i);
});

test('manifest: minimal scopes, execute-as-deployer, anyone-anonymous webapp', () => {
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.equal(manifest.webapp.executeAs, 'USER_DEPLOYING');
  assert.equal(manifest.webapp.access, 'ANYONE_ANONYMOUS');
  assert.deepEqual(manifest.oauthScopes.sort(), [
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/spreadsheets',
  ]);
});

test('routing: unknown/live actions rejected without touching Google', () => {
  const parse = (out) => JSON.parse(out.getContent());
  assert.equal(parse(L.handlePassportSandbox({ action: 'getShows' })).error,
    'unknown_action');
  assert.equal(parse(L.handlePassportSandbox(
    { action: 'reserve', testMode: false })).error,
    'live_mode_not_enabled_in_sandbox_backend');
  assert.equal(parse(L.doGet()).sandbox, true);
});

test('reserve: empty/invalid email rejected before sheet access', () => {
  const parse = (out) => JSON.parse(out.getContent());
  for (const email of ['', '   ', 'not-an-email', 'a@b']) {
    assert.equal(parse(L.handlePassportSandbox(
      { action: 'reserve', testMode: true, email })).error,
      'valid_email_required', email);
  }
  assert.match(passportGs, /Email: email,/);
  assert.doesNotMatch(passportGs, /Email: d\.email \|\| ''/);
});

test('shipping checkout sandbox: pickup/ship totals, mismatch, refund, duplicate logic', () => {
  const pickup = L.logicValidateStripeSession_(goodSession({ total_details:{amount_shipping:0} }), expected);
  assert.equal(pickup.checkoutFulfillment, 'Pickup');
  const ship = L.logicValidateStripeSession_(goodSession({ amount_total:11500,total_details:{amount_shipping:1500},shipping_details:{name:'Buyer',address:{line1:'1 Test St',city:'Brooklyn',state:'NY',postal_code:'11231',country:'US'}} }), expected);
  assert.equal(ship.ok,true); assert.equal(ship.checkoutFulfillment,'Ship');
  assert.equal(L.logicValidateStripeSession_(goodSession({amount_total:11500,total_details:{amount_shipping:0}}),expected).error,'amount_mismatch');
  assert.equal(L.logicFulfillmentMatchesCheckout_({CheckoutFulfillment:'Pickup'},'Ship').ok,false);
  assert.equal(L.logicValidateRefundCharge_({livemode:false,amount:11500,amount_refunded:11500},11500).ok,true);
  assert.equal(L.logicValidateRefundCharge_({livemode:false,amount:11500,amount_refunded:10000},11500).partial,true);
  assert.equal(L.logicReconcileDecision_(goodSession({amount_total:11500}),paidRow(20,{StripeSessionId:'cs_test_good',CheckoutFulfillment:'Ship'})).reason,'already_paid_same_session');
  assert.match(L.v2EmailHtml_('recovery',{OrderReference:'AEX-TEST-ABC123',CheckoutFulfillment:'Pickup',ShippingFee:0,CheckoutTotal:100}),/Free local pickup/);
});
