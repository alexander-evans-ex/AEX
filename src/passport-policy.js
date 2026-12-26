// Injects policy section + required checkbox into the passport section if the
// router template has not rendered it, serves ?passport=policies, and in live
// mode rewrites sandbox/test copy + register link. Sandbox copy is untouched.
import { IS_LIVE, PAYMENT_LINK, PAYMENT_LINK_READY, policyHtml } from './passport-config.js';

function ensurePolicy() {
  const section = document.getElementById('passport');
  if (!section || document.getElementById('aeex-passport-policies')) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = policyHtml();
  const form = section.querySelector('#passport-form');
  if (form) section.insertBefore(wrap.firstElementChild, form);
  else section.appendChild(wrap.firstElementChild);
}
function applyLiveCopy() {
  if (!IS_LIVE) return;
  document.querySelectorAll('#passport a[href*="buy.stripe.com"]').forEach((a) => {
    if (PAYMENT_LINK_READY) a.href = PAYMENT_LINK;
    else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); a.textContent = 'Registration opening soon'; }
  });
  const section = document.getElementById('passport');
  if (!section) return;
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (/test mode|stripe test checkout|no live payment|saved to our spreadsheet/i.test(node.nodeValue)) {
      node.nodeValue = node.nodeValue
        .replace(/Test mode\s*—\s*registration opening soon/i, PAYMENT_LINK_READY ? 'Registration open' : 'Registration opening soon')
        .replace(/Stripe test checkout \(sandbox, \$100\)\. No live payment is taken\./i, 'Secure Stripe checkout, $100.')
        .replace(/Test mode\s*—\s*your registration is saved to our spreadsheet and your photo to Drive\./i, 'Your details and photo personalize your passport.')
        .replace(/Submit registration\s*—\s*test mode/i, 'Submit registration');
    }
  }
}
function policiesPage() {
  if (new URLSearchParams(location.search).get('passport') !== 'policies') return;
  const d = document.createElement('div');
  d.setAttribute('style', 'position:fixed;inset:0;z-index:99999;overflow:auto;background:#050505;color:#f5ead2;font-family:Georgia,serif;padding:24px');
  d.innerHTML = `<div style="max-width:820px;margin:24px auto;border:1px solid #b08d3e;padding:28px;background:#0b0b0b;border-radius:14px">${policyHtml()}<p><a style="color:#d4af5f" href="/#passport">Back to AEEX Passport</a></p></div>`;
  document.body.appendChild(d);
}
function init() { ensurePolicy(); applyLiveCopy(); policiesPage(); }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
new MutationObserver(() => { ensurePolicy(); applyLiveCopy(); }).observe(document.documentElement, { childList: true, subtree: true });
