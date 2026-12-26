// Vercel route: /api/webhook (handler implementation in ./stripe-webhook.js/stripe-webhook.js;
// nested path was created by GitHub web editor — rename to api/stripe-webhook.js in a cleanup commit if preferred).
export { default, config, verifyStripeSignature, isDuplicate } from './stripe-webhook.js/stripe-webhook.js';
