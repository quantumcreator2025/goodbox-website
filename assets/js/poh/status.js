/**
 * Pieces of Hope: "check a submission status" (GET /donation-requests/:reference).
 *
 * The CRM returns only the reference, status, campaign slug and submission time:
 * no amount and no donor data. The wording never claims more than the status says.
 */
import { POH_CONFIG } from './config.js';
import { ApiError, getDonationRequestStatus, normalizeReferenceInput } from './api.js';
import { campaignUrl, h, siteUrl, WAKING_MESSAGE } from './components.js';
import { formatDate } from './format.js';

const contactLink = (label = 'contact us') => h('a', { href: siteUrl(POH_CONFIG.contactPath) }, label);

/** Plain-language description of a status. Returns { tone, title, body: (string|Node)[] }. */
export function describeStatus(status) {
  switch (status) {
    case 'APPROVED':
      return { tone: 'approved', title: 'Verified', body: ['Verified by our team and added to the campaign total.'] };
    case 'REJECTED':
      return {
        tone: 'rejected',
        title: 'Not matched',
        body: ['Our team could not match this payment. Please ', contactLink(), ' and quote this reference.'],
      };
    case 'UNDER_REVIEW':
      return {
        tone: 'pending',
        title: 'Being reviewed',
        body: ['Our team is checking this payment against the trust’s bank statement. The campaign total changes only once it is verified.'],
      };
    default:
      return {
        tone: 'pending',
        title: 'Received, awaiting verification',
        body: ['We have your payment details. Our team will check them against the trust’s bank statement. The campaign total changes only once it is verified.'],
      };
  }
}

function errorText(error) {
  if (!(error instanceof ApiError)) return 'The status could not be checked right now. Please try again in a moment.';
  if (error.kind === 'config') return 'Status checks are not available yet.';
  if (error.code === 'INVALID_REFERENCE') return error.message;
  if (error.status === 404) return 'We couldn’t find a submission with this reference. Please check it and try again.';
  if (error.rateLimited) return 'Too many status checks in a short time. Please wait a few minutes and try again.';
  return error.message || 'The status could not be checked right now. Please try again in a moment.';
}

/**
 * @param {object} [opts]
 * @param {string} [opts.reference]     Known reference: shows just a "Check status" button.
 * @param {boolean} [opts.showCampaignLink] Link to the campaign (when it is still published).
 * @param {string} [opts.idPrefix]       Unique prefix for element ids.
 * @returns {{ el: HTMLElement, check: (ref?: string) => Promise<void> }}
 */
export function createStatusChecker({ reference = '', showCampaignLink = false, idPrefix = 'poh-status' } = {}) {
  const result = h('div', { class: 'poh-status-check__result', 'aria-live': 'polite' });
  const button = h('button', { type: 'submit', class: reference ? 'poh-link-btn' : 'poh-btn poh-btn--primary' }, 'Check status');
  const input = reference ? null : h('input', {
    id: `${idPrefix}-ref`,
    class: 'poh-input poh-mono',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    maxlength: '20',
    placeholder: 'e.g. POH-E7F2X7UD',
    'aria-describedby': `${idPrefix}-hint`,
  });

  let busy = false;
  async function check(value) {
    if (busy) return;
    const ref = normalizeReferenceInput(value ?? (reference || input?.value || ''));
    if (input && value) input.value = ref;
    busy = true;
    button.disabled = true;
    const label = button.textContent;
    button.textContent = 'Checking…';
    result.replaceChildren(h('p', { class: 'poh-muted' }, 'Checking the status…'));
    try {
      const status = await getDonationRequestStatus(ref, {
        onSlow: () => result.replaceChildren(h('p', { class: 'poh-muted' }, `Still checking. ${WAKING_MESSAGE}`)),
      });
      const info = describeStatus(status.status);
      const submitted = formatDate(status.submittedAt);
      result.replaceChildren(h('div', { class: `poh-status-result poh-status-result--${info.tone}` },
        h('p', { class: 'poh-status-result__title' }, info.title),
        h('p', {}, ...info.body),
        h('p', { class: 'poh-status-result__meta' },
          `Reference ${status.reference}`, submitted ? ` · submitted ${submitted}` : ''),
        showCampaignLink && status.campaignSlug
          ? h('p', {}, h('a', { href: campaignUrl(status.campaignSlug) }, 'View the campaign'))
          : null));
    } catch (error) {
      result.replaceChildren(h('div', { class: 'poh-status-result poh-status-result--error', role: 'alert' }, errorText(error)));
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = label;
    }
  }

  const form = h('form', { class: 'poh-status-check__form', novalidate: true },
    input ? h('div', { class: 'poh-status-check__field' },
      h('label', { class: 'poh-label', for: input.id }, 'Submission reference'),
      input) : null,
    button);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    check();
  });

  const el = h('div', { class: 'poh-status-check' },
    form,
    input ? h('p', { class: 'poh-hint', id: `${idPrefix}-hint` }, 'The reference you were shown after submitting your payment details, starting with POH-.') : null,
    result);
  return { el, check };
}

/**
 * Standalone "Check a submission status" panel, created entirely in JS.
 * Pre-fills (and checks) ?ref=POH-XXXXXXXX when present.
 */
export function mountStatusLookup(container) {
  if (!container) return null;
  const checker = createStatusChecker({ showCampaignLink: true, idPrefix: 'poh-lookup' });
  const section = h('section', { class: 'poh-lookup', id: 'check-status', 'aria-labelledby': 'poh-lookup-title' },
    h('h2', { class: 'poh-lookup__title', id: 'poh-lookup-title' }, 'Already sent a payment?'),
    h('p', { class: 'poh-muted' }, 'Check whether our team has verified the payment details you submitted.'),
    checker.el);
  container.append(section);
  try {
    const ref = new URLSearchParams(window.location.search).get('ref');
    if (ref) {
      checker.check(ref);
      // Arriving from a ?ref= link: bring the result into view (it sits below the campaign list).
      requestAnimationFrame(() => section.scrollIntoView({ block: 'start' }));
    }
  } catch { /* ignore */ }
  return section;
}
