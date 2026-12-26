// Passport registration hardening (Stripe SANDBOX / Vercel preview only).
// Hostname-aware: on the live hostname this module changes nothing, so the
// live Register link and live submit handler are unchanged. Never put a
// Stripe secret key or Resend key in this file or in GitHub.
export const SANDBOX_PAYMENT_LINK = 'https://buy.stripe.com/test_00w4gBcic8km6ZDfuk0ZW01';
// Browser calls the Vercel proxy only; backend URL/secret stay server-side.
export const PASSPORT_ENDPOINT = '/api/passport';
export const ORDER_STATUSES = ['Paid', 'Application Incomplete', 'Processing', 'Ready for Pickup', 'Shipped', 'Completed'];
const TRANSITIONS = {
  'Application Incomplete': ['Paid', 'Processing'],
  'Paid': ['Application Incomplete', 'Processing', 'Ready for Pickup', 'Shipped', 'Completed'],
  'Processing': ['Ready for Pickup', 'Shipped', 'Completed'],
  'Ready for Pickup': ['Completed'],
  'Shipped': ['Completed'],
  'Completed': []
};
export const isSandboxHostname = (h) => /passport-hardenin|aex-git-|-git-.*vercel\.app$/i.test(String(h || ''));
export const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());
export const isValidSessionId = (v) => /^cs_test_[A-Za-z0-9_]+$/.test(String(v || '').trim());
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
export function classifySession(session, applicationComplete) {
  if (!session || session.livemode) return { outcome: 'rejected', orderStatus: null };
  if (session.payment_status === 'paid') return { outcome: 'paid', orderStatus: applicationComplete ? 'Paid' : 'Application Incomplete' };
  if (session.status === 'expired') return { outcome: 'abandoned', orderStatus: 'Application Incomplete' };
  return { outcome: 'unpaid', orderStatus: 'Application Incomplete' };
}
export function canTransition(from, to) { return from === to || (TRANSITIONS[from] || []).includes(to); }
// Flat payload matching the deployed AEXDBSEND handler (Passport.gs).
// The old fall-through handler dropped email, the session id and the photo,
// causing 'Valid email is required'. The browser never claims Paid: with no
// session the status is Application Incomplete; with a session the server
// verifies it (paid, $100, email match) before any Paid status, and without
// STRIPE_TEST_SECRET_KEY it records pending verification, never Paid.
export function buildRegistrationPayload({ sessionId, email, fields = {}, photoBase64 = '', photoName = '', photoMimeType = '', policy = null, testMode = true }) {
  const clean = {};
  for (const [k, v] of Object.entries(fields)) if (typeof v === 'string') clean[k] = v.trim();
  const em = String(email || clean.email || '').trim();
  const name = clean.fullName || clean.name || '';
  const sid = isValidSessionId(sessionId) ? sessionId.trim() : '';
  return {
    action: 'register', type: 'passport', tab: 'PassportRegistrations',
    targetSheet: testMode ? 'PassportRegistrations_TEST' : 'PassportRegistrations', testMode, environment: testMode ? 'TEST' : 'LIVE', ...(policy || {}),
    email: em, Email: em, applicantEmail: em, emailAddress: em,
    fullName: testMode && name && !/^TEST\b/i.test(name) ? 'TEST - ' + name : name,
    instagram: clean.instagram || '', city: clean.city || '',
    delivery: clean.delivery || '', address: clean.address || '',
    session_id: sid, stripeSessionId: sid, checkoutSessionId: sid,
    amountExpected: 100, currency: 'usd',
    status: sid ? 'Pending verification' : 'Application Incomplete',
    paymentStatus: sid ? 'Pending verification' : 'Application Incomplete',
    photoBase64, photoName, photoMimeType, fields: clean
  };
}
export function missingFields(fields = {}, hasPhoto = false) {
  const missing = [];
  if (!String(fields.fullName || '').trim()) missing.push('full name');
  if (!isValidEmail(fields.email)) missing.push('a valid email');
  if (!String(fields.instagram || '').trim()) missing.push('Instagram handle');
  if (!String(fields.city || '').trim()) missing.push('city');
  if (!String(fields.delivery || '').trim()) missing.push('delivery option');
  if (/ship|mail|deliver/i.test(fields.delivery || '') && !String(fields.address || '').trim()) missing.push('shipping address');
  if (!hasPhoto) missing.push('passport photo');
  return missing;
}
function readPhoto(file) {
  return new Promise((resolve) => {
    if (!file || !file.size) return resolve({});
    const r = new FileReader();
    r.onload = () => resolve({ photoBase64: String(r.result || '').split(',')[1] || '', photoName: file.name || 'passport-photo.jpg', photoMimeType: file.type || 'image/jpeg' });
    r.onerror = () => resolve({});
    r.readAsDataURL(file);
  });
}
function initBrowser() {
  if (typeof window === 'undefined' || !isSandboxHostname(window.location.hostname)) return;
  window.AEX_PASSPORT_ENDPOINT = PASSPORT_ENDPOINT;
  const { sessionId, email } = parseReturnParams(window.location.search);
  if (sessionId) {
    sessionStorage.setItem('aex_passport_session', sessionId);
    const u = new URL(window.location.href);
    u.searchParams.delete('session_id');
    history.replaceState(null, '', u.toString());
  }
  const sid = sessionId || sessionStorage.getItem('aex_passport_session') || '';
  const enhance = () => {
    document.querySelectorAll('a[href*="buy.stripe.com"]').forEach((a) => { a.href = paymentLinkWithEmail(email); });
    const form = document.querySelector('#passport-form');
    if (!form || form.dataset.hardened) return;
    form.dataset.hardened = '1'; form.noValidate = true;
    const note = document.createElement('p');
    note.id = 'passport-hardening-note'; note.setAttribute('role', 'status');
    note.textContent = sid ? 'TEST mode: payment return received. Complete the form with the same email used at checkout; payment is verified server-side before any Paid status.' : 'TEST mode: no payment session yet. Register/pay first, or submit now and this will be recorded as Application Incomplete (never Paid).';
    if (!form.querySelector('[name="email"]')) { const wrap = document.createElement('div'); wrap.innerHTML = '<label>Email (same as checkout) <input name="email" type="email" required placeholder="you@example.com" autocomplete="email"></label>'; const first = form.querySelector('[name="fullName"]'); if (first && first.closest('div')) first.closest('div').before(wrap); else form.prepend(wrap); if (email) wrap.querySelector('input').value = email; } form.prepend(note);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); event.stopImmediatePropagation();
      const data = {}; form.querySelectorAll('input,select,textarea').forEach((el) => { const k = el.name || el.id || ''; if (k && el.type !== 'file') data[k] = el.value; const hint = ((el.placeholder || '') + ' ' + k + ' ' + (el.closest('label') ? el.closest('label').textContent : '')).toLowerCase(); if (el.type === 'email') data.email = el.value; else if (hint.includes('full name') || hint.includes('fullname')) data.fullName = el.value; else if (hint.includes('instagram')) data.instagram = el.value; else if (hint.includes('city')) data.city = el.value; else if (el.tagName === 'SELECT') data.delivery = el.value; else if (el.tagName === 'TEXTAREA') data.address = el.value; });
      const fileInput = form.querySelector('input[type="file"]');
      const file = fileInput && fileInput.files && fileInput.files[0];
      const missing = missingFields(data, !!file);
      if (missing.length) {
        note.textContent = 'Application Incomplete: please add ' + missing.join(', ') + '. Your entries are kept - fix the missing item(s) and submit again.';
        return;
      }
      if (sid && sessionStorage.getItem('aex_passport_submitted') === sid) {
        note.textContent = 'Already submitted for this payment session (duplicate prevented). Do not submit again; check the TEST record instead.';
        return;
      }
      const btn = form.querySelector('[type="submit"]');
      if (btn) btn.disabled = true;
      note.textContent = 'Submitting TEST registration...';
      try {
        const photo = await readPhoto(file);
        const payload = buildRegistrationPayload({ sessionId: sid, email: data.email, fields: data, ...photo });
        const res = await fetch(window.AEX_PASSPORT_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
        const out = await res.json().catch(() => ({}));
        if (!out.ok) throw new Error(out.error || ('HTTP ' + res.status));
        if (sid) sessionStorage.setItem('aex_passport_submitted', sid);
        const serverStatus = out.orderStatus || out.status || (out.paymentVerified ? 'Paid' : 'Application Incomplete'); const status = out.duplicate ? 'Duplicate - already recorded for this payment session; existing status: ' + serverStatus : serverStatus;
        note.textContent = 'TEST registration recorded. Status: ' + status + '. Order status: ' + serverStatus + '. Payment verified: ' + (out.paymentVerified ? 'yes' : 'no') + '. Confirmation email: ' + (out.emailStatus || 'see Sheet EmailStatus') + '. Row: ' + (out.row || 'see Sheet') + '. Verification: ' + (out.verificationNote || out.note || 'see Sheet VerificationNotes') + '.';
      } catch (err) {
        note.textContent = 'Could not submit: ' + err.message + '. Your entries are kept - correct the problem and submit again.';
      } finally { if (btn) btn.disabled = false; }
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', enhance); else enhance();
  new MutationObserver(enhance).observe(document.documentElement, { childList: true, subtree: true });
}
initBrowser();
export const isDuplicate = (seen, sid) => !!sid && (seen || []).includes(sid);
