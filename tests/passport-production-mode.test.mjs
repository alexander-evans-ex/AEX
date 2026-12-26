// Production-mode wiring: env-forced mode, policy acceptance, fail-closed link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizePassportPayload, passportMode } from '../api/passport.js';
import { webhookMode } from '../api/stripe-webhook.js/stripe-webhook.js';
import { validatePaymentLink, policyAcceptance, POLICY_VERSION, ADDITIONAL_CHARGES_CLAUSE, POLICY_DETAILS, policyHtml } from '../src/passport-config.js';

test('proxy forces test in Preview, live in Production, strips client mode/secret', () => {
  assert.deepEqual(
    normalizePassportPayload({ action: 'reserve', email: 'a@example.com', testMode: false, livemode: true, sharedSecret: 'x' }, 'server', { VERCEL_ENV: 'preview' }),
    { action: 'reserve', email: 'a@example.com', testMode: true, livemode: false, sharedSecret: 'server' });
  assert.deepEqual(
    normalizePassportPayload({ action: 'reserve', email: 'a@example.com', testMode: true, livemode: false, sharedSecret: 'x' }, 'server', { VERCEL_ENV: 'production' }),
    { action: 'reserve', email: 'a@example.com', testMode: false, livemode: true, sharedSecret: 'server' });
  assert.equal(normalizePassportPayload({ action: 'stripeWebhook' }, 's', { VERCEL_ENV: 'production' }), null);
  assert.equal(passportMode({ VERCEL_ENV: 'production', PASSPORT_MODE: 'sandbox' }), null);
  assert.equal(webhookMode({ VERCEL_ENV: 'production' }), 'live');
  assert.equal(webhookMode({ VERCEL_ENV: 'preview', PASSPORT_MODE: 'live' }), null);
});

test('payment link validation fails closed across modes', () => {
  assert.equal(validatePaymentLink('live', 'https://buy.stripe.com/test_abc'), false);
  assert.equal(validatePaymentLink('live', ''), false);
  assert.equal(validatePaymentLink('live', 'https://buy.stripe.com/abc123'), true);
  assert.equal(validatePaymentLink('sandbox', 'https://buy.stripe.com/abc123'), false);
  assert.equal(validatePaymentLink('sandbox', 'https://buy.stripe.com/test_abc'), true);
});

test('policy acceptance carries version + timestamp only when checked', () => {
  assert.equal(policyAcceptance(false), null);
  const a = policyAcceptance(true, new Date('2026-12-26T00:00:00Z'));
  assert.deepEqual(a, { policyAccepted: true, policyVersion: POLICY_VERSION, policyAcceptedAt: '2026-12-26T00:00:00.000Z' });
  assert.match(ADDITIONAL_CHARGES_CLAUSE, /additional charges beyond the \$100 passport/);
  assert.equal(POLICY_VERSION, '2026-12-26-standard-v3');
  assert.match(POLICY_DETAILS.pickup, /JBL SoHo, Feb 10–15, 2027/);
  assert.match(POLICY_DETAILS.shipping, /free local pickup \(total \$100\).*\$15 \(total \$115\)/);
  assert.match(policyHtml(), /must match the checkout choice/);
  assert.match(POLICY_DETAILS.pickup, /hours will be confirmed by email/);
  assert.match(POLICY_DETAILS.shipping, /tracked shipping with signature for \$15/);
  assert.match(POLICY_DETAILS.shipping, /Order by Feb 1, 2027.*pickup only/);
  assert.match(POLICY_DETAILS.support, /alexanderevansco@gmail\.com.*2 business days/);
  assert.doesNotMatch(policyHtml(), /TO BE CONFIRMED BEFORE SALE/);
  assert.match(policyHtml(), /aeex-policy-accept/);
});

test('reserve paths require policy and use config link', () => {
  for (const rel of ['../src/passport-v2-patch2.js', '../src/passport-v2.js/passport-v2.js', '../src/passport-v2-patch.js/passport-v2-patch.js', '../src/passport-email-prefill.js']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /requirePolicyAcceptance/, rel);
    assert.match(src, /PAYMENT_LINK_READY/, rel);
    assert.doesNotMatch(src, /buy\.stripe\.com\/test_/, rel);
  }
});
