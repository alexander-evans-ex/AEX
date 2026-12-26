/**
 * AEEX Passport V2 — ISOLATED SANDBOX backend.
 *
 * Reconciles the repository copy with the deployed Resend/EmailStatus
 * behavior (Dec 23-24, 2026) without touching the Production backend:
 *  - Resend send-only email from passport@alexanderevansexp.com
 *    (RESEND_FROM property may override the display form).
 *  - EmailStatus + Customer/Admin status, provider IDs, timestamps.
 *  - Retry only Failed/Pending, never Sent, never creates a duplicate row.
 *  - Branded black/gold table CTA (Gmail-mobile safe), refund = Cancelled.
 *  - Server validation: $100 pickup / $115 shipping / USD / configured price+product / test mode.
 *  - 100-edition cap under LockService, 30-minute reservations,
 *    editions 001-100 never reused after refund, free waitlist.
 *  - Admin token gate; photos stay private, thumbnail only via adminPhoto.
 *  - Webhook idempotency by Stripe event ID and checkout session ID.
 *  - Refunded/cancelled passports cannot complete, register, resurrect,
 *    be collected, or pass entry verification.
 *  - Missed-webhook reconciliation against Stripe test checkout sessions.
 *
 * Script Properties (Eddy enters values himself; never in code/chat/Git):
 *   SANDBOX_SPREADSHEET_ID, SANDBOX_PHOTO_FOLDER_ID, ADMIN_TOKEN,
 *   PASSPORT_SHARED_SECRET, STRIPE_TEST_SECRET_KEY,
 *   STRIPE_TEST_PRICE_ID, STRIPE_TEST_PRODUCT_ID,
 *   RESEND_API_KEY, RESEND_FROM, BUSINESS_EMAIL, PASSPORT_BASE_URL
 */

var V2_CAPACITY = 100;
var V2_HOLD_MIN = 30;
var V2_AMOUNT_CENTS = 10000;
var V2_SHIPPING_CENTS = 1500;
var V2_PICKUP_TOTAL_CENTS = 10000;
var V2_SHIP_TOTAL_CENTS = 11500;
var V2_CURRENCY = 'usd';
var V2_LIVE_ENABLED = false;
var V2_REG_SHEET = 'PassportRegistrations_TEST';
var V2_WAITLIST_SHEET = 'Waitlist_TEST';
var V2_AUDIT_SHEET = 'AuditLog_TEST';
var V2_POLICY_VERSION = '2026-12-26-standard-v3';
var V2_DEFAULT_FROM = 'Alexander Evans Experience <passport@alexanderevansexp.com>';

var V2_HEADERS = [
  'Timestamp', 'TestMode', 'FullName', 'Email', 'Instagram', 'CityBorough',
  'Fulfillment', 'Address', 'PhotoName', 'PhotoFileId', 'PhotoLink', 'Source',
  'Status', 'OrderStatus', 'PaymentStatus', 'RegistrationStatus',
  'FulfillmentStatus', 'EditionNumber', 'Edition', 'OrderReference',
  'ReservationId', 'ReservationExpiresAt', 'StripeSessionId',
  'TransactionId', 'PaymentVerified', 'TrackingNumber', 'WaitlistFlag',
  'StripeEventIds', 'EditionFlag',
  'EmailStatus', 'CustomerEmailStatus', 'CustomerEmailId',
  'CustomerEmailSentAt', 'AdminEmailStatus', 'AdminEmailId',
  'AdminEmailSentAt', 'LastEmailKind', 'EmailRetryCount', 'LastEmailError',
  'EmailHistory', 'PolicyAccepted', 'PolicyVersion', 'PolicyAcceptedAt',
  'CheckoutFulfillment', 'ShippingFee', 'ShippingCollected',
  'CheckoutTotal', 'ShippingAddress'
];
var V2_WAITLIST_HEADERS = [
  'Timestamp', 'TestMode', 'FullName', 'Email', 'OrderReference',
  'WaitlistFlag', 'Status', 'EmailStatus', 'EmailId', 'EmailSentAt',
  'LastEmailError'
];
var V2_AUDIT_HEADERS = ['Timestamp', 'Actor', 'Action', 'OrderReference', 'Result', 'Detail'];

/* ================= pure decision logic (unit-tested in Node) ================= */

