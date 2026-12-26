import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyStripeSignature, isDuplicate } from '../../api/stripe-webhook.js/stripe-webhook.js';
// Fake secret only — never a real key. Run: node --test tests/
const secret = 'whsec_test_fake_only';
const body = JSON.stringify({ id: 'evt_test_1', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_test_fake' } } });
function header(t, s = secret, b = body) { return 't=' + t + ',v1=' + crypto.createHmac('sha256', s).update(t + '.' + b).digest('hex'); }
test('valid signature passes', () => { const t = 1700000000; assert.equal(verifyStripeSignature(body, header(t), secret, 300, t), true); });
test('tampered body fails', () => { const t = 1700000000; assert.equal(verifyStripeSignature(body + 'x', header(t), secret, 300, t), false); });
test('wrong secret fails', () => { const t = 1700000000; assert.equal(verifyStripeSignature(body, header(t, 'whsec_other'), secret, 300, t), false); });
test('stale timestamp fails (replay tolerance)', () => { const t = 1700000000; assert.equal(verifyStripeSignature(body, header(t), secret, 300, t + 301), false); });
test('missing header/secret fails', () => { assert.equal(verifyStripeSignature(body, '', secret), false); assert.equal(verifyStripeSignature(body, header(1), ''), false); });
test('same event id twice is duplicate (one row/one email downstream)', () => { const s = new Set(); assert.equal(isDuplicate('evt_1', s), false); assert.equal(isDuplicate('evt_1', s), true); assert.equal(isDuplicate('evt_2', s), false); });
