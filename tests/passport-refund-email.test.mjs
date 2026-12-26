// Static regression checks for refund display + email CTA. No network, no customer data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const frontend = readFileSync(new URL('../src/passport-v2.js/passport-v2.js', import.meta.url), 'utf8');
const backend = readFileSync(new URL('../docs/backend/PassportV2.gs/PassportV2.gs', import.meta.url), 'utf8');

test('refunded confirmation reads cancelled, not valid pickup/complete', () => {
  assert.match(frontend, /Passport Refunded/);
  assert.match(frontend, /Fulfillment: Cancelled/);
  assert.match(frontend, /Payment: Refunded · Registration: Cancelled/);
  assert.match(frontend, /not valid for pickup or entry/);
  assert.doesNotMatch(frontend, /placeholder only, no terms are stated here/);
});

test('resume form is disabled for refunded/cancelled orders', () => {
  assert.match(frontend, /This passport was refunded and cancelled/);
  assert.match(frontend, /el\.disabled=true/);
  assert.match(backend, /order_refunded_cancelled/);
});

test('email CTA is table-based with explicit line-height and padding', () => {
  assert.match(backend, /<table role="presentation"/);
  assert.match(backend, /display:inline-block;'\s*\+\s*'padding:16px 28px/);
  assert.match(backend, /font-size:16px;'\s*\+\s*'line-height:20px/);
  assert.match(backend, /mso-padding-alt:16px 28px/);
});

test('refund email detail labels are cancelled and footer has no placeholder', () => {
  assert.match(backend, /Payment: <b>Refunded<\/b><br>Registration: <b>Cancelled<\/b>' \+\s*'<br>Fulfillment: <b>Cancelled<\/b>/);
  assert.match(backend, /This passport is cancelled and is not valid for pickup or entry/);
  assert.doesNotMatch(backend, /Refund timing\/terms are pending final approval — placeholder only/);
});

test('reserve: frontend blocks empty/invalid email before API call', () => {
  assert.match(frontend, /Please enter a valid email address before registering/);
  assert.match(frontend, /aria-invalid/);
  assert.match(frontend, /action:'reserve',email:email},policy/);
  assert.doesNotMatch(frontend, /action:'reserve',email:email},policyEl\?emailEl\.value\.trim\(\):''/);
});

test('passport browser modules use /api/passport proxy, never shared backend URL', async () => {
  const { readFileSync: read } = await import('node:fs');
  for (const rel of [
    '../src/passport-v2.js/passport-v2.js',
    '../src/passport-v2-patch.js/passport-v2-patch.js',
    '../src/passport-v2-patch2.js',
    '../src/passport-email-prefill.js',
    '../src/passport-admin-enhance.js',
  ]) {
    const src = read(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /\/api\/passport/, rel);
    assert.doesNotMatch(src, /script\.google\.com\/macros/, rel);
  }
  const patch2 = read(new URL('../src/passport-v2-patch2.js', import.meta.url), 'utf8');
  assert.match(patch2, /Please enter a valid email address before registering/);
});

test('proxy normalizes legacy actions, forces testMode, strips client secret', async () => {
  const { normalizePassportPayload } = await import('../api/passport.js');
  assert.deepEqual(
    normalizePassportPayload({ action: 'passportReserve', email: 'a@example.com', testMode: false, sharedSecret: 'client', tab: 'x' }, 'server'),
    { action: 'reserve', email: 'a@example.com', testMode: true, livemode: false, sharedSecret: 'server' });
  assert.equal(normalizePassportPayload({ action: 'stripeWebhook' }, 'server'), null);
  assert.equal(normalizePassportPayload({ action: 'getShows' }, 'server'), null);
  assert.equal(normalizePassportPayload({ action: 'passportAdminPhoto' }, 'server').action, 'adminPhoto');
});