function logicIsRefunded_(r) {
  r = r || {};
  return String(r.PaymentStatus || r.paymentStatus || '') === 'Refunded' ||
    String(r.FulfillmentStatus || r.fulfillmentStatus || '') === 'Cancelled' &&
    String(r.PaymentStatus || r.paymentStatus || '') !== 'Paid';
}
function logicIsCancelled_(r) {
  r = r || {};
  return String(r.PaymentStatus || r.paymentStatus || '') === 'Refunded' ||
    String(r.FulfillmentStatus || r.fulfillmentStatus || '') === 'Cancelled';
}
function logicIsPaid_(r) {
  r = r || {};
  if (logicIsCancelled_(r)) return false;
  return String(r.PaymentStatus || r.paymentStatus || '') === 'Paid' ||
    r.PaymentVerified === true ||
    String(r.PaymentVerified || '').toUpperCase() === 'TRUE';
}
function logicEditionNum_(r) {
  r = r || {};
  var m = String(r.EditionNumber || r.Edition || r.editionNumber || '')
    .match(/(\d+)\s*\/\s*100/) ||
    String(r.EditionNumber || r.editionNumber || '').match(/^(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}
function logicFmtEdition_(n) { return ('00' + n).slice(-3) + '/100'; }
function logicPolicyAcceptance_(d) {
  d = d || {};
  if (d.policyAccepted !== true) return { ok: false, error: 'policy_acceptance_required' };
  if (String(d.policyVersion || '') !== V2_POLICY_VERSION) {
    return { ok: false, error: 'policy_version_mismatch' };
  }
  var at = new Date(d.policyAcceptedAt || '');
  if (isNaN(at.getTime())) return { ok: false, error: 'policy_timestamp_required' };
  if (at.getTime() > Date.now() + 5 * 60000) {
    return { ok: false, error: 'policy_timestamp_in_future' };
  }
  return { ok: true, version: V2_POLICY_VERSION, acceptedAt: at };
}
/** Accept payload policy, or a valid policy already stored at reserve time. */
function logicPolicyForRecord_(d, existing) {
  var fromPayload = logicPolicyAcceptance_(d || {});
  if (fromPayload.ok) return fromPayload;
  existing = existing || {};
  var stored = logicPolicyAcceptance_({
    policyAccepted: existing.PolicyAccepted === true ||
      String(existing.PolicyAccepted || '').toUpperCase() === 'TRUE',
    policyVersion: existing.PolicyVersion,
    policyAcceptedAt: existing.PolicyAcceptedAt
  });
  return stored.ok ? stored : fromPayload;
}
/** Next edition is max-ever-assigned + 1: refunded editions are never reused. */
function logicNextEdition_(rows) {
  var max = 0;
  (rows || []).forEach(function (r) { max = Math.max(max, logicEditionNum_(r)); });
  return max + 1;
}
function logicReservationActive_(r, nowMs) {
  return String(r.PaymentStatus || '') === 'Reserved' &&
    !!r.ReservationExpiresAt &&
    new Date(r.ReservationExpiresAt).getTime() > nowMs;
}
function logicReservationExpired_(r, nowMs) {
  return String(r.PaymentStatus || '') === 'Reserved' &&
    !!r.ReservationExpiresAt &&
    new Date(r.ReservationExpiresAt).getTime() <= nowMs;
}
/**
 * Seats taken against the 100 cap:
 *  - paid (complete or incomplete), and
 *  - refunded rows that consumed an edition (edition never reused), and
 *  - unexpired reservations.
 * Expired/cancelled-unpaid rows release their seat.
 */
function logicCountTaken_(rows, nowMs) {
  var c = 0;
  (rows || []).forEach(function (r) {
    if (logicIsPaid_(r)) c++;
    else if (String(r.PaymentStatus || '') === 'Refunded' && logicEditionNum_(r)) c++;
    else if (logicReservationActive_(r, nowMs)) c++;
  });
  return c;
}
function logicDecideReserve_(rows, nowMs, capacity) {
  var cap = capacity || V2_CAPACITY;
  var taken = logicCountTaken_(rows, nowMs);
  return { allowed: taken < cap, soldOut: taken >= cap, taken: taken, capacity: cap };
}
/** Email retry: only Failed/Pending sides; Sent is never resent. */
function logicEmailRetryDecision_(rec) {
  rec = rec || {};
  function side(s) {
    s = String(s || '');
    if (/^Sent/.test(s)) return 'sent';
    if (/^Failed/.test(s) || /^Pending/.test(s) || s === '') return 'retry';
    return 'retry';
  }
  var customer = side(rec.CustomerEmailStatus);
  var admin = rec.AdminEmailStatus == null || rec.AdminEmailStatus === '' &&
    !rec._adminConfigured ? 'not_configured' : side(rec.AdminEmailStatus);
  return {
    retryCustomer: customer === 'retry',
    retryAdmin: admin === 'retry',
    alreadySent: customer === 'sent' && (admin === 'sent' || admin === 'not_configured')
  };
}
function logicEventSeen_(rows, eventId) {
  if (!eventId) return null;
  var found = null;
  (rows || []).forEach(function (r) {
    if (!found && String(r.StripeEventIds || '').split(',').indexOf(eventId) >= 0) found = r;
  });
  return found;
}

function logicNormalizeFulfillment_(v) {
  return /ship/i.test(String(v || '')) ? 'Ship' :
    (/pickup/i.test(String(v || '')) ? 'Pickup' : '');
}
function logicCheckoutChoice_(session) {
  session = session || {};
  var total = session.amount_total;
  var td = session.total_details || {};
  var sc = session.shipping_cost || {};
  var shipAmt = td.amount_shipping != null ? td.amount_shipping :
    (sc.amount_total != null ? sc.amount_total :
      (typeof total === 'number' ? total - V2_AMOUNT_CENTS : null));
  var details = session.shipping_details || session.collected_information &&
    session.collected_information.shipping_details || null;
  var addr = details && details.address || null;
  var address = '';
  if (addr) address = [details.name, addr.line1, addr.line2, addr.city,
    addr.state, addr.postal_code, addr.country].filter(Boolean).join(', ');
  return {
    checkoutFulfillment: shipAmt === V2_SHIPPING_CENTS ? 'Ship' :
      (shipAmt === 0 ? 'Pickup' : ''),
    shippingFeeCents: shipAmt, shippingCollected: shipAmt === V2_SHIPPING_CENTS,
    checkoutTotalCents: total, shippingAddress: address,
    shippingCountry: addr && addr.country || ''
  };
}
function logicFulfillmentMatchesCheckout_(record, requested) {
  var paidChoice = logicNormalizeFulfillment_(
    record && (record.CheckoutFulfillment || record.checkoutFulfillment));
  if (!paidChoice) return { ok: true, checkoutFulfillment: '' };
  var req = logicNormalizeFulfillment_(requested);
  return req === paidChoice
    ? { ok: true, checkoutFulfillment: paidChoice }
    : { ok: false, error: 'fulfillment_mismatch_checkout_choice',
        checkoutFulfillment: paidChoice };
}
function logicExpectedRefundCents_(record) {
  var total = Number(record && (record.CheckoutTotalCents ||
    record.checkoutTotalCents));
  if (total === V2_PICKUP_TOTAL_CENTS || total === V2_SHIP_TOTAL_CENTS) return total;
  total = Math.round(Number(record && record.CheckoutTotal) * 100);
  if (total === V2_PICKUP_TOTAL_CENTS || total === V2_SHIP_TOTAL_CENTS) return total;
  return logicNormalizeFulfillment_(record &&
    (record.CheckoutFulfillment || record.Fulfillment)) === 'Ship'
    ? V2_SHIP_TOTAL_CENTS : V2_PICKUP_TOTAL_CENTS;
}
/**
 * Validate a retrieved Stripe Checkout Session before marking anything Paid.
 * expected: {amountCents, currency, priceId, productId, orderReference}
 */
function logicValidateStripeSession_(session, expected) {
  expected = expected || {};
  if (!session || session.error) return { ok: false, error: 'session_not_found' };
  if (session.livemode !== false) return { ok: false, error: 'live_session_rejected' };
  if (session.payment_status !== 'paid') return { ok: false, error: 'session_not_paid' };
  var choice = logicCheckoutChoice_(session);
  var base = expected.amountCents || V2_AMOUNT_CENTS;
  if ([base, base + V2_SHIPPING_CENTS].indexOf(session.amount_total) < 0 ||
      choice.shippingFeeCents !== session.amount_total - base ||
      [0, V2_SHIPPING_CENTS].indexOf(choice.shippingFeeCents) < 0) {
    return { ok: false, error: 'amount_mismatch' };
  }
  if (choice.checkoutFulfillment === 'Ship' && choice.shippingCountry &&
      String(choice.shippingCountry).toUpperCase() !== 'US') {
    return { ok: false, error: 'shipping_country_not_supported' };
  }
  if (String(session.currency || '').toLowerCase() !== (expected.currency || V2_CURRENCY)) {
    return { ok: false, error: 'currency_mismatch' };
  }
  if (expected.orderReference && session.client_reference_id &&
      session.client_reference_id !== expected.orderReference) {
    return { ok: false, error: 'order_reference_mismatch' };
  }
  var items = session.line_items && session.line_items.data;
  if (expected.priceId || expected.productId) {
    if (!items || !items.length) return { ok: false, error: 'line_items_missing' };
    var match = items.some(function (it) {
      var price = it.price || {};
      var product = typeof price.product === 'string' ? price.product :
        (price.product && price.product.id);
      if (expected.priceId && price.id !== expected.priceId) return false;
      if (expected.productId && product !== expected.productId) return false;
      return true;
    });
    if (!match) return { ok: false, error: 'price_or_product_mismatch' };
  }
  return Object.assign({ ok: true }, choice);
}
function logicValidateRefundCharge_(charge, expectedTotalCents) {
  if (!charge || charge.error) return { ok: false, error: 'charge_not_found' };
  if (charge.livemode !== false) return { ok: false, error: 'live_charge_rejected' };
  if (!charge.amount_refunded) return { ok: false, error: 'refund_not_verified' };
  var expectedTotal = expectedTotalCents || V2_PICKUP_TOTAL_CENTS;
  if (charge.amount != null &&
      [V2_PICKUP_TOTAL_CENTS, V2_SHIP_TOTAL_CENTS].indexOf(charge.amount) < 0) {
    return { ok: false, error: 'refund_amount_mismatch' };
  }
  if (charge.amount_refunded < expectedTotal) {
    return { ok: false, error: 'partial_refund_manual_review', partial: true,
      expectedTotalCents: expectedTotal };
  }
  return { ok: true, expectedTotalCents: expectedTotal };
}
/**
 * Fulfillment transitions. Refunded/cancelled is terminal: it can never move
 * to Processing / Ready for Pickup / Shipped / Completed (collect/entry).
 */
function logicFulfillmentTransition_(rec, next) {
  rec = rec || {};
  var allowed = ['Not Started', 'Processing', 'Ready for Pickup', 'Shipped', 'Completed', 'Cancelled'];
  if (allowed.indexOf(next) < 0) return { ok: false, error: 'invalid_fulfillment_status' };
  if (logicIsCancelled_(rec)) {
    return next === 'Cancelled'
      ? { ok: true, noop: true }
      : { ok: false, error: 'order_refunded_cancelled' };
  }
  if (next === 'Cancelled') return { ok: true };
  if (!logicIsPaid_(rec)) return { ok: false, error: 'payment_not_verified' };
  var method = String(rec.Fulfillment || '');
  if (next === 'Shipped' && method !== 'Ship') {
    return { ok: false, error: 'shipped_requires_ship_fulfillment' };
  }
  if (next === 'Ready for Pickup' && method !== 'Pickup') {
    return { ok: false, error: 'ready_for_pickup_requires_pickup_fulfillment' };
  }
  if (next === 'Completed') {
    if (String(rec.RegistrationStatus || '') !== 'Complete') {
      return { ok: false, error: 'registration_incomplete' };
    }
    var cur = String(rec.FulfillmentStatus || 'Not Started');
    if (method === 'Pickup' && cur !== 'Ready for Pickup' && cur !== 'Completed') {
      return { ok: false, error: 'not_ready_for_pickup' };
    }
    if (method === 'Ship' && cur !== 'Shipped' && cur !== 'Completed') {
      return { ok: false, error: 'not_shipped' };
    }
  }
  return { ok: true };
}
/** Entry/collection validity: paid + complete + not refunded/cancelled. */
function logicEntryValid_(rec) {
  if (!rec) return { valid: false, reason: 'order_reference_not_found' };
  if (logicIsCancelled_(rec)) return { valid: false, reason: 'order_refunded_cancelled' };
  if (!logicIsPaid_(rec)) return { valid: false, reason: 'payment_not_verified' };
  if (String(rec.RegistrationStatus || '') !== 'Complete') {
    return { valid: false, reason: 'registration_incomplete' };
  }
  return { valid: true, reason: 'ok' };
}
/**
 * Missed-webhook reconciliation decision for one Stripe session.
 * existing = local row matched by client_reference_id or session id, or null.
 * Only 'process' may mark Paid, and only after logicValidateStripeSession_
 * passes on a freshly retrieved session.
 */
function logicReconcileDecision_(session, existing) {
  if (!session) return { action: 'skip', reason: 'session_missing' };
  if (session.livemode !== false) return { action: 'skip', reason: 'live_session' };
  if (session.payment_status !== 'paid') return { action: 'skip', reason: 'not_paid' };
  var ref = session.client_reference_id || '';
  if (!/^AEX-TEST-/.test(ref)) return { action: 'manual_review', reason: 'no_sandbox_order_reference' };
  if (existing && logicIsCancelled_(existing)) {
    return { action: 'skip', reason: 'refunded_cancelled_never_resurrect' };
  }
  if (existing && logicIsPaid_(existing) &&
      String(existing.StripeSessionId || '') === String(session.id || '')) {
    return { action: 'skip', reason: 'already_paid_same_session' };
  }
  if (existing && logicIsPaid_(existing)) {
    return { action: 'manual_review', reason: 'already_paid_different_session' };
  }
  return { action: 'process', reason: existing ? 'reserved_or_unpaid_row' : 'missing_row_recover' };
}

/* ================= configuration (Script Properties only) ================= */

function v2Prop_(name) {
  try {
    return PropertiesService.getScriptProperties().getProperty(name) || '';
  } catch (e) { return ''; }
}
var V2_REQUIRED_PROPS = [
  'SANDBOX_SPREADSHEET_ID', 'SANDBOX_PHOTO_FOLDER_ID', 'ADMIN_TOKEN',
  'PASSPORT_SHARED_SECRET', 'STRIPE_TEST_SECRET_KEY',
  'STRIPE_TEST_PRICE_ID', 'STRIPE_TEST_PRODUCT_ID',
  'RESEND_API_KEY', 'BUSINESS_EMAIL', 'PASSPORT_BASE_URL'
];
function v2MissingProps_(names) {
  return (names || V2_REQUIRED_PROPS).filter(function (n) { return !v2Prop_(n); });
}
function v2ConfigError_(names) {
  var missing = v2MissingProps_(names);
  return missing.length
    ? v2Json_({ ok: false, error: 'sandbox_config_missing', missingProperties: missing })
    : null;
}
function v2BaseUrl_() {
  return String(v2Prop_('PASSPORT_BASE_URL') || '').replace(/\/$/, '');
}
function v2Json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o))
    .setMimeType(ContentService.MimeType.JSON);
}
function v2Esc_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function v2Ref_() {
  var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', s = '';
  var bytes = Utilities.getUuid().replace(/-/g, '');
  for (var i = 0; i < 12; i++) {
    s += chars.charAt(parseInt(bytes.substr(i * 2, 2), 16) % chars.length);
  }
  return 'AEX-TEST-' + s;
}
function v2ConstantTimeEqual_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ================= isolated Sheet access ================= */

