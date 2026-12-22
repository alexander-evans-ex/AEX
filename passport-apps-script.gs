/**
 * Passport registration backend (Stripe SANDBOX only) — paste into Apps Script.
 * Eddy adds these in Project Settings > Script Properties (never chat/GitHub):
 *   STRIPE_TEST_SECRET_KEY  (sk_test_/rk_test_ only; live keys are rejected)
 *   RESEND_API_KEY, RESEND_FROM (send-only business sender), BUSINESS_EMAIL
 *   PASSPORT_RECOVERY_URL   (e.g. https://YOUR-SITE/passport)
 * Deploy as Web App (execute as owner). See docs/PASSPORT_SANDBOX.md.
 * Privacy: stores only name/email/session/status/amount; strips passport
 * numbers, DOB, SSN and card fields; never logs secrets.
 */
var ORDER_STATUSES = ['Paid','Application Incomplete','Processing','Ready for Pickup','Shipped','Completed'];
var HEADERS = ['created_at','updated_at','session_id','email','name','payment_status','order_status','amount_total','currency','email_sent_at','notes'];

function doPost(e) {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'recover') return json_(recover_(body));
    return json_(register_(body));
  } catch (err) { return json_({ ok: false, error: String(err.message || err) }); }
  finally { lock.releaseLock(); }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

function verifyStripeSession_(sessionId) {
  if (!/^cs_test_[A-Za-z0-9_]+$/.test(sessionId || '')) throw new Error('Sandbox session_id required.');
  var key = prop_('STRIPE_TEST_SECRET_KEY');
  if (!/^(sk|rk)_test_/.test(key)) throw new Error('STRIPE_TEST_SECRET_KEY is not configured as a test key.');
  var res = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sessionId), {
    headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  var session = JSON.parse(res.getContentText());
  if (res.getResponseCode() !== 200) throw new Error('Stripe verification failed.');
  if (session.livemode) throw new Error('Live sessions are not accepted in sandbox.');
  return session;
}
function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('PassportOrders') || ss.insertSheet('PassportOrders');
  if (sh.getLastRow() === 0) sh.appendRow(HEADERS);
  return sh;
}
function findRow_(sh, sessionId) {
  var values = sh.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) if (values[i][2] === sessionId) return i + 1;
  return 0;
}
function cleanFields_(fields) {
  var out = {}, bad = /passport.?number|ssn|social|card|cvc|dob|date.?of.?birth/i;
  Object.keys(fields || {}).forEach(function(k){ if (!bad.test(k)) out[k] = String(fields[k] || '').slice(0, 500); });
  return out;
}
function register_(body) {
  var email = String(body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Valid email required.');
  var session = verifyStripeSession_(body.session_id);
  var stripeEmail = String((session.customer_details && session.customer_details.email) || session.customer_email || '').toLowerCase();
  if (stripeEmail && stripeEmail !== email) throw new Error('Email does not match the payment email.');
  var fields = cleanFields_(body.fields);
  var complete = !!(fields.name || fields.fullName) && !!email;
  var paid = session.payment_status === 'paid';
  var status = paid ? (complete ? 'Paid' : 'Application Incomplete') : 'Application Incomplete';
  var outcome = paid ? 'paid' : (session.status === 'expired' ? 'abandoned' : 'unpaid'); // unpaid covers declined-card retries
  var sh = sheet_(), row = findRow_(sh, session.id), now = new Date().toISOString();
  if (row) { // duplicate submission: update completeness, never create/email twice
    var prevStatus = sh.getRange(row, 7).getValue();
    if (paid && complete && prevStatus === 'Application Incomplete') sh.getRange(row, 7).setValue('Paid');
    sh.getRange(row, 2).setValue(now);
    return { ok: true, duplicate: true, outcome: outcome, order_status: sh.getRange(row, 7).getValue() };
  }
  sh.appendRow([now, now, session.id, email, fields.name || fields.fullName || '', session.payment_status, status,
    session.amount_total || '', session.currency || '', '', outcome]);
  var emailed = false;
  if (paid) emailed = sendConfirmation_(email, status, session.id);
  if (emailed) sh.getRange(sh.getLastRow(), 10).setValue(now);
  return { ok: true, duplicate: false, outcome: outcome, order_status: status, confirmation_email: emailed ? 'sent' : 'pending_configuration' };
}
function recover_(body) { // incomplete-application recovery, matched on email + session
  var sh = sheet_(), row = findRow_(sh, body.session_id || '');
  if (!row) return { ok: true, found: false }; // do not reveal whether a session exists
  var email = String(sh.getRange(row, 4).getValue()).toLowerCase();
  if (email !== String(body.email || '').trim().toLowerCase()) return { ok: true, found: false };
  var url = prop_('PASSPORT_RECOVERY_URL');
  if (url) sendEmail_(email, 'Complete your passport application',
    'Resume your application here: ' + url + '?session_id=' + encodeURIComponent(body.session_id));
  return { ok: true, found: true, order_status: sh.getRange(row, 7).getValue() };
}
/** Admin: run from the Apps Script editor, e.g. setOrderStatus('cs_test_...','Processing') */
function setOrderStatus(sessionId, status) {
  if (ORDER_STATUSES.indexOf(status) < 0) throw new Error('Unknown status: ' + status);
  var sh = sheet_(), row = findRow_(sh, sessionId);
  if (!row) throw new Error('Session not found.');
  sh.getRange(row, 7).setValue(status); sh.getRange(row, 2).setValue(new Date().toISOString());
  sendEmail_(sh.getRange(row, 4).getValue(), 'Passport application update: ' + status,
    'Your passport application status is now: ' + status + '.');
}
function sendConfirmation_(email, status, sessionId) {
  var business = prop_('BUSINESS_EMAIL');
  var ok = sendEmail_(email, 'Passport application received (' + status + ')',
    'Thank you. Your sandbox passport application is recorded with status: ' + status +
    '. Keep this email for pickup/shipping updates. Reference: ' + sessionId);
  if (business) sendEmail_(business, 'New passport application: ' + status, 'Session ' + sessionId + ' for ' + email);
  return ok;
}
function sendEmail_(to, subject, text) { // Resend-ready, send-only; no inbox is read
  var key = prop_('RESEND_API_KEY'), from = prop_('RESEND_FROM');
  if (!key || !from || !to) return false;
  var res = UrlFetchApp.fetch('https://api.resend.com/emails', { method: 'post', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key }, contentType: 'application/json',
    payload: JSON.stringify({ from: from, to: [to], subject: subject, text: text }) });
  return res.getResponseCode() >= 200 && res.getResponseCode() < 300;
}
