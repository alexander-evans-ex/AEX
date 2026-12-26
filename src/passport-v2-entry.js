// Entry point. Patch2 first (reserve via real href + form UX), then V2, then patch (resume submit).
import './passport-policy.js';
import './passport-v2-patch2.js';
import './passport-v2.js/passport-v2.js';
import './passport-v2-patch.js/passport-v2-patch.js';
import './passport-email-prefill.js';
import './passport-admin-mask.js';
import './passport-admin-enhance.js';
