/**
 * Pieces of Hope: the one place for deploy-time configuration.
 *
 * Nothing here is secret. Everything in this file is shipped to the browser.
 * Never put CRM credentials, API keys, session tokens or database details here.
 */
export const POH_CONFIG = Object.freeze({
  /**
   * Base URL of the CRM public API, ending in /api/v1/public (no trailing slash).
   * This is the production CRM API (documented in the CRM repo: docs/pieces-of-hope.md).
   * The CRM must list this website's origin in PUBLIC_SITE_ORIGINS, or browsers
   * are refused by CORS.
   * Set it to '' to switch the feature off: the homepage section then stays hidden
   * and the Pieces of Hope pages show a "coming soon" message.
   *
   * Local development (localhost / 127.0.0.1 only; this value is never edited):
   *   ?poh-api=http://localhost:4000/api/v1/public   use a local CRM backend
   *   ?poh-api=off                                   back to this default
   * The override is remembered for the browser tab (sessionStorage) and is
   * ignored on every other host. See api.js.
   */
  apiBaseUrl: 'https://the-good-box-project-crm.onrender.com/api/v1/public',

  /**
   * Used instead of apiBaseUrl when the site itself runs on localhost / 127.0.0.1,
   * so local testing talks to a local CRM backend by default and never to production.
   * ?poh-api=… still overrides it. Set to '' to use apiBaseUrl locally as well.
   */
  localApiBaseUrl: 'http://localhost:4000/api/v1/public',

  /**
   * Request timing. The production CRM runs on Render, which puts an idle service
   * to sleep; the first request after that waits while it starts again (often
   * 30 to 60 seconds). See send() in api.js.
   */
  timing: {
    /** Page loads (listings, campaign, updates, status checks): total time allowed, retry included. */
    loadBudgetMs: 60000,
    /** Automatic retries of a page-load GET after a network error, timeout, 502, 503 or 504. */
    loadRetries: 1,
    /** Wait before a retry; doubled for each further retry. */
    retryDelayMs: 2500,
    /** Show "Waking up our server…" once a visible load or submission takes longer than this. */
    wakingNoticeAfterMs: 6000,
    /** Background progress refresh on the campaign page: short, no retry, no message. */
    pollTimeoutMs: 12000,
    /** Donation request submission: one attempt (never retried automatically). */
    submitTimeoutMs: 45000,
  },

  /** How often the campaign page re-reads verified progress while the tab is visible. */
  progressPollMs: 60000,

  /** Optional quick-pick amounts in whole rupees. Visitors can always type their own. */
  suggestedAmountsRupees: [500, 1000, 2500, 5000],

  /** How many campaigns to ask for per page on the listing page (the API allows at most 50). */
  listingPageSize: 12,

  /** Where a donor goes when a payment could not be matched or a submission fails. */
  contactPath: 'contact.html',

  payment: {
    payeeName: 'The Good Box Charitable Trust',

    upi: {
      /** Path from the site root. This is the approved QR used on donate.html. */
      qrImagePath: 'assets/images/donation-qr.jpg',
      /** Printed on the approved QR image itself. */
      upiId: 'THEGOODBOXTRUST@SRCB',
    },

    /**
     * Bank transfer details: CONFIGURATION REQUIRED.
     * The site has no approved bank details anywhere. Fill these in only with
     * details the trust has approved. Until accountNumber and ifsc are set,
     * the bank transfer option is shown as unavailable.
     */
    bank: {
      accountName: '',
      accountNumber: '',
      ifsc: '',
      bankName: '',
      branch: '',
    },
  },
});

/** True when both required bank fields are present. */
export function isBankConfigured(bank = POH_CONFIG.payment.bank) {
  return Boolean(bank && bank.accountNumber && bank.ifsc && bank.accountName);
}
