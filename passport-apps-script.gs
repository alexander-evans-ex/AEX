// Passport.gs drop-in for existing AEXDBSEND (Code.gs routes type=passport
// here). Reference for PR #2; deployed v20 already implements verification,
// Drive photo, EmailStatus and pending-without-secret. This version adds
// TEST-tab routing and duplicate-by-session update. Secrets only in Script
// Properties: STRIPE_TEST_SECRET_KEY, RESEND_API_KEY. Never in GitHub.
function handlePassport(data) {
  var email = String(data.email || data.Email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Valid email is required' };
  var sessionId = String(data.session_id || data.stripeSessionId || '').trim();
  var testMode = !!data.testMode;
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ensurePassportSheet(ss, testMode);
  var existingRow = 0, existingVerified = false;
  if (sessionId && sheet.getLastRow() > 1) {
    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 17).getValues();
    for (var i = 0; i < rows.length; i++) if (String(rows[i][8]) === sessionId) { existingRow = i + 2; existingVerified = rows[i][9] === true; break; }
  }
  if (existingRow && existingVerified) return { ok: true, duplicate: true, row: existingRow, status: 'Paid', paymentVerified: true, tab: sheet.getName() };
  var v = verifyPassportPayment(sessionId, email, testMode);
  var photoUrl = '';
  try { photoUrl = savePassportPhoto(data, email); } catch (e) { photoUrl = 'Photo upload failed: ' + e.message; }
  var status = !sessionId ? 'Application Incomplete' : (v.verified ? 'Paid' : v.status);
  var row = [new Date(), email, safeCell(data.fullName), safeCell(data.instagram), safeCell(data.city), safeCell(data.delivery), safeCell(data.address), photoUrl, sessionId, v.verified, v.paymentStatus, status, testMode, v.amount, v.currency, 'Pending', v.notes];
  var rowNum = existingRow || (sheet.getLastRow() + 1);
  sheet.getRange(rowNum, 1, 1, row.length).setValues([row]);
  var emailStatus = sendPassportEmail(email, data.fullName, status, testMode, photoUrl, rowNum, sheet.getName());
  sheet.getRange(rowNum, 16).setValue(emailStatus);
  return { ok: true, duplicate: !!existingRow, row: rowNum, tab: sheet.getName(), status: status, paymentVerified: v.verified, emailStatus: emailStatus, photoUrl: photoUrl };
}
function ensurePassportSheet(ss, testMode) {
  var name = testMode ? 'PassportRegistrations_TEST' : 'PassportRegistrations';
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) sheet.appendRow(['Timestamp','Email','FullName','Instagram','City','Delivery','Address','PhotoURL','StripeSessionId','PaymentVerified','PaymentStatus','Status','TestMode','Amount','Currency','EmailStatus','Notes']);
  return sheet;
}
function verifyPassportPayment(sessionId, email, testMode) {
  if (!sessionId) return { verified: false, status: 'Application Incomplete', paymentStatus: 'Application Incomplete', amount: '', currency: '', notes: 'No Stripe session - unpaid' };
  if (!/^cs_test_[A-Za-z0-9_]+$/.test(sessionId)) return { verified: false, status: 'Application Incomplete', paymentStatus: 'Unverified', amount: '', currency: '', notes: 'Not a sandbox session' };
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_TEST_SECRET_KEY');
  if (!key) return { verified: false, status: 'Pending verification - Stripe secret not configured', paymentStatus: 'Pending verification', amount: 100, currency: 'usd', notes: 'Add STRIPE_TEST_SECRET_KEY in Script Properties' };
  var res = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sessionId), { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { verified: false, status: 'Pending verification', paymentStatus: 'Unverified', amount: '', currency: '', notes: 'Stripe lookup failed' };
  var s = JSON.parse(res.getContentText());
  var stripeEmail = String((s.customer_details && s.customer_details.email) || s.customer_email || '').toLowerCase();
  var ok = !s.livemode && s.payment_status === 'paid' && s.amount_total === 10000 && s.currency === 'usd' && stripeEmail === email;
  return { verified: ok, status: ok ? 'Paid' : 'Application Incomplete', paymentStatus: ok ? 'Paid' : (s.payment_status || 'unpaid'), amount: s.amount_total / 100, currency: s.currency, notes: ok ? 'Verified server-side' : 'Payment/email/amount mismatch' };
}
function savePassportPhoto(data, email) {
  if (!data.photoBase64) return '';
  var b64 = String(data.photoBase64); var mime = data.photoMimeType || 'image/jpeg';
  if (b64.indexOf('data:') === 0) { mime = b64.slice(5, b64.indexOf(';')) || mime; b64 = b64.slice(b64.indexOf(',') + 1); }
  var folderId = PropertiesService.getScriptProperties().getProperty('PASSPORT_PHOTO_FOLDER_ID');
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, (data.testMode ? 'TEST-' : '') + (data.photoName || 'passport-photo.jpg'));
  var file = folderId ? DriveApp.getFolderById(folderId).createFile(blob) : DriveApp.createFile(blob);
  return file.getUrl();
}
function sendPassportEmail(email, name, status, testMode, photoUrl, rowNum, tabName) {
  var key = PropertiesService.getScriptProperties().getProperty('RESEND_API_KEY');
  if (!key) return 'Not sent - RESEND_API_KEY not configured';
  try {
    var res = UrlFetchApp.fetch('https://api.resend.com/emails', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key }, payload: JSON.stringify({ from: 'AEX <no-reply@aex.example>', to: [email], subject: (testMode ? 'TEST - ' : '') + 'AEX Passport registration: ' + status, text: 'Status: ' + status + '\nRow: ' + tabName + ' ' + rowNum }), muteHttpExceptions: true });
    return res.getResponseCode() < 300 ? 'Sent via Resend' : 'Resend error ' + res.getResponseCode();
  } catch (e) { return 'Email failed: ' + e.message; }
}
