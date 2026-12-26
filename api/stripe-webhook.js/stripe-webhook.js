import crypto from 'node:crypto';
// AEX Passport Stripe webhook. Env NAMES only; Eddy sets values in Vercel per
// environment (Preview=sandbox secret/backend, Production=live secret/backend):
// STRIPE_WEBHOOK_SECRET, PASSPORT_BACKEND_URL, PASSPORT_SHARED_SECRET.
// Mode is forced from VERCEL_ENV/PASSPORT_MODE and must match event.livemode:
// a test event can never reach the production backend and vice versa.
export const config = { api: { bodyParser: false } };
const seen = new Set();
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || !header) return false;
  const parts = {};
  String(header).split(',').forEach(p => { const i = p.indexOf('='); parts[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  const t = Number(parts.t); if (!t || Math.abs(nowSec - t) > toleranceSec || !parts.v1) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function webhookMode(env = process.env) {
  const vercel = String(env.VERCEL_ENV || '').toLowerCase();
  const explicit = String(env.PASSPORT_MODE || '').toLowerCase();
  const fromVercel = vercel === 'production' ? 'live' : 'sandbox';
  if (explicit && explicit !== 'live' && explicit !== 'sandbox') return null;
  if (explicit && vercel && explicit !== fromVercel) return null;
  return explicit || fromVercel;
}
export function isDuplicate(eventId, store = seen) { if (!eventId) return false; if (store.has(eventId)) return true; store.add(eventId); return false; }
async function raw(req) { const chunks = []; for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); return Buffer.concat(chunks).toString('utf8'); }
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const body = await raw(req);
  if (!verifyStripeSignature(body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET)) { console.error('stripe-webhook invalid_signature'); return res.status(400).json({ error: 'invalid_signature' }); }
  let event; try { event = JSON.parse(body); } catch { return res.status(400).json({ error: 'invalid_json' }); }
  if (!['checkout.session.completed', 'charge.refunded'].includes(event.type)) return res.status(200).json({ received: true, ignored: true });
  const mode = webhookMode();
  if (!mode) return res.status(503).json({ error: 'passport_mode_misconfigured' });
  if ((mode === 'live') !== !!event.livemode) { console.error('stripe-webhook mode_mismatch', event.type); return res.status(400).json({ error: 'mode_mismatch' }); }
  if (isDuplicate(event.id)) return res.status(200).json({ received: true, duplicate: true });
  const url = process.env.PASSPORT_BACKEND_URL, shared = process.env.PASSPORT_SHARED_SECRET;
  if (!url || !shared) { seen.delete(event.id); console.error('stripe-webhook webhook_not_configured', event.type); return res.status(503).json({ error: 'webhook_not_configured' }); }
  const obj = (event.data && event.data.object) || {};
  const payload = { tab: 'PassportRegistrations', type: 'passport', action: 'stripeWebhook', sharedSecret: shared, testMode: mode !== 'live', livemode: mode === 'live', eventId: event.id, eventType: event.type, sessionId: event.type === 'checkout.session.completed' ? obj.id : '', chargeId: event.type === 'charge.refunded' ? obj.id : '', paymentIntentId: obj.payment_intent || '', clientReferenceId: obj.client_reference_id || '', customerEmail: (obj.customer_details && obj.customer_details.email) || obj.customer_email || (obj.billing_details && obj.billing_details.email) || '', customerName: (obj.customer_details && obj.customer_details.name) || (obj.billing_details && obj.billing_details.name) || '' };
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
  let backend = null; try { backend = await r.json(); } catch {}
  const backendError = backend && typeof backend.error === 'string' ? backend.error.slice(0, 200) : null;
  if (!r.ok) { seen.delete(event.id); console.error('stripe-webhook backend_failed', event.type, r.status, backendError); return res.status(502).json({ error: 'backend_failed', backendStatus: r.status, backendError }); }
  if (backend && backend.ok === false) { seen.delete(event.id); console.error('stripe-webhook backend_rejected', event.type, backendError); return res.status(502).json({ error: 'backend_rejected', backendError }); }
  return res.status(200).json({ received: true });
}
