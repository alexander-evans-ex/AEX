// AEEX Passport mode/config. Vite env (set per Vercel environment):
//   Preview:    VITE_PASSPORT_MODE=sandbox (or unset)
//   Production: VITE_PASSPORT_MODE=live
//               VITE_PASSPORT_LIVE_PAYMENT_LINK=https://buy.stripe.com/<live link>
// The live payment link is NOT invented here: if it is missing/invalid in
// live mode, registration fails closed instead of falling back to a test link.
// No secrets in this file. Product/price IDs below are non-secret identifiers.
const env = (typeof import.meta !== 'undefined' && import.meta.env) || {};

export const PASSPORT_MODE = String(env.VITE_PASSPORT_MODE || 'sandbox').toLowerCase() === 'live' ? 'live' : 'sandbox';
export const IS_LIVE = PASSPORT_MODE === 'live';
export const TEST_MODE = !IS_LIVE;
export const SANDBOX_PAYMENT_LINK = 'https://buy.stripe.com/test_00w4gBcic8km6ZDfuk0ZW01';
export const LIVE_PAYMENT_LINK = String(env.VITE_PASSPORT_LIVE_PAYMENT_LINK || '').trim();
export const LIVE_PRODUCT_ID = 'prod_VsYMgcpLkk57oC';
export const LIVE_PRICE_ID = 'price_1UqnFyGKJ9UTuHzUf3wVyVZe';

export function validatePaymentLink(mode, link) {
  if (!/^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(String(link || ''))) return false;
  const isTest = /buy\.stripe\.com\/test_/.test(link);
  return mode === 'live' ? !isTest : isTest;
}
export const PAYMENT_LINK = IS_LIVE ? LIVE_PAYMENT_LINK : SANDBOX_PAYMENT_LINK;
export const PAYMENT_LINK_READY = validatePaymentLink(PASSPORT_MODE, PAYMENT_LINK);

export const POLICY_VERSION = '2026-12-26-standard-v3';
export const POLICY_DETAILS = {
  pickup: 'Pickup is at JBL SoHo, Feb 10–15, 2027. Pickup hours will be confirmed by email before Fashion Week.',
  shipping: 'At Stripe checkout choose free local pickup (total $100) or US tracked shipping with signature for $15 (total $115). Your registration fulfillment must match the checkout choice. Order by Feb 1, 2027 for shipping; orders after Feb 1, 2027 are pickup only.',
  support: 'Support: alexanderevansco@gmail.com. We aim to respond within 2 business days.',
};
export const ADDITIONAL_CHARGES_CLAUSE =
  'Some shows, presentations, after-parties, partner experiences, food/drink, merchandise, or premium seating/benefits may incur additional charges beyond the $100 passport price. Any additional charge, discount, or passport-holder price will be stated before purchase/registration for that show or benefit; the passport does not guarantee free admission to every ancillary event unless expressly stated.';

export const POLICY_SECTIONS = [
  ['Purchase & edition', 'AEEX Passport is $100 with free local pickup or $115 with $15 US shipping, chosen at Stripe checkout, limited to 100 numbered editions (001–100), personalized with holder name, photo, and city for Feb 11–15, 2027. Edition is assigned only after verified payment, in payment order. One passport per named holder. If payment succeeds but registration is incomplete, use the emailed completion link — do not pay again.'],
  ['Additional charges', ADDITIONAL_CHARGES_CLAUSE],
  ['Pickup', `Free local pickup is chosen at Stripe checkout (total $100). Named holder only, with government photo ID matching the passport name plus order reference. No third-party pickup. Uncollected passports: reminder, then shipping at holder expense. ${POLICY_DETAILS.pickup}`],
  ['Shipping', POLICY_DETAILS.shipping],
  ['Refunds', 'Full refund before personalization/print lock. After print lock, limited/no refund for no-show or unused benefits; full refund if AEEX cancels the passport program. Refunded edition numbers are retired and never reused; a refunded passport is void for pickup, shipping, entry, discounts, gifts, and stamps.'],
  ['Transfers & entry', 'Non-transferable and photo-bound; corrections only before print cutoff. Entry remains subject to venue capacity, security, age, and house rules. Screenshots or another person\u2019s passport are not valid.'],
  ['Lost / damaged', 'One paid replacement before Fashion Week if production allows; original is voided. No door replacement without AEEX lead approval.'],
  ['Photo & privacy', 'Photo is used only for passport personalization and pickup/entry verification, never marketing without separate consent. Production photos are deleted 90 days after Feb 15, 2027. 18+ only.'],
  ['Waitlist & disputes', 'Waitlist is free, in signup order, with a 24-hour purchase window if a place opens. Chargebacks suspend the passport pending outcome; reinstatement is AEEX-lead approval only.'],
  ['Support', POLICY_DETAILS.support],
];

export function policyAcceptance(checked, now = new Date()) {
  if (!checked) return null;
  return { policyAccepted: true, policyVersion: POLICY_VERSION, policyAcceptedAt: now.toISOString() };
}
export function getPolicyAcceptanceFromDom(doc = (typeof document !== 'undefined' ? document : null)) {
  const box = doc && doc.getElementById('aeex-policy-accept');
  return policyAcceptance(!!(box && box.checked));
}
export function requirePolicyAcceptance(doc) {
  const acceptance = getPolicyAcceptanceFromDom(doc);
  if (!acceptance) {
    const box = doc && doc.getElementById('aeex-policy-accept');
    if (box) { box.focus(); box.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    alert('Please read and accept the AEEX Passport policies before registering.');
    return null;
  }
  return acceptance;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function policyHtml() {
  return `<section id="aeex-passport-policies"><h3>AEEX Passport Policies</h3>` +
    `<p>Policy version ${POLICY_VERSION}. Standard policies approved Dec 25, 2026; pickup/shipping/support defaults and $15 Stripe-checkout shipping approved Dec 26, 2026.</p>` +
    POLICY_SECTIONS.map(([h, b]) => `<h4>${esc(h)}</h4><p>${esc(b)}</p>`).join('') +
    `<label><input type="checkbox" id="aeex-policy-accept" required> I have read and accept the AEEX Passport policies, including the additional-charges clause. *</label></section>`;
}