function v2Spreadsheet_() {
  var id = v2Prop_('SANDBOX_SPREADSHEET_ID');
  if (!id) throw new Error('sandbox_config_missing:SANDBOX_SPREADSHEET_ID');
  return SpreadsheetApp.openById(id);
}
function v2EnsureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
    return sh;
  }
  var last = Math.max(sh.getLastColumn(), 1);
  var heads = sh.getRange(1, 1, 1, last).getValues()[0].map(String);
  headers.forEach(function (h) {
    if (heads.indexOf(h) < 0) {
      heads.push(h);
      sh.getRange(1, heads.length).setValue(h);
    }
  });
  return sh;
}
function v2RegSheet_() {
  return v2EnsureSheet_(v2Spreadsheet_(), V2_REG_SHEET, V2_HEADERS);
}
function v2Heads_(sh) {
  return sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
    .getValues()[0].map(String);
}
function v2Rows_(sh) {
  var heads = v2Heads_(sh), vals = sh.getDataRange().getValues(), out = [];
  for (var i = 1; i < vals.length; i++) {
    var o = { _row: i + 1 }, empty = true;
    heads.forEach(function (h, j) {
      o[h] = vals[i][j];
      if (vals[i][j] !== '' && vals[i][j] != null) empty = false;
    });
    if (!empty) out.push(o);
  }
  return out;
}
function v2Write_(sh, row, obj) {
  var heads = v2Heads_(sh);
  Object.keys(obj).forEach(function (k) {
    var c = heads.indexOf(k);
    if (c >= 0) sh.getRange(row, c + 1).setValue(obj[k]);
  });
}
function v2Append_(sh, obj) {
  var heads = v2Heads_(sh);
  sh.appendRow(heads.map(function (h) { return obj[h] != null ? obj[h] : ''; }));
  return sh.getLastRow();
}
function v2Find_(rows, key, val) {
  if (!val) return null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][key] || '') === String(val)) return rows[i];
  }
  return null;
}
function v2Audit_(actor, action, ref, result, detail) {
  try {
    var sh = v2EnsureSheet_(v2Spreadsheet_(), V2_AUDIT_SHEET, V2_AUDIT_HEADERS);
    sh.appendRow([new Date(), actor || 'system', action || '', ref || '',
      result || '', String(detail || '').slice(0, 300)]);
  } catch (e) { /* audit must never break the customer flow */ }
}
function v2CleanupExpired_(sh, rows, nowMs) {
  var n = 0;
  rows.forEach(function (r) {
    if (logicReservationExpired_(r, nowMs)) {
      v2Write_(sh, r._row, {
        PaymentStatus: 'Expired', FulfillmentStatus: 'Cancelled',
        Status: 'Reservation Expired', OrderStatus: 'Expired'
      });
      r.PaymentStatus = 'Expired'; r.FulfillmentStatus = 'Cancelled';
      n++;
    }
  });
  return n;
}
function v2AssignEdition_(sh, row, rec, rows) {
  var existing = logicEditionNum_(rec);
  if (existing) return rec.EditionNumber || logicFmtEdition_(existing);
  var n = logicNextEdition_(rows);
  if (n > V2_CAPACITY) return '';
  var e = logicFmtEdition_(n);
  v2Write_(sh, row, { EditionNumber: e, Edition: e });
  rec.EditionNumber = e; rec.Edition = e;
  return e;
}

/* ================= Stripe (test mode only) ================= */

function v2StripeGet_(path) {
  var key = v2Prop_('STRIPE_TEST_SECRET_KEY');
  if (!key) return null;
  if (key.indexOf('sk_test_') !== 0 && key.indexOf('rk_test_') !== 0) {
    return { error: { message: 'stripe_key_is_not_a_test_key' } };
  }
  var r = UrlFetchApp.fetch('https://api.stripe.com/v1/' + path, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + key },
    muteHttpExceptions: true
  });
  try { return JSON.parse(r.getContentText()); } catch (e) { return null; }
}
function v2RetrieveSession_(sessionId) {
  return v2StripeGet_('checkout/sessions/' + encodeURIComponent(sessionId) +
    '?expand[]=line_items');
}
function v2ExpectedSession_(ref) {
  return {
    amountCents: V2_AMOUNT_CENTS,
    currency: V2_CURRENCY,
    priceId: v2Prop_('STRIPE_TEST_PRICE_ID'),
    productId: v2Prop_('STRIPE_TEST_PRODUCT_ID'),
    orderReference: ref || ''
  };
}

/* ================= email (Resend send-only) ================= */

function v2EmailSubject_(kind) {
  return {
    confirmation: 'Your AEX Passport is confirmed',
    recovery: 'Complete your registration',
    incomplete: 'Complete your registration',
    waitlist: 'You are on the AEX Passport waitlist',
    refund: 'Your AEX Passport refund status'
  }[kind] || 'AEX Passport';
}
function v2EmailHtml_(kind, rec) {
  var ref = rec.OrderReference || '';
  var ed = rec.EditionNumber || rec.Edition || '—';
  var link = v2BaseUrl_() + '/?passport=' +
    (kind === 'recovery' || kind === 'incomplete' ? 'resume' : 'confirmed') +
    '&ref=' + encodeURIComponent(ref);
  var title = v2EmailSubject_(kind);
  var body = {
    confirmation: 'Welcome to the edition of 100. Keep your order reference safe.',
    recovery: 'Payment received — you will not be asked to pay again. Please complete your registration (photo and city; fulfillment must match your Stripe checkout choice).',
    incomplete: 'Payment received — you will not be asked to pay again. Please complete your registration.',
    waitlist: 'All 100 passports are currently paid or reserved. No payment was taken. We will email you if a place opens.',
    refund: 'Your payment has been refunded and fulfillment is cancelled. This passport is not valid for pickup or entry. No further action is needed. Refund timing depends on your bank.'
  }[kind] || '';
  var refunded = kind === 'refund' || logicIsCancelled_(rec);
  var detail = 'Edition: <b>' + v2Esc_(ed) + '</b><br>Order reference: <b>' +
    v2Esc_(ref) + '</b>';
  if (refunded) {
    detail += '<br>Payment: <b>Refunded</b><br>Registration: <b>Cancelled</b>' +
      '<br>Fulfillment: <b>Cancelled</b>' +
      (rec.Fulfillment ? ' (was ' + v2Esc_(rec.Fulfillment) + ')' : '');
  } else {
    detail += (rec.PaymentStatus ? '<br>Payment: ' + v2Esc_(rec.PaymentStatus) : '') +
      (rec.RegistrationStatus ? '<br>Registration: ' + v2Esc_(rec.RegistrationStatus) : '') +
      (rec.Fulfillment ? '<br>Fulfillment: ' + v2Esc_(rec.Fulfillment) +
        (rec.FulfillmentStatus ? ' (' + v2Esc_(rec.FulfillmentStatus) + ')' : '') : '');
  }
  var checkoutChoice = logicNormalizeFulfillment_(
    rec.CheckoutFulfillment || rec.Fulfillment);
  if (checkoutChoice) {
    var shipFee = rec.ShippingFee != null && rec.ShippingFee !== ''
      ? Number(rec.ShippingFee) : (checkoutChoice === 'Ship' ? 15 : 0);
    var checkoutTotal = rec.CheckoutTotal != null && rec.CheckoutTotal !== ''
      ? Number(rec.CheckoutTotal) : (checkoutChoice === 'Ship' ? 115 : 100);
    detail += '<br>Checkout choice: <b>' +
      (checkoutChoice === 'Ship' ? 'Shipping' : 'Free local pickup') +
      '</b><br>Shipping: <b>$' + shipFee.toFixed(2) +
      '</b><br>Total paid: <b>$' + checkoutTotal.toFixed(2) + '</b>';
  }
  var cta = (kind === 'recovery' || kind === 'incomplete')
    ? 'Complete your registration' : 'View confirmation';
  var button = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
    'align="center" style="margin:24px auto;border-collapse:separate"><tr>' +
    '<td align="center" bgcolor="#d4af5f" style="border-radius:999px;' +
    'background:#d4af5f;mso-padding-alt:16px 28px">' +
    '<a href="' + link + '" target="_blank" style="display:inline-block;' +
    'padding:16px 28px;font-family:Georgia,serif;font-size:16px;' +
    'line-height:20px;font-weight:bold;color:#000000;text-decoration:none;' +
    'border-radius:999px">' + cta + '</a></td></tr></table>';
  var footer = refunded
    ? 'This passport is cancelled and is not valid for pickup or entry.'
    : 'Pickup: JBL SoHo, Feb 10–15, 2027; hours by email. Shipping: $15 ' +
      'tracked with signature, collected at Stripe checkout; free local pickup. ' +
      'Support: alexanderevansco@gmail.com.';
  return '<div style="background:#050505;color:#f5ead2;font-family:Georgia,serif;' +
    'padding:24px 12px"><div style="max-width:560px;margin:auto;' +
    'border:1px solid #b08d3e;padding:32px 24px;background:#0b0b0b">' +
    '<p style="color:#d4af5f;letter-spacing:3px">AEX PASSPORT</p>' +
    '<h1 style="color:#d4af5f;line-height:1.2">' + v2Esc_(title) + '</h1>' +
    '<p>' + v2Esc_(rec.FullName || '') + '</p>' +
    '<p style="line-height:1.5">' + body + '</p>' +
    '<p style="line-height:1.6">' + detail + '</p>' + button +
    '<p style="color:#cbbd97;font-size:13px;line-height:1.5">' + footer +
    '</p></div></div>';
}
function v2ResendSend_(to, subject, html, idempotencyKey) {
  var key = v2Prop_('RESEND_API_KEY');
  if (!key) return { ok: false, error: 'resend_not_configured' };
  if (!to || !/@/.test(to)) return { ok: false, error: 'recipient_missing' };
  try {
    var r = UrlFetchApp.fetch('https://api.resend.com/emails', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: 'Bearer ' + key,
        'Idempotency-Key': idempotencyKey
      },
      payload: JSON.stringify({
        from: v2Prop_('RESEND_FROM') || V2_DEFAULT_FROM,
        to: [to],
        subject: subject,
        html: html
      }),
      muteHttpExceptions: true
    });
    var code = r.getResponseCode();
    var parsed = {};
    try { parsed = JSON.parse(r.getContentText()); } catch (e) {}
    if (code >= 200 && code < 300 && parsed.id) return { ok: true, id: parsed.id };
    return { ok: false, error: 'resend_http_' + code + ':' +
      String((parsed && (parsed.message || parsed.name)) || '').slice(0, 120) };
  } catch (e) {
    return { ok: false, error: 'resend_exception:' + String(e).slice(0, 120) };
  }
}
/**
 * Send customer + admin copies for a kind, tracking each side separately.
 * A side already Sent for this kind is never resent (duplicate prevention).
 * opts: {onlyCustomer, onlyAdmin, retrySuffix}
 */
