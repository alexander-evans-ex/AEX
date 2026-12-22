// Passport registration hardening (Stripe SANDBOX only).
// Pure helpers are unit-tested; browser init is a no-op outside a browser.
// Never put a Stripe secret key or Resend key in this file or in GitHub.
export const SANDBOX_PAYMENT_LINK = 'https://buy.stripe.com/test_aFa6oJ6XS4464Rv4PG0ZW00';
export const ORDER_STATUSES = ['Paid','Application Incomplete','Processing','Ready for Pickup','Shipped','Completed'];
const TRANSITIONS = {
  'Application Incomplete': ['Paid','Processing'],
  'Paid': ['Application Incomplete','Processing','Ready for Pickup','Shipped','Completed'],
  'Processing': ['Ready for Pickup','Shipped','Completed'],
  'Ready for Pickup': ['Completed'],
  'Shipped': ['Completed'],
  'Completed': []
};
export const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v||'').trim());
// Sandbox Checkout Sessions only; a live cs_live_ id is rejected on purpose.
export const isValidSessionId = (v) => /^cs_test_[A-Za-z0-9_]+$/.test(String(v||'').trim());
export function parseReturnParams(search) {
  const p = new URLSearchParams(search || '');
  const sessionId = p.get('session_id') || '';
  return { sessionId: isValidSessionId(sessionId) ? sessionId : '', email: isValidEmail(p.get('email')) ? p.get('email').trim() : '' };
}
export function paymentLinkWithEmail(email) {
  const u = new URL(SANDBOX_PAYMENT_LINK);
  if (isValidEmail(email)) u.searchParams.set('prefilled_email', email.trim());
  return u.toString();
}
// Classify a Stripe Checkout Session object fetched server-side (Apps Script).
// The browser must never decide that payment succeeded from the redirect alone.
export function classifySession(session, applicationComplete) {
  if (!session || session.livemode) return { outcome: 'rejected', orderStatus: null };
  if (session.payment_status === 'paid')
    return { outcome: 'paid', orderStatus: applicationComplete ? 'Paid' : 'Application Incomplete' };
  if (session.status === 'expired') return { outcome: 'abandoned', orderStatus: 'Application Incomplete' };
  return { outcome: 'unpaid', orderStatus: 'Application Incomplete' }; // includes declined-card retries
}
export function canTransition(from, to) {
  return ORDER_STATUSES.includes(to) && (from === to || (TRANSITIONS[from] || []).includes(to));
}
const SENSITIVE = /passport.?number|ssn|social|card|cvc|dob|date.?of.?birth/i;
export function buildRegistrationPayload(fields, sessionId) {
  const clean = {};
  for (const [k, v] of Object.entries(fields || {})) if (!SENSITIVE.test(k)) clean[k] = String(v ?? '').trim();
  if (!isValidEmail(clean.email)) throw new Error('A valid email is required.');
  if (!isValidSessionId(sessionId)) throw new Error('A sandbox session_id is required.');
  return { action: 'register', email: clean.email, session_id: sessionId, fields: clean };
}
export const isDuplicate = (seenSessionIds, sessionId) => (seenSessionIds || []).includes(sessionId);

function initBrowser() {
  const { sessionId, email } = parseReturnParams(location.search);
  if (sessionId) {
    sessionStorage.setItem('aex_passport_session_id', sessionId);
    const u = new URL(location.href); u.searchParams.delete('session_id');
    history.replaceState(null, '', u); // keep the id out of the visible URL/history
  }
  const sid = sessionId || sessionStorage.getItem('aex_passport_session_id') || '';
  const enhance = () => {
    document.querySelectorAll('a[href*="buy.stripe.com/test_aFa6oJ6XS4464Rv4PG0ZW00"]').forEach(a => {
      a.href = paymentLinkWithEmail(sessionStorage.getItem('aex_passport_email') || email);
    });
    const form = document.querySelector('#passport-form');
    if (!form || form.dataset.hardened) return;
    form.dataset.hardened = '1';
    if (!form.querySelector('[name="email"]')) {
      const label = document.createElement('label');
      label.textContent = 'Email for confirmation ';
      const input = document.createElement('input');
      input.type = 'email'; input.name = 'email'; input.required = true; input.autocomplete = 'email';
      input.value = email || sessionStorage.getItem('aex_passport_email') || '';
      label.appendChild(input); form.prepend(label);
    }
    const hidden = document.createElement('input');
    hidden.type = 'hidden'; hidden.name = 'session_id'; hidden.value = sid; form.appendChild(hidden);
    const note = document.createElement('p');
    note.setAttribute('role', 'status');
    note.textContent = sid
      ? 'Payment return received. Please complete the application; payment is verified securely on our server before confirmation.'
      : 'Use the same email at payment and on this form so we can match and recover your application if it is incomplete.';
    form.prepend(note);
    form.addEventListener('input', () => {
      const e = form.querySelector('[name="email"]');
      if (e && isValidEmail(e.value)) sessionStorage.setItem('aex_passport_email', e.value.trim());
    });
    form.addEventListener('submit', async (ev) => {
      const endpoint = window.AEX_PASSPORT_ENDPOINT; // set after Apps Script deploy; see docs/PASSPORT_SANDBOX.md
      if (!endpoint || !sid) return; // fall through to the existing handler, now carrying email + session_id
      ev.preventDefault();
      if (sessionStorage.getItem('aex_passport_submitted') === sid) { note.textContent = 'This application was already submitted for this payment.'; return; }
      try {
        const payload = buildRegistrationPayload(Object.fromEntries(new FormData(form)), sid);
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || 'Submission was not accepted.');
        sessionStorage.setItem('aex_passport_submitted', sid);
        note.textContent = data.duplicate ? 'Already received — no duplicate was created.' : 'Application received. A confirmation email will be sent to ' + payload.email + '.';
      } catch (err) { note.textContent = err.message + ' Your payment reference is saved on this device; please retry.'; }
    });
  };
  new MutationObserver(enhance).observe(document.documentElement, { childList: true, subtree: true });
  enhance();
}
if (typeof document !== 'undefined') initBrowser();
