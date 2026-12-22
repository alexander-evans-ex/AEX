// Fictional sandbox data only. Run: node --test tests/passport-hardening.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySession, parseReturnParams, buildRegistrationPayload, canTransition, isDuplicate, paymentLinkWithEmail, ORDER_STATUSES } from '../src/passport-hardening.js';
const SID = 'cs_test_fictional123';
test('success: paid + complete => Paid; paid + incomplete => Application Incomplete', () => {
  assert.deepEqual(classifySession({ livemode: false, payment_status: 'paid', status: 'complete' }, true), { outcome: 'paid', orderStatus: 'Paid' });
  assert.equal(classifySession({ livemode: false, payment_status: 'paid', status: 'complete' }, false).orderStatus, 'Application Incomplete');
});
test('declined/unpaid is never Paid', () => {
  assert.equal(classifySession({ livemode: false, payment_status: 'unpaid', status: 'open' }, true).outcome, 'unpaid');
});
test('abandoned/expired is recoverable, not Paid', () => {
  assert.deepEqual(classifySession({ livemode: false, payment_status: 'unpaid', status: 'expired' }, false), { outcome: 'abandoned', orderStatus: 'Application Incomplete' });
});
test('live session rejected; duplicate detected', () => {
  assert.equal(classifySession({ livemode: true, payment_status: 'paid' }, true).outcome, 'rejected');
  assert.equal(isDuplicate([SID], SID), true); assert.equal(isDuplicate([], SID), false);
});
test('redirect parsing captures email + sandbox session_id only', () => {
  assert.deepEqual(parseReturnParams('?session_id=' + SID + '&email=test%40example.com'), { sessionId: SID, email: 'test@example.com' });
  assert.equal(parseReturnParams('?session_id=cs_live_nope').sessionId, '');
});
test('payload strips sensitive fields and requires email/session', () => {
  const p = buildRegistrationPayload({ email: 'test@example.com', name: 'Test Person', passport_number: 'X123', dob: '2000-01-01' }, SID);
  assert.equal(p.fields.passport_number, undefined); assert.equal(p.fields.dob, undefined);
  assert.throws(() => buildRegistrationPayload({ email: 'bad' }, SID));
});
test('statuses and transitions', () => {
  assert.deepEqual(ORDER_STATUSES, ['Paid','Application Incomplete','Processing','Ready for Pickup','Shipped','Completed']);
  assert.equal(canTransition('Paid', 'Processing'), true);
  assert.equal(canTransition('Completed', 'Paid'), false);
  assert.match(paymentLinkWithEmail('test@example.com'), /buy\.stripe\.com\/test_.*prefilled_email=test%40example\.com/);
});
