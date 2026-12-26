/**
 * AEEX Passport — ISOLATED SANDBOX backend entry point.
 *
 * This project is intentionally separate from the Production AEXDBSEND
 * Apps Script project. It routes ONLY passport sandbox actions.
 * It does not serve shows/projects, does not read the production
 * spreadsheet, and refuses live-mode requests.
 *
 * Configuration is read exclusively from Script Properties (see README.md).
 * No secret values, production Sheet IDs, or production Drive IDs are in code.
 */

var SANDBOX_ACTIONS = {
  reserve: true,
  waitlist: true,
  getConfirmation: true,
  getResume: true,
  completeRegistration: true,
  register: true,
  stripeWebhook: true,
  adminList: true,
  adminUpdate: true,
  adminRetryEmail: true,
  adminPhoto: true,
  adminVerifyEntry: true,
  adminReconcile: true,
  adminConfigStatus: true
};

function doGet() {
  return v2Json_({
    ok: true,
    service: 'aex-passport-sandbox-backend',
    sandbox: true,
    liveEnabled: false
  });
}

function doPost(e) {
  var data = {};
  try {
    data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return v2Json_({ ok: false, error: 'invalid_json' });
  }
  return handlePassportSandbox(data);
}

function handlePassportSandbox(data) {
  data = data || {};
  try {
    // Hard isolation guard: this deployment can never process live traffic.
    if (data.testMode === false || data.livemode === true) {
      return v2Json_({ ok: false, error: 'live_mode_not_enabled_in_sandbox_backend' });
    }
    if (!SANDBOX_ACTIONS[data.action]) {
      return v2Json_({ ok: false, error: 'unknown_action' });
    }
    switch (data.action) {
      case 'reserve': return v2Reserve_(data);
      case 'waitlist': return v2Waitlist_(data);
      case 'getConfirmation':
      case 'getResume': return v2GetConfirmation_(data);
      case 'completeRegistration': return v2Complete_(data);
      case 'register': return v2Register_(data);
      case 'stripeWebhook': return v2Webhook_(data);
      case 'adminList':
      case 'adminUpdate':
      case 'adminRetryEmail':
      case 'adminPhoto':
      case 'adminVerifyEntry':
      case 'adminReconcile':
      case 'adminConfigStatus':
        return v2Admin_(data);
      default:
        return v2Json_({ ok: false, error: 'unknown_action' });
    }
  } catch (err) {
    // Never echo request payloads (they may contain form data) in errors.
    return v2Json_({ ok: false, error: 'backend_error', detail: String(err && err.message || err).slice(0, 200) });
  }
}