function v2SendTrackedEmail_(sh, row, rec, kind, opts) {
  opts = opts || {};
  var now = new Date();
  var updates = { LastEmailKind: kind };
  var sameKind = String(rec.LastEmailKind || '') === kind;
  var customerSent = sameKind && /^Sent/.test(String(rec.CustomerEmailStatus || ''));
  var adminSent = sameKind && /^Sent/.test(String(rec.AdminEmailStatus || ''));
  var errors = [];

  if (!opts.onlyAdmin && !customerSent) {
    var c = v2ResendSend_(rec.Email, v2EmailSubject_(kind),
      v2EmailHtml_(kind, rec),
      'aex-passport-' + kind + '-' + rec.OrderReference + (opts.retrySuffix || ''));
    if (c.ok) {
      updates.CustomerEmailStatus = 'Sent (' + kind + ')';
      updates.CustomerEmailId = c.id;
      updates.CustomerEmailSentAt = now;
    } else {
      updates.CustomerEmailStatus = 'Failed (' + kind + ')';
      errors.push('customer:' + c.error);
    }
  }
  var business = v2Prop_('BUSINESS_EMAIL');
  if (!opts.onlyCustomer && business && !adminSent) {
    var adminHtml = '<div style="font-family:Georgia,serif">' +
      '<p><b>AEX Passport sandbox — ' + v2Esc_(kind) + '</b></p>' +
      '<p>Order: ' + v2Esc_(rec.OrderReference) +
      '<br>Edition: ' + v2Esc_(rec.EditionNumber || rec.Edition || '—') +
      '<br>Name: ' + v2Esc_(rec.FullName || '') +
      '<br>Email: ' + v2Esc_(rec.Email || '') +
      '<br>Payment: ' + v2Esc_(rec.PaymentStatus || '') +
      '<br>Registration: ' + v2Esc_(rec.RegistrationStatus || '') +
      '<br>Fulfillment: ' + v2Esc_(rec.Fulfillment || '') + ' / ' +
      v2Esc_(rec.FulfillmentStatus || '') + '</p></div>';
    var a = v2ResendSend_(business,
      '[AEX Passport sandbox] ' + kind + ' ' + rec.OrderReference, adminHtml,
      'aex-passport-admin-' + kind + '-' + rec.OrderReference + (opts.retrySuffix || ''));
    if (a.ok) {
      updates.AdminEmailStatus = 'Sent (' + kind + ')';
      updates.AdminEmailId = a.id;
      updates.AdminEmailSentAt = now;
    } else {
      updates.AdminEmailStatus = 'Failed (' + kind + ')';
      errors.push('admin:' + a.error);
    }
  }
  var custFinal = updates.CustomerEmailStatus || rec.CustomerEmailStatus || '';
  var adminFinal = updates.AdminEmailStatus || rec.AdminEmailStatus || '';
  updates.EmailStatus =
    (/^Failed/.test(custFinal) || /^Failed/.test(adminFinal)) ? 'Failed' :
    (/^Sent/.test(custFinal) ? 'Sent' : 'Pending');
  updates.LastEmailError = errors.join('; ');
  updates.EmailHistory = (String(rec.EmailHistory || '') + '\n' +
    now.toISOString() + ' ' + kind + ' ' + updates.EmailStatus +
    (errors.length ? ' (' + errors.join('; ') + ')' : '')).trim();
  v2Write_(sh, row, updates);
  Object.keys(updates).forEach(function (k) { rec[k] = updates[k]; });
  return { ok: errors.length === 0, errors: errors, emailStatus: updates.EmailStatus };
}

/* ================= private photo storage ================= */

function v2SavePhoto_(data, ref) {
  if (!data.photoBase64) return { name: data.photoName || '', fileId: '', link: '' };
  var folderId = v2Prop_('SANDBOX_PHOTO_FOLDER_ID');
  if (!folderId) throw new Error('sandbox_config_missing:SANDBOX_PHOTO_FOLDER_ID');
  var mime = String(data.photoMimeType || 'image/jpeg');
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('photo_type_not_allowed');
  var bytes = Utilities.base64Decode(String(data.photoBase64).replace(/^data:[^;]+;base64,/, ''));
  if (bytes.length > 8 * 1024 * 1024) throw new Error('photo_too_large');
  var folder = DriveApp.getFolderById(folderId);
  var blob = Utilities.newBlob(bytes, mime,
    (ref || 'passport') + '-' + String(data.photoName || 'photo.jpg')
      .replace(/[^\w.\- ]/g, ''));
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  return { name: data.photoName || file.getName(), fileId: file.getId(), link: file.getUrl() };
}

/* ================= customer actions ================= */

function v2Reserve_(d) {
  var email = String((d && d.email) || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return v2Json_({ ok: false, error: 'valid_email_required' });
  }
  var policy = logicPolicyAcceptance_(d);
  if (!policy.ok) return v2Json_({ ok: false, error: policy.error });
  var cfg = v2ConfigError_(['SANDBOX_SPREADSHEET_ID']);
  if (cfg) return cfg;
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var rows = v2Rows_(sh);
    var now = Date.now();
    v2CleanupExpired_(sh, rows, now);
    var decision = logicDecideReserve_(rows, now, V2_CAPACITY);
    if (!decision.allowed) {
      return v2Json_({ ok: false, soldOut: true, capacity: V2_CAPACITY });
    }
    var ref = v2Ref_();
    var exp = new Date(now + V2_HOLD_MIN * 60000);
    v2Append_(sh, {
      Timestamp: new Date(), TestMode: true, Email: email,
      Source: 'reserve', Status: 'Reserved', OrderStatus: 'Reserved',
      PaymentStatus: 'Reserved', RegistrationStatus: 'Incomplete',
      FulfillmentStatus: 'Not Started', OrderReference: ref,
      ReservationId: ref, ReservationExpiresAt: exp, WaitlistFlag: false,
      PolicyAccepted: true, PolicyVersion: policy.version,
      PolicyAcceptedAt: policy.acceptedAt, EmailStatus: 'Pending'
    });
    v2Audit_('customer', 'reserve', ref, 'ok', 'holdMinutes=' + V2_HOLD_MIN);
    return v2Json_({
      ok: true, orderReference: ref,
      reservationExpiresAt: exp.toISOString(), holdMinutes: V2_HOLD_MIN
    });
  } finally { lock.releaseLock(); }
}

function v2Waitlist_(d) {
  var cfg = v2ConfigError_(['SANDBOX_SPREADSHEET_ID']);
  if (cfg) return cfg;
  var name = String(d.fullName || '').trim();
  var email = String(d.email || '').trim();
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return v2Json_({ ok: false, error: 'name_and_valid_email_required' });
  }
  var sh = v2EnsureSheet_(v2Spreadsheet_(), V2_WAITLIST_SHEET, V2_WAITLIST_HEADERS);
  var existing = v2Find_(v2Rows_(sh), 'Email', email);
  if (existing) {
    return v2Json_({ ok: true, duplicate: true, orderReference: existing.OrderReference });
  }
  var ref = v2Ref_();
  var row = v2Append_(sh, {
    Timestamp: new Date(), TestMode: true, FullName: name, Email: email,
    OrderReference: ref, WaitlistFlag: true, Status: 'Waitlisted',
    EmailStatus: 'Pending'
  });
  var sent = v2ResendSend_(email, v2EmailSubject_('waitlist'),
    v2EmailHtml_('waitlist', { FullName: name, OrderReference: ref }),
    'aex-passport-waitlist-' + ref);
  v2Write_(sh, row, sent.ok
    ? { EmailStatus: 'Sent', EmailId: sent.id, EmailSentAt: new Date(), LastEmailError: '' }
    : { EmailStatus: 'Failed', LastEmailError: sent.error });
  v2Audit_('customer', 'waitlist', ref, 'ok', 'email=' + (sent.ok ? 'sent' : 'failed'));
  return v2Json_({ ok: true, orderReference: ref, waitlisted: true });
}

