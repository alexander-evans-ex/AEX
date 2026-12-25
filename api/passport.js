// AEX Passport browser proxy (SANDBOX/PREVIEW).
// Browser code calls /api/passport only. The Apps Script backend URL and
// shared secret stay server-side in Vercel Preview env vars:
// PASSPORT_BACKEND_URL, PASSPORT_SHARED_SECRET. Never expose either to client.
const ALLOWED = new Set([
  'reserve', 'waitlist', 'getConfirmation', 'getResume',
  'completeRegistration', 'register',
  'adminList', 'adminUpdate', 'adminRetryEmail', 'adminPhoto',
  'adminVerifyEntry', 'adminReconcile', 'adminConfigStatus',
]);
const LEGACY = {
  passportReserve: 'reserve',
  passportWaitlist: 'waitlist',
  passportAdminPhoto: 'adminPhoto',
};
export function normalizePassportPayload(input, sharedSecret) {
  const data = { ...(input || {}) };
  data.action = LEGACY[data.action] || data.action;
  if (!ALLOWED.has(data.action)) return null;
  delete data.sharedSecret;
  delete data.tab;
  delete data.type;
  data.testMode = true;
  delete data.livemode;
  if (sharedSecret) data.sharedSecret = sharedSecret;
  return data;
}
async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error('payload_too_large');
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  const url = process.env.PASSPORT_BACKEND_URL;
  const shared = process.env.PASSPORT_SHARED_SECRET;
  if (!url || !shared) return res.status(503).json({ ok: false, error: 'passport_backend_not_configured' });
  let input;
  try { input = await readBody(req); }
  catch (e) {
    const tooLarge = e && e.message === 'payload_too_large';
    return res.status(tooLarge ? 413 : 400).json({ ok: false, error: tooLarge ? 'payload_too_large' : 'invalid_json' });
  }
  const payload = normalizePassportPayload(input, shared);
  if (!payload) return res.status(400).json({ ok: false, error: 'unknown_action' });
  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });
    const text = await upstream.text();
    let json;
    try { json = JSON.parse(text); }
    catch { return res.status(502).json({ ok: false, error: 'backend_invalid_response' }); }
    return res.status(upstream.ok ? 200 : 502).json(json);
  } catch {
    return res.status(502).json({ ok: false, error: 'backend_unreachable' });
  }
}
