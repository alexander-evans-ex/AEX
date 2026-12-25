// Fictional sandbox data only. Run: node --test tests/passport-hardening.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySession, parseReturnParams, buildRegistrationPayload, canTransition, isDuplicate, paymentLinkWithEmail, missingFields, SANDBOX_PAYMENT_LINK, PASSPORT_ENDPOINT, ORDER_STATUSES } from '../src/passport-hardening.js';
const SID = 'cs_test_fictional123';
test('paid + complete => Paid; paid + incomplete => Application Incomplete', () => {
  assert.equal(classifySession({ livemode: false, payment_status: 'paid', status: 'complete' }, true).orderStatus, 'Paid');
  assert.equal(classifySession({ livemode: false, payment_status: 'paid', status: 'complete' }, false).orderStatus, 'Application Incomplete');
});
test('declined/unpaid and expired are never Paid', () => {
  assert.equal(classifySession({ livemode: false, payment_status: 'unpaid', status: 'open' }, true).orderStatus, 'Application Incomplete');
  assert.equal(classifySession({ livemode: false, payment_status: 'unpaid', status: 'expired' }, false).outcome, 'abandoned');
});
test('live session rejected; duplicate detected', () => {
  assert.equal(classifySession({ livemode: true, payment_status: 'paid' }, true).outcome, 'rejected');
  assert.equal(isDuplicate([SID], SID), true); assert.equal(isDuplicate([], SID), false);
});
test('redirect parsing captures sandbox session_id only', () => {
  assert.deepEqual(parseReturnParams('?session_id=' + SID), { sessionId: SID, email: '' });
  assert.equal(parseReturnParams('?session_id=cs_live_nope').sessionId, '');
});
test('payload is flat TEST data with exact email key, session and photo; never claims Paid', () => {
  const p = buildRegistrationPayload({ sessionId: SID, fields: { email: 'test@example.com', fullName: 'Ada Example', city: 'Miami', delivery: 'Pickup' }, photoBase64: 'data:image/jpeg;base64,AAA', photoName: 'TEST-photo.jpg' });
  assert.equal(p.email, 'test@example.com'); assert.equal(p.type, 'passport'); assert.equal(p.testMode, true);
  assert.equal(p.fullName, 'TEST - Ada Example'); assert.equal(p.session_id, SID);
  assert.equal(p.photoBase64.startsWith('data:image/jpeg'), true); assert.notEqual(p.status, 'Paid');
  const unpaid = buildRegistrationPayload({ fields: { email: 'test@example.com', fullName: 'Test Person' } });
  assert.equal(unpaid.status, 'Application Incomplete'); assert.equal(unpaid.session_id, '');
});
test('incomplete fields are listed for recovery', () => {
  assert.deepEqual(missingFields({ fullName: 'Test', email: 'bad' }, false), ['a valid email', 'city', 'delivery option', 'passport photo']);
});
test('sandbox link, endpoint, statuses', () => {
  assert.equal(SANDBOX_PAYMENT_LINK, 'https://buy.stripe.com/test_00w4gBcic8km6ZDfuk0ZW01');
  assert.match(PASSPORT_ENDPOINT, /script\.google\.com\/macros\/s\/AKfycbz6Ya-/);
  assert.deepEqual(ORDER_STATUSES, ['Paid', 'Application Incomplete', 'Processing', 'Ready for Pickup', 'Shipped', 'Completed']);
  assert.equal(canTransition('Paid', 'Processing'), true); assert.equal(canTransition('Completed', 'Paid'), false);
  assert.match(paymentLinkWithEmail('test@example.com'), /prefilled_email=test%40example\.com/);
});