function v2Public_(r) {
  var cancelled = logicIsCancelled_(r);
  return {
    fullName: r.FullName || '',
    email: r.Email || '',
    editionNumber: r.EditionNumber || r.Edition || '',
    orderReference: r.OrderReference || '',
    fulfillment: r.Fulfillment || '',
    checkoutFulfillment: r.CheckoutFulfillment || '',
    shippingFee: r.ShippingFee === '' || r.ShippingFee == null ? null : Number(r.ShippingFee),
    shippingCollected: r.ShippingCollected === true || String(r.ShippingCollected).toUpperCase() === 'TRUE',
    checkoutTotal: r.CheckoutTotal === '' || r.CheckoutTotal == null ? null : Number(r.CheckoutTotal),
    paymentStatus: cancelled ? 'Refunded'
      : (r.PaymentStatus || (logicIsPaid_(r) ? 'Paid' : 'Unpaid')),
    registrationStatus: cancelled ? 'Cancelled' : (r.RegistrationStatus || ''),
    fulfillmentStatus: cancelled ? 'Cancelled' : (r.FulfillmentStatus || ''),
    validForEntry: logicEntryValid_(r).valid
  };
}
function v2GetConfirmation_(d) {
  var cfg = v2ConfigError_(['SANDBOX_SPREADSHEET_ID']);
  if (cfg) return cfg;
  var r = v2Find_(v2Rows_(v2RegSheet_()), 'OrderReference',
    d.orderReference || d.ref);
  if (!r) return v2Json_({ ok: false, error: 'order_reference_not_found' });
  return v2Json_({ ok: true, record: v2Public_(r) });
}

function v2ValidateForm_(d, existing) {
  existing = existing || {};
  var name = String(d.fullName || d.name || existing.FullName || '').trim();
  var email = String(d.email || d.Email || existing.Email || '').trim();
  var city = String(d.city || d.cityBorough || existing.CityBorough || '').trim();
  var ful = String(d.fulfillment || d.delivery || existing.Fulfillment || 'Pickup');
  if (!name) return 'full_name_required';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'valid_email_required';
  if (!city) return 'city_required';
  if (!/pickup|ship/i.test(ful)) return 'fulfillment_required';
  var match = logicFulfillmentMatchesCheckout_(existing, ful);
  if (!match.ok) return match.error;
  if (/ship/i.test(ful) &&
      !String(d.address || existing.Address || existing.ShippingAddress || '').trim()) {
    return 'shipping_address_required';
  }
  if (!d.photoBase64 && !existing.PhotoFileId && !existing.PhotoLink) {
    return 'photo_required';
  }
  return '';
}
function v2FormObj_(d, existing, ref) {
  var ful = logicNormalizeFulfillment_(d.fulfillment || d.delivery ||
    existing.CheckoutFulfillment || existing.Fulfillment) || 'Pickup';
  var photo = v2SavePhoto_(d, ref);
  return {
    FullName: String(d.fullName || d.name || existing.FullName || '').trim(),
    Email: String(d.email || d.Email || existing.Email || '').trim(),
    Instagram: d.instagram || existing.Instagram || '',
    CityBorough: d.city || d.cityBorough || existing.CityBorough || '',
    Fulfillment: ful,
    Address: ful === 'Ship' ? String(d.address || existing.Address || existing.ShippingAddress || '').trim() : '',
    PhotoName: photo.name || existing.PhotoName || '',
    PhotoFileId: photo.fileId || existing.PhotoFileId || '',
    PhotoLink: photo.link || existing.PhotoLink || '',
    RegistrationStatus: 'Complete',
    Status: 'Registered',
    PolicyAccepted: true,
    PolicyVersion: V2_POLICY_VERSION,
    PolicyAcceptedAt: (logicPolicyForRecord_(d, existing).acceptedAt ||
      existing.PolicyAcceptedAt || '')
  };
}

function v2Complete_(d) {
  var cfg = v2ConfigError_(['SANDBOX_SPREADSHEET_ID', 'SANDBOX_PHOTO_FOLDER_ID']);
  if (cfg) return cfg;
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var rows = v2Rows_(sh);
    var r = v2Find_(rows, 'OrderReference', d.orderReference);
    if (!r) return v2Json_({ ok: false, error: 'order_reference_not_found' });
    if (logicIsCancelled_(r)) {
      return v2Json_({ ok: false, error: 'order_refunded_cancelled' });
    }
    if (!logicIsPaid_(r)) {
      return v2Json_({ ok: false, error: 'payment_not_verified' });
    }
    if (String(r.RegistrationStatus) === 'Complete') {
      return v2Json_({
        ok: true, duplicate: true, orderReference: r.OrderReference,
        editionNumber: r.EditionNumber || r.Edition, record: v2Public_(r)
      });
    }
    var policy = logicPolicyForRecord_(d, r);
    if (!policy.ok) return v2Json_({ ok: false, error: policy.error });
    var err = v2ValidateForm_(d, r);
    if (err) return v2Json_({ ok: false, error: err });
    if (r.Email && d.email &&
        String(r.Email).toLowerCase() !== String(d.email).trim().toLowerCase()) {
      return v2Json_({ ok: false, error: 'email_mismatch' });
    }
    var obj = v2FormObj_(d, r, r.OrderReference);
    obj.PaymentStatus = 'Paid';
    obj.PaymentVerified = true;
    obj.OrderStatus = 'Paid';
    obj.FulfillmentStatus =
      (r.FulfillmentStatus && r.FulfillmentStatus !== 'Cancelled')
        ? r.FulfillmentStatus : 'Not Started';
    v2Write_(sh, r._row, obj);
    var rec = Object.assign({}, r, obj);
    if (!rec.EditionNumber) rec.EditionNumber = v2AssignEdition_(sh, r._row, rec, rows);
    v2SendTrackedEmail_(sh, r._row, rec, 'confirmation');
    v2Audit_('customer', 'completeRegistration', r.OrderReference, 'ok',
      'fulfillment=' + rec.Fulfillment);
    return v2Json_({
      ok: true, orderReference: r.OrderReference,
      editionNumber: rec.EditionNumber, record: v2Public_(rec)
    });
  } finally { lock.releaseLock(); }
}

/**
 * Apply a server-verified paid session to a row. Caller holds the lock and
 * has already run logicValidateStripeSession_. Idempotent by session ID:
 * an already-paid row with the same session gets no new edition/email.
 */
function v2ApplyPaidSession_(sh, rows, session, eventId, source) {
  var ref = session.client_reference_id || '';
  var rec = v2Find_(rows, 'OrderReference', ref) ||
    v2Find_(rows, 'StripeSessionId', session.id);
  if (rec && logicIsCancelled_(rec)) {
    return { ok: true, refunded: true, duplicate: true, record: rec };
  }
  if (rec && logicIsPaid_(rec) &&
      String(rec.StripeSessionId || '') === String(session.id)) {
    return { ok: true, duplicate: true, record: rec };
  }
  var choice = logicCheckoutChoice_(session);
  var email = (session.customer_details && session.customer_details.email) ||
    session.customer_email || (rec && rec.Email) || '';
  var name = (session.customer_details && session.customer_details.name) ||
    (rec && rec.FullName) || '';
  var complete = rec && String(rec.RegistrationStatus) === 'Complete';
  var eventIds = String((rec && rec.StripeEventIds) || '');
  if (eventId && eventIds.split(',').indexOf(eventId) < 0) {
    eventIds += (eventIds ? ',' : '') + eventId;
  }
  var obj = {
    Timestamp: (rec && rec.Timestamp) || new Date(),
    TestMode: true,
    FullName: name,
    Email: email,
    Source: source || 'stripe-webhook',
    Status: complete ? 'Registered' : 'Paid — Registration Incomplete',
    OrderStatus: 'Paid',
    StripeSessionId: session.id,
    PaymentVerified: true,
    TransactionId: session.payment_intent || (rec && rec.TransactionId) || '',
    PaymentStatus: 'Paid',
    RegistrationStatus: complete ? 'Complete' : 'Incomplete',
    FulfillmentStatus: (rec && rec.FulfillmentStatus &&
      rec.FulfillmentStatus !== 'Cancelled') ? rec.FulfillmentStatus : 'Not Started',
    OrderReference: ref || (rec && rec.OrderReference),
    ReservationId: ref || (rec && rec.OrderReference),
    StripeEventIds: eventIds,
    Fulfillment: complete ? (rec.Fulfillment || choice.checkoutFulfillment)
      : choice.checkoutFulfillment,
    CheckoutFulfillment: choice.checkoutFulfillment,
    ShippingFee: choice.shippingFeeCents / 100,
    ShippingCollected: choice.shippingCollected,
    CheckoutTotal: choice.checkoutTotalCents / 100,
    ShippingAddress: choice.shippingAddress || (rec && rec.ShippingAddress) || '',
    Address: choice.checkoutFulfillment === 'Ship'
      ? (choice.shippingAddress || (rec && rec.Address) || '')
      : ((rec && rec.Address) || '')
  };
  var row;
  if (rec) { v2Write_(sh, rec._row, obj); row = rec._row; }
  else { row = v2Append_(sh, obj); rec = { _row: row }; rows.push(rec); }
  var full = Object.assign({}, rec, obj, { _row: row });
  full.EditionNumber = v2AssignEdition_(sh, row, full, rows);
  if (!full.EditionNumber) {
    v2Write_(sh, row, {
      EditionFlag: 'PAID BUT EDITION EXHAUSTED — manual review, do not fulfill'
    });
    v2Audit_('system', 'edition_exhausted', full.OrderReference, 'manual_review', '');
  }
  Object.keys(full).forEach(function (k) { rec[k] = full[k]; });
  return { ok: true, duplicate: false, record: full, row: row, complete: complete };
}

function v2Register_(d) {
  var cfg = v2ConfigError_([
    'SANDBOX_SPREADSHEET_ID', 'SANDBOX_PHOTO_FOLDER_ID',
    'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PRICE_ID', 'STRIPE_TEST_PRODUCT_ID'
  ]);
  if (cfg) return cfg;
  var sid = d.stripeSessionId || d.session_id || d.checkoutSessionId || '';
  if (!sid) return v2Json_({ ok: false, error: 'stripe_session_required' });
  var session = v2RetrieveSession_(sid);
  var ref = (session && session.client_reference_id) || d.orderReference || '';
  var verdict = logicValidateStripeSession_(session, v2ExpectedSession_(ref));
  if (!verdict.ok) {
    return v2Json_({ ok: false, error: verdict.error, orderReference: ref });
  }
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var rows = v2Rows_(sh);
    var existing = v2Find_(rows, 'OrderReference', ref) ||
      v2Find_(rows, 'StripeSessionId', sid);
    if (existing && logicIsCancelled_(existing)) {
      return v2Json_({ ok: false, error: 'order_refunded_cancelled', orderReference: ref });
    }
    var sessionEmail = session.customer_details && session.customer_details.email;
    if (sessionEmail && d.email &&
        String(sessionEmail).toLowerCase() !== String(d.email).trim().toLowerCase()) {
      return v2Json_({ ok: false, error: 'email_mismatch', orderReference: ref });
    }
    var policy = logicPolicyForRecord_(d, existing || {});
    if (!policy.ok) {
      return v2Json_({ ok: false, error: policy.error, orderReference: ref });
    }
    var err = v2ValidateForm_(d, existing || {});
    if (err) return v2Json_({ ok: false, error: err, orderReference: ref });
    var applied = v2ApplyPaidSession_(sh, rows, session, '', 'register');
    var rec = applied.record;
    if (String(rec.RegistrationStatus) !== 'Complete') {
      var obj = v2FormObj_(d, rec, ref);
      v2Write_(sh, applied.row || rec._row, obj);
      rec = Object.assign({}, rec, obj);
    }
    if (!applied.duplicate) {
      v2SendTrackedEmail_(sh, applied.row || rec._row, rec, 'confirmation');
    }
    v2Audit_('customer', 'register', ref, 'ok',
      applied.duplicate ? 'duplicate' : 'paid+complete');
    return v2Json_({
      ok: true, duplicate: !!applied.duplicate, orderReference: ref,
      editionNumber: rec.EditionNumber || rec.Edition, record: v2Public_(rec)
    });
  } finally { lock.releaseLock(); }
}

/* ================= webhook (forwarded by Vercel after signature check) ================= */

function v2Webhook_(d) {
  var cfg = v2ConfigError_([
    'SANDBOX_SPREADSHEET_ID', 'PASSPORT_SHARED_SECRET',
    'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_PRICE_ID', 'STRIPE_TEST_PRODUCT_ID'
  ]);
  if (cfg) return cfg;
  if (!v2ConstantTimeEqual_(d.sharedSecret, v2Prop_('PASSPORT_SHARED_SECRET'))) {
    return v2Json_({ ok: false, error: 'bad_shared_secret' });
  }
  if (d.testMode !== true) {
    return v2Json_({ ok: false, error: 'live_mode_not_enabled_in_sandbox_backend' });
  }
  if (['checkout.session.completed', 'charge.refunded'].indexOf(d.eventType) < 0) {
    return v2Json_({ ok: true, ignored: true });
  }
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var rows = v2Rows_(sh);
    var dup = logicEventSeen_(rows, d.eventId);
    if (dup) {
      return v2Json_({ ok: true, duplicate: true, orderReference: dup.OrderReference });
    }

    if (d.eventType === 'charge.refunded') {
      var charge = v2StripeGet_('charges/' + encodeURIComponent(d.chargeId || ''));
      var rr = v2Find_(rows, 'TransactionId',
          (charge && charge.payment_intent) || d.paymentIntentId) ||
        v2Find_(rows, 'OrderReference', d.clientReferenceId);
      var chargeVerdict = logicValidateRefundCharge_(charge,
        logicExpectedRefundCents_(rr || {}));
      if (!chargeVerdict.ok) {
        if (rr && chargeVerdict.partial) {
          v2Write_(sh, rr._row, {
            EditionFlag: 'PARTIAL REFUND — manual review, fulfillment held'
          });
          v2Audit_('stripe-webhook', 'charge.refunded', rr.OrderReference,
            'partial_refund_manual_review', '');
        }
        return v2Json_({ ok: false, error: chargeVerdict.error });
      }
      if (!rr) return v2Json_({ ok: false, error: 'refunded_order_not_found' });
      var eventIds = String(rr.StripeEventIds || '');
      if (d.eventId && eventIds.split(',').indexOf(d.eventId) < 0) {
        eventIds += (eventIds ? ',' : '') + d.eventId;
      }
      var refundObj = {
        PaymentStatus: 'Refunded', FulfillmentStatus: 'Cancelled',
        RegistrationStatus: 'Cancelled', OrderStatus: 'Refunded',
        Status: 'Refunded',
        EditionFlag: 'Refunded — edition NOT reused',
        StripeEventIds: eventIds
      };
      v2Write_(sh, rr._row, refundObj);
      var rrec = Object.assign({}, rr, refundObj);
      // A refund email is a new kind: force past any prior-kind Sent state.
      rrec.LastEmailKind = '';
      v2SendTrackedEmail_(sh, rr._row, rrec, 'refund');
      v2Audit_('stripe-webhook', 'charge.refunded', rr.OrderReference, 'ok',
        'edition retained=' + (rr.EditionNumber || rr.Edition || 'none'));
      return v2Json_({
        ok: true, refunded: true, orderReference: rr.OrderReference,
        editionNumber: rr.EditionNumber || rr.Edition || ''
      });
    }

    var session = v2RetrieveSession_(d.sessionId || '');
    var ref = (session && session.client_reference_id) || d.clientReferenceId || '';
    var verdict = logicValidateStripeSession_(session, v2ExpectedSession_(ref));
    if (!verdict.ok) return v2Json_({ ok: false, error: verdict.error });
    var applied = v2ApplyPaidSession_(sh, rows, session, d.eventId, 'stripe-webhook');
    var rec = applied.record;
    if (applied.refunded) {
      v2Audit_('stripe-webhook', 'checkout.session.completed', ref,
        'refunded_never_resurrect', '');
      return v2Json_({
        ok: true, refunded: true, duplicate: true,
        orderReference: rec.OrderReference,
        editionNumber: rec.EditionNumber || rec.Edition || ''
      });
    }
    if (!applied.duplicate && !applied.complete) {
      rec.LastEmailKind = '';
      v2SendTrackedEmail_(sh, applied.row, rec, 'recovery');
    }
    v2Audit_('stripe-webhook', 'checkout.session.completed', ref, 'ok',
      applied.duplicate ? 'duplicate' : 'paid');
    return v2Json_({
      ok: true, duplicate: !!applied.duplicate, orderReference: ref,
      editionNumber: rec.EditionNumber || rec.Edition || '',
      paymentStatus: 'Paid',
      registrationStatus: rec.RegistrationStatus,
      resumeUrl: v2BaseUrl_() + '/?passport=resume&ref=' + encodeURIComponent(ref)
    });
  } finally { lock.releaseLock(); }
}

/* ================= admin (token-gated; frontend masks the input) ================= */

function v2AdminOk_(d) {
  var token = v2Prop_('ADMIN_TOKEN');
  return !!token && v2ConstantTimeEqual_(d.adminToken, token);
}
function v2Admin_(d) {
  var cfg = v2ConfigError_(['SANDBOX_SPREADSHEET_ID', 'ADMIN_TOKEN']);
  if (cfg) return cfg;
  if (!v2AdminOk_(d)) return v2Json_({ ok: false, error: 'invalid_admin_token' });

  if (d.action === 'adminConfigStatus') {
    var status = {};
    V2_REQUIRED_PROPS.concat(['RESEND_FROM']).forEach(function (n) {
      status[n] = v2Prop_(n) ? 'set' : 'missing'; // names only, never values
    });
    return v2Json_({ ok: true, sandbox: true, properties: status });
  }
  if (d.action === 'adminReconcile') return v2Reconcile_(d);

  var sh = v2RegSheet_();
  var rows = v2Rows_(sh);

  if (d.action === 'adminList') {
    var records = rows
      .filter(function (r) { return r.OrderReference || r.Email; })
      .map(function (r) {
        return {
          fullName: r.FullName || '', email: r.Email || '',
          hasPhoto: !!(r.PhotoFileId || r.PhotoLink),
          paymentStatus: r.PaymentStatus || '',
          paymentVerified: String(r.PaymentVerified || ''),
          editionNumber: r.EditionNumber || r.Edition || '',
          orderReference: r.OrderReference || '',
          registrationStatus: r.RegistrationStatus || '',
          fulfillmentStatus: r.FulfillmentStatus || 'Not Started',
          fulfillment: r.Fulfillment || '',
          checkoutFulfillment: r.CheckoutFulfillment || '',
          shippingFee: r.ShippingFee === '' || r.ShippingFee == null ? null : Number(r.ShippingFee),
          shippingCollected: r.ShippingCollected === true || String(r.ShippingCollected).toUpperCase() === 'TRUE',
          checkoutTotal: r.CheckoutTotal === '' || r.CheckoutTotal == null ? null : Number(r.CheckoutTotal),
          trackingNumber: r.TrackingNumber || '',
          emailStatus: r.EmailStatus || '',
          customerEmailStatus: r.CustomerEmailStatus || '',
          adminEmailStatus: r.AdminEmailStatus || '',
          validForEntry: logicEntryValid_(r).valid
          // PhotoLink / Address deliberately not returned in list payloads.
        };
      });
    return v2Json_({ ok: true, records: records });
  }

  var r = v2Find_(rows, 'OrderReference', d.orderReference);
  if (!r) return v2Json_({ ok: false, error: 'order_reference_not_found' });

  if (d.action === 'adminPhoto') {
    var folderId = v2Prop_('SANDBOX_PHOTO_FOLDER_ID');
    if (!folderId) return v2Json_({ ok: false, error: 'sandbox_config_missing', missingProperties: ['SANDBOX_PHOTO_FOLDER_ID'] });
    if (!r.PhotoFileId) return v2Json_({ ok: false, error: 'photo_not_found' });
    var file = DriveApp.getFileById(r.PhotoFileId);
    var parents = file.getParents(), inSandboxFolder = false;
    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) inSandboxFolder = true;
    }
    if (!inSandboxFolder) return v2Json_({ ok: false, error: 'photo_outside_sandbox_folder' });
    var blob = null;
    try { blob = file.getThumbnail(); } catch (e) { blob = null; }
    if (!blob) {
      if (file.getSize() > 1500000) return v2Json_({ ok: false, error: 'photo_too_large_for_thumbnail' });
      blob = file.getBlob();
    }
    return v2Json_({
      ok: true, cacheControl: 'no-store',
      mime: blob.getContentType() || 'image/jpeg',
      data: Utilities.base64Encode(blob.getBytes())
    });
  }

  if (d.action === 'adminVerifyEntry') {
    var verdict = logicEntryValid_(r);
    if (verdict.valid && d.markCollected === true) {
      var transition = logicFulfillmentTransition_(r, 'Completed');
      if (!transition.ok) {
        return v2Json_({
          ok: true, valid: false, reason: transition.error,
          orderReference: r.OrderReference,
          editionNumber: r.EditionNumber || r.Edition || ''
        });
      }
      v2Write_(sh, r._row, { FulfillmentStatus: 'Completed' });
      v2Audit_('admin', 'verifyEntry+collect', r.OrderReference, 'ok', '');
    }
    return v2Json_({
      ok: true, valid: verdict.valid, reason: verdict.reason,
      orderReference: r.OrderReference,
      editionNumber: r.EditionNumber || r.Edition || '',
      paymentStatus: r.PaymentStatus || '',
      registrationStatus: r.RegistrationStatus || '',
      fulfillmentStatus: r.FulfillmentStatus || ''
    });
  }

  if (d.action === 'adminUpdate') {
    var check = logicFulfillmentTransition_(r, d.fulfillmentStatus);
    if (!check.ok) return v2Json_({ ok: false, error: check.error });
    if (d.fulfillmentStatus === 'Shipped' && !String(d.trackingNumber || '').trim()) {
      return v2Json_({ ok: false, error: 'tracking_number_required' });
    }
    v2Write_(sh, r._row, {
      FulfillmentStatus: d.fulfillmentStatus,
      TrackingNumber: d.trackingNumber || r.TrackingNumber || ''
    });
    v2Audit_('admin', 'adminUpdate', r.OrderReference, 'ok',
      'fulfillmentStatus=' + d.fulfillmentStatus);
    return v2Json_({
      ok: true, orderReference: r.OrderReference,
      fulfillmentStatus: d.fulfillmentStatus
    });
  }

  if (d.action === 'adminRetryEmail') {
    var kind = logicIsCancelled_(r) ? 'refund'
      : (logicIsPaid_(r) && String(r.RegistrationStatus) !== 'Complete'
        ? 'recovery' : 'confirmation');
    var probe = Object.assign({}, r, {
      _adminConfigured: !!v2Prop_('BUSINESS_EMAIL')
    });
    // If the last kind differs, the current kind has not been sent yet.
    if (String(r.LastEmailKind || '') !== kind) {
      probe.CustomerEmailStatus = 'Pending';
      probe.AdminEmailStatus = 'Pending';
    }
    var decision = logicEmailRetryDecision_(probe);
    if (decision.alreadySent) {
      return v2Json_({
        ok: false, error: 'email_already_sent_no_retry',
        orderReference: r.OrderReference, kind: kind
      });
    }
    var retryCount = (parseInt(r.EmailRetryCount, 10) || 0) + 1;
    var rec = Object.assign({}, r);
    if (String(r.LastEmailKind || '') !== kind) rec.LastEmailKind = '';
    var sent = v2SendTrackedEmail_(sh, r._row, rec, kind, {
      onlyCustomer: decision.retryCustomer && !decision.retryAdmin,
      onlyAdmin: decision.retryAdmin && !decision.retryCustomer,
      retrySuffix: '-retry' + retryCount
    });
    v2Write_(sh, r._row, { EmailRetryCount: retryCount });
    v2Audit_('admin', 'adminRetryEmail', r.OrderReference,
      sent.ok ? 'ok' : 'failed', 'kind=' + kind + ' attempt=' + retryCount);
    return v2Json_({
      ok: sent.ok, orderReference: r.OrderReference, kind: kind,
      emailStatus: sent.emailStatus, errors: sent.errors
    });
  }

  return v2Json_({ ok: false, error: 'unknown_admin_action' });
}

/* ================= missed-webhook reconciliation ================= */

/**
 * List recent Stripe TEST checkout sessions and recover any paid sandbox
 * order whose webhook was missed (e.g. endpoint created after payment, or
 * Preview protection returned 401 until retries exhausted).
 *
 * Safety: only AEX-TEST- client references are processed; each candidate
 * session is re-retrieved with line items and must pass full server
 * validation ($100 pickup/$115 shipping/USD/price/product/test-mode) before Paid is written.
 * Refunded/cancelled rows are never resurrected. Already-paid same-session
 * rows are skipped, so reruns are idempotent. Every run is audit-logged.
 * Admin-token action; also runnable from the editor as
 * reconcileMissedWebhooksEditor() by the script owner.
 */
function v2Reconcile_(d) {
  var cfg = v2ConfigError_([
    'SANDBOX_SPREADSHEET_ID', 'STRIPE_TEST_SECRET_KEY',
    'STRIPE_TEST_PRICE_ID', 'STRIPE_TEST_PRODUCT_ID'
  ]);
  if (cfg) return cfg;
  var limit = Math.min(Math.max(parseInt(d.limit, 10) || 100, 1), 100);
  var sinceDays = Math.min(Math.max(parseInt(d.sinceDays, 10) || 30, 1), 90);
  var createdGte = Math.floor(Date.now() / 1000) - sinceDays * 86400;
  var list = v2StripeGet_('checkout/sessions?limit=' + limit +
    '&created[gte]=' + createdGte);
  if (!list || !list.data) {
    return v2Json_({ ok: false, error: 'stripe_session_list_unavailable' });
  }
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var summary = { processed: 0, skipped: 0, manualReview: 0, details: [] };
  try {
    var rows = v2Rows_(sh);
    list.data.forEach(function (listed) {
      var existing = v2Find_(rows, 'OrderReference', listed.client_reference_id) ||
        v2Find_(rows, 'StripeSessionId', listed.id);
      var decision = logicReconcileDecision_(listed, existing);
      if (decision.action !== 'process') {
        if (decision.action === 'manual_review') summary.manualReview++;
        else summary.skipped++;
        summary.details.push({
          orderReference: listed.client_reference_id || '',
          action: decision.action, reason: decision.reason
        });
        return;
      }
      var session = v2RetrieveSession_(listed.id);
      var verdict = logicValidateStripeSession_(
        session, v2ExpectedSession_(listed.client_reference_id));
      if (!verdict.ok) {
        summary.manualReview++;
        summary.details.push({
          orderReference: listed.client_reference_id,
          action: 'manual_review', reason: verdict.error
        });
        return;
      }
      var applied = v2ApplyPaidSession_(
        sh, rows, session, 'reconcile_' + session.id, 'reconciliation');
      var rec = applied.record;
      if (!applied.duplicate && !applied.complete && !applied.refunded) {
        rec.LastEmailKind = '';
        v2SendTrackedEmail_(sh, applied.row, rec, 'recovery');
      }
      summary.processed++;
      summary.details.push({
        orderReference: listed.client_reference_id,
        action: applied.duplicate ? 'duplicate' : 'recovered_paid',
        reason: decision.reason,
        editionNumber: rec.EditionNumber || rec.Edition || ''
      });
      rows = v2Rows_(sh);
    });
  } finally { lock.releaseLock(); }
  v2Audit_('admin', 'reconcileMissedWebhooks', '', 'ok',
    'processed=' + summary.processed + ' skipped=' + summary.skipped +
    ' manualReview=' + summary.manualReview);
  return v2Json_(Object.assign({ ok: true }, summary));
}
function reconcileMissedWebhooksEditor() {
  var out = v2Reconcile_({ limit: 100, sinceDays: 30 });
  Logger.log(out.getContent());
  return out.getContent();
}

/* ================= editor setup / maintenance ================= */

/**
 * Run once from the Apps Script editor after Eddy creates the isolated
 * Sheet + Drive folder and enters Script Properties himself.
 * Creates tabs/headers inside the SANDBOX spreadsheet only and reports
 * which property NAMES are set/missing. Never prints values.
 */
function setupSandboxBackend() {
  var missing = v2MissingProps_();
  var lines = ['AEEX Passport isolated sandbox setup'];
  lines.push('properties set: ' + V2_REQUIRED_PROPS
    .filter(function (n) { return v2Prop_(n); }).join(', '));
  lines.push('properties missing: ' + (missing.join(', ') || 'none'));
  if (v2Prop_('SANDBOX_SPREADSHEET_ID')) {
    var ss = v2Spreadsheet_();
    v2EnsureSheet_(ss, V2_REG_SHEET, V2_HEADERS);
    v2EnsureSheet_(ss, V2_WAITLIST_SHEET, V2_WAITLIST_HEADERS);
    v2EnsureSheet_(ss, V2_AUDIT_SHEET, V2_AUDIT_HEADERS);
    lines.push('tabs ready: ' + ss.getSheets()
      .map(function (s) { return s.getName(); }).join(', '));
  }
  if (v2Prop_('SANDBOX_PHOTO_FOLDER_ID')) {
    var folder = DriveApp.getFolderById(v2Prop_('SANDBOX_PHOTO_FOLDER_ID'));
    lines.push('photo folder reachable: ' + folder.getName() +
      ' (keep sharing Private / restricted)');
  }
  var stripeKey = v2Prop_('STRIPE_TEST_SECRET_KEY');
  if (stripeKey) {
    lines.push('stripe key looks like test key: ' +
      (stripeKey.indexOf('sk_test_') === 0 || stripeKey.indexOf('rk_test_') === 0));
  }
  var msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}
function cleanupExpiredReservationsEditor() {
  var sh = v2RegSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var n = v2CleanupExpired_(sh, v2Rows_(sh), Date.now());
    Logger.log('expired reservations released: ' + n);
    return n;
  } finally { lock.releaseLock(); }
}

/* Editor-only sandbox E2E helper: retry failed recovery email for the
   Dec 25 isolated test order without exposing ADMIN_TOKEN outside
   Script Properties. Not routed by the web app. */
function retryIsolatedRecoveryEmailEditor() {
  PropertiesService.getScriptProperties().setProperty(
    'RESEND_FROM', 'Alexander Evans Experience <passport@alexanderevansexp.com>');
  var out = v2Admin_({
    action: 'adminRetryEmail',
    adminToken: v2Prop_('ADMIN_TOKEN'),
    orderReference: 'AEX-TEST-TRV4G9KVJ7NK'
  });
  Logger.log(out.getContent());
  return out.getContent();
}

/* Editor-only sandbox E2E helper: admin list/photo/entry verification
   for Dec 25 isolated order. Logs summary only, never photo data/secrets. */
function adminVerifyIsolatedEditor() {
  var token = v2Prop_('ADMIN_TOKEN');
  var list = JSON.parse(v2Admin_({ action: 'adminList', adminToken: token }).getContent());
  var rec = (list.records || []).filter(function (r) {
    return r.orderReference === 'AEX-TEST-TRV4G9KVJ7NK';
  })[0] || null;
  var photo = JSON.parse(v2Admin_({
    action: 'adminPhoto', adminToken: token,
    orderReference: 'AEX-TEST-TRV4G9KVJ7NK'
  }).getContent());
  var entry = JSON.parse(v2Admin_({
    action: 'adminVerifyEntry', adminToken: token,
    orderReference: 'AEX-TEST-TRV4G9KVJ7NK', markCollected: false
  }).getContent());
  var summary = {
    listOk: !!list.ok, record: rec,
    photoOk: !!photo.ok, photoMime: photo.mime || null,
    photoDataLength: photo.data ? photo.data.length : 0,
    photoError: photo.error || null,
    entry: entry
  };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}

/* Editor-only sandbox E2E helper: simulated duplicate checkout webhook
   with same event/session IDs. Live Stripe resend remains separate. */
function duplicateWebhookIsolatedEditor() {
  var sh = v2RegSheet_();
  function snap() {
    var rows = v2Rows_(sh).filter(function (r) {
      return r.OrderReference === 'AEX-TEST-TRV4G9KVJ7NK';
    });
    var r = rows[0] || {};
    return {
      rowCount: rows.length, edition: r.EditionNumber || '',
      payment: r.PaymentStatus || '', registration: r.RegistrationStatus || '',
      customerEmailId: r.CustomerEmailId || '', adminEmailId: r.AdminEmailId || '',
      emailHistory: r.EmailHistory || ''
    };
  }
  var before = snap();
  var out = JSON.parse(v2Webhook_({
    sharedSecret: v2Prop_('PASSPORT_SHARED_SECRET'), testMode: true,
    eventType: 'checkout.session.completed',
    eventId: 'evt_1UqYNbQDQ6Nh8WgnkwHnVVM7',
    sessionId: 'cs_test_a0bqD8zYdjzBeZgruz0Np0MSUu409o0GxCUX6pwCZJxSEbcRTPj80hoHbC',
    clientReferenceId: 'AEX-TEST-TRV4G9KVJ7NK'
  }).getContent());
  var summary = { before: before, result: out, after: snap() };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}

/* Editor-only sandbox E2E helpers Dec 25: ship transition + Stripe TEST
   refund using secret from Script Properties internally. */
function adminShipIsolatedEditor() {
  var token = v2Prop_('ADMIN_TOKEN');
  var ref = 'AEX-TEST-4WN7B2CPS2FR';
  var processing = JSON.parse(v2Admin_({
    action: 'adminUpdate', adminToken: token, orderReference: ref,
    fulfillmentStatus: 'Processing'
  }).getContent());
  var shipped = JSON.parse(v2Admin_({
    action: 'adminUpdate', adminToken: token, orderReference: ref,
    fulfillmentStatus: 'Shipped', trackingNumber: 'TEST-TRACK-002'
  }).getContent());
  var entry = JSON.parse(v2Admin_({
    action: 'adminVerifyEntry', adminToken: token, orderReference: ref,
    markCollected: false
  }).getContent());
  var summary = { processing: processing, shipped: shipped, entry: entry };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}
function refundIsolatedEditor() {
  var key = v2Prop_('STRIPE_TEST_SECRET_KEY');
  if (!key || (key.indexOf('sk_test_') !== 0 && key.indexOf('rk_test_') !== 0)) {
    throw new Error('stripe_test_key_required');
  }
  var resp = UrlFetchApp.fetch('https://api.stripe.com/v1/refunds', {
    method: 'post', muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + key,
      'Idempotency-Key': 'aeex-sandbox-refund-TRV-dec25'
    },
    payload: {
      payment_intent: 'pi_3UqYNaQDQ6Nh8Wgn11wj9IYh',
      amount: '10000', reason: 'requested_by_customer'
    }
  });
  var body = JSON.parse(resp.getContentText() || '{}');
  var summary = {
    http: resp.getResponseCode(), id: body.id || null,
    status: body.status || null, amount: body.amount || null,
    error: body.error ? body.error.message : null
  };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}

/* Editor-only sandbox E2E helper: refunded order admin guards. */
function refundedGuardsIsolatedEditor() {
  var token = v2Prop_('ADMIN_TOKEN');
  var ref = 'AEX-TEST-TRV4G9KVJ7NK';
  var entry = JSON.parse(v2Admin_({
    action: 'adminVerifyEntry', adminToken: token, orderReference: ref,
    markCollected: true
  }).getContent());
  var ready = JSON.parse(v2Admin_({
    action: 'adminUpdate', adminToken: token, orderReference: ref,
    fulfillmentStatus: 'Ready for Pickup'
  }).getContent());
  var complete = JSON.parse(v2Admin_({
    action: 'adminUpdate', adminToken: token, orderReference: ref,
    fulfillmentStatus: 'Completed'
  }).getContent());
  var summary = { entry: entry, ready: ready, complete: complete };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}

/* Editor-only sandbox E2E helpers Dec 25: recent reconciliation +
   cap/waitlist simulation (no seeding, no counter pollution). */
function reconcileRecentIsolatedEditor() {
  var out = v2Reconcile_({ limit: 20, sinceDays: 1 });
  Logger.log(out.getContent());
  return out.getContent();
}
function capWaitlistSimIsolatedEditor() {
  var now = Date.now();
  var full = [];
  for (var i = 1; i <= 100; i++) {
    full.push({ PaymentStatus: 'Paid', EditionNumber: logicFmtEdition_(i) });
  }
  var atCap = logicDecideReserve_(full, now, 100);
  var refunded = full.slice(0, 99).concat([{
    PaymentStatus: 'Refunded', EditionNumber: '100/100'
  }]);
  var refundedCap = logicDecideReserve_(refunded, now, 100);
  var expired = full.slice(0, 99).concat([{
    PaymentStatus: 'Reserved',
    ReservationExpiresAt: new Date(now - 60000).toISOString()
  }]);
  var expiredSeat = logicDecideReserve_(expired, now, 100);
  var summary = { atCap: atCap, refundedCap: refundedCap, expiredSeat: expiredSeat };
  Logger.log(JSON.stringify(summary));
  return JSON.stringify(summary);
}
