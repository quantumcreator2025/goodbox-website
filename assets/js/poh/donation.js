/**
 * Pieces of Hope: contribution flow on the campaign page.
 *
 *  1. Amount   → any valid amount (suggested chips are optional)
 *  2. Pay      → UPI QR or bank transfer, done in the donor's own app
 *  3. Confirm  → donor submits amount, UTR and date as a donation REQUEST
 *  4. Done     → "awaiting verification" with a reference
 *
 * Submitting details never changes the public total. Only CRM-verified
 * donations do, and the page reads those through the progress endpoint.
 *
 * Client-side checks mirror the CRM (PublicDonationRequestDto and
 * PublicService.submitDonationRequest), so visitors get friendly messages
 * before the server has to refuse anything.
 */
import { POH_CONFIG, isBankConfigured } from './config.js';
import { ApiError, newIdempotencyKey, submitDonationRequest } from './api.js';
import { createCopyButton, createWakingNotice, h, siteUrl } from './components.js';
import {
  formatPaise, formatPercent, isoDaysBefore, paiseToInputValue, parseRupeesToPaise, todayInIndiaISO,
} from './format.js';
import { fundraisingStatus } from './model.js';
import { prefersReducedMotion } from './reveal.js';
import { createStatusChecker } from './status.js';

// Used only if the CRM does not send limits (it always does on the detail endpoint).
const DEFAULT_MIN_PAISE = 100; // ₹1
const DEFAULT_MAX_PAISE = 100_000_000; // ₹10,00,000
const MAX_PAYMENT_AGE_DAYS = 90;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9 ./-]{5,39}$/; // the CRM's own pattern
const PHONE_RE = /^\+?(?:\d{10}|\d{12})$/; // after removing spaces and hyphens, as the CRM does
const MARKUP_RE = /<[a-z!/?]/i; // the CRM refuses HTML-like text
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const STEPS = ['amount', 'pay', 'confirm', 'done'];
const SUBMIT_SLOW_MESSAGE = 'Still sending your details. Our server may be waking up, which can take up to a minute. Please keep this page open.';

const MSG = {
  name: 'Please enter your name (2 to 120 characters).',
  nameMarkup: 'Please use plain text in your name (no “<” characters).',
  email: 'Please enter a valid email address.',
  phone: 'Enter a 10-digit mobile number, or 12 digits with the country code (e.g. 9876543210 or +919876543210), or leave it blank.',
  method: 'Please choose how you paid.',
  reference: 'Please enter the full reference exactly as shown in your app: 6 to 40 letters or digits (spaces, “.”, “/” and “-” are allowed).',
  date: 'Please enter a valid payment date.',
  consent: 'Please confirm the payment details to continue.',
};

/**
 * The CRM sends validation errors as one message: NestJS DTO messages joined
 * with ", " (they name the property, e.g. "email must be an email"), or a single
 * plain sentence from the service (e.g. "Payment date cannot be in the future").
 * Each rule maps one of those onto a form field with a friendly message.
 */
const SERVER_RULES = [
  { field: 'amount', property: /\bamountPaise\b/, sentence: /^Amount must be between\b/, fallback: 'Please check the amount.' },
  { field: 'name', property: /\bdonorName\b/, sentence: /^(Enter your name|Name\b)/, fallback: MSG.name },
  { field: 'email', property: /\bemail\b/, sentence: null, fallback: MSG.email },
  { field: 'phone', property: /\bphone\b/, sentence: /^Phone:/, fallback: MSG.phone, friendly: true },
  { field: 'method', property: /\bpaymentMethod\b/, sentence: null, fallback: MSG.method },
  { field: 'reference', property: /\btransactionReference\b/, sentence: /transaction reference/i, fallback: MSG.reference, friendly: true },
  { field: 'date', property: /\bpaymentDate\b/, sentence: /^Payment date\b/, fallback: MSG.date },
  { field: 'consent', property: /\bconsent\b/, sentence: null, fallback: MSG.consent },
];

export function initDonation(root, { campaign, mosaic }) {
  const $ = (selector) => root.querySelector(selector);
  let current = campaign;
  let step = 'amount';
  let reconcileMode = false; // donor already paid for a funded/closed campaign
  let amountPaise = null;
  let idempotency = null; // { key, fingerprint }
  let submitting = false;

  const els = {
    steps: $('[data-poh-steps]'),
    closed: $('[data-poh-closed]'),
    closedTitle: $('[data-poh-closed-title]'),
    closedBody: $('[data-poh-closed-body]'),
    reconcile: $('[data-poh-reconcile]'),
    amount: $('#poh-amount'),
    suggest: $('[data-poh-suggest]'),
    amountHint: $('[data-poh-amount-hint]'),
    amountError: $('[data-poh-amount-error]'),
    preview: $('[data-poh-preview]'),
    toPay: $('[data-poh-to-pay]'),
    payAmount: $('[data-poh-pay-amount]'),
    methodInputs: [...root.querySelectorAll('input[name="poh-method"]')],
    bankOption: $('[data-poh-bank-option]'),
    upiPanel: $('[data-poh-panel="UPI"]'),
    bankPanel: $('[data-poh-panel="BANK_TRANSFER"]'),
    goalNotice: $('[data-poh-goal-notice]'),
    toConfirm: $('[data-poh-to-confirm]'),
    form: $('[data-poh-form]'),
    formError: $('[data-poh-form-error]'),
    submit: $('[data-poh-submit]'),
    backFromConfirm: $('[data-poh-back-confirm]'),
    reference: $('[data-poh-ref]'),
    referenceCopy: $('[data-poh-ref-copy]'),
    restart: $('[data-poh-restart]'),
    previous: $('[data-poh-previous]'),
  };

  // "Still sending…" under the submit button if the server is slow to answer (Render cold start).
  const submitWait = createWakingNotice({ inline: true });
  // Outside the form: the form is aria-busy while sending, which can silence live regions inside it.
  els.form.after(submitWait.el);

  const fields = {
    amount: $('#poh-f-amount'),
    name: $('#poh-f-name'),
    email: $('#poh-f-email'),
    phone: $('#poh-f-phone'),
    method: $('#poh-f-method'),
    reference: $('#poh-f-ref'),
    date: $('#poh-f-date'),
    consent: $('#poh-f-consent'),
  };

  /* ---------- Limits ---------- */

  const limits = () => ({
    min: current.minDonationPaise && current.minDonationPaise > 0 ? current.minDonationPaise : DEFAULT_MIN_PAISE,
    max: current.maxDonationPaise && current.maxDonationPaise > 0 ? current.maxDonationPaise : DEFAULT_MAX_PAISE,
  });

  /** The CRM checks payment dates in India time: not in the future, at most 90 days old. */
  const dateBounds = () => {
    const max = todayInIndiaISO();
    return { max, min: isoDaysBefore(max, MAX_PAYMENT_AGE_DAYS) };
  };

  function amountProblem(paise, raw) {
    const { min, max } = limits();
    if (!raw.trim()) return 'Please enter an amount.';
    if (paise === null || paise <= 0) return 'Please enter a valid amount, for example 500 or 1500.50.';
    if (paise < min) return `The minimum contribution is ${formatPaise(min)}.`;
    if (max && paise > max) return `The maximum for a single contribution here is ${formatPaise(max)}. For larger gifts, please contact us.`;
    return '';
  }

  /* ---------- Navigation ---------- */

  function goTo(next, { focus = true } = {}) {
    step = next;
    for (const name of STEPS) {
      const panel = root.querySelector(`[data-step="${name}"]`);
      if (panel) panel.hidden = name !== next;
    }
    els.steps.hidden = reconcileMode || next === 'done';
    els.steps.querySelectorAll('[data-step-marker]').forEach((li) => {
      const index = STEPS.indexOf(li.dataset.stepMarker);
      li.classList.toggle('is-done', index < STEPS.indexOf(next));
      if (li.dataset.stepMarker === next) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });
    if (focus) {
      const title = root.querySelector(`[data-step="${next}"] .poh-step__title`);
      if (title) {
        title.focus({ preventScroll: true });
        const top = root.getBoundingClientRect().top;
        if (top < 0 || top > window.innerHeight * 0.6) {
          root.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        }
      }
    }
  }

  /* ---------- Step 1: amount ---------- */

  function renderSuggestions() {
    const { min, max } = limits();
    const chips = POH_CONFIG.suggestedAmountsRupees
      .map((r) => r * 100)
      .filter((p) => p >= min && (!max || p <= max))
      .map((p) => h('button', {
        type: 'button',
        class: 'poh-chip',
        'aria-pressed': 'false',
        dataset: { paise: String(p) },
        onclick: () => {
          els.amount.value = paiseToInputValue(p);
          onAmountInput();
          els.amount.focus();
        },
      }, formatPaise(p)));
    els.suggest.replaceChildren(...chips);
    els.suggest.hidden = chips.length === 0;

    const parts = [`Any amount from ${formatPaise(min)}`];
    if (max) parts.push(` up to ${formatPaise(max)}`);
    els.amountHint.textContent = `${parts.join('')}. The suggestions are optional.`;
  }

  function onAmountInput() {
    const raw = els.amount.value;
    const paise = parseRupeesToPaise(raw);
    els.suggest.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.paise) === paise)));
    els.amountError.textContent = '';
    els.amount.removeAttribute('aria-invalid');
    if (!raw.trim() || amountProblem(paise, raw)) {
      els.preview.textContent = '';
      mosaic?.setPreview(null);
      return;
    }
    renderPreview(paise);
  }

  /** A clearly labelled "what if" preview; it never changes the real figures. */
  function renderPreview(paise) {
    const { targetAmountPaise: target, collectedAmountPaise: collected, remainingAmountPaise: remaining } = current;
    if (!(target > 0)) { els.preview.textContent = ''; return; }
    const after = ((collected + paise) / target) * 100;
    let message = collected + paise >= target
      ? `Once verified, ${formatPaise(paise)} would complete this picture.`
      : `Once verified, ${formatPaise(paise)} would bring this picture to about ${formatPercent(after)} complete.`;
    if (remaining > 0 && paise > remaining) message += ` That is more than the ${formatPaise(remaining)} still needed.`;
    els.preview.textContent = message;
    mosaic?.setPreview(Math.min(100, after));
  }

  function continueToPay() {
    const raw = els.amount.value;
    const paise = parseRupeesToPaise(raw);
    const problem = amountProblem(paise, raw);
    if (problem) {
      els.amountError.textContent = problem;
      els.amount.setAttribute('aria-invalid', 'true');
      els.amount.focus();
      return;
    }
    amountPaise = paise;
    renderPayAmounts();
    goTo('pay');
  }

  /* ---------- Step 2: pay ---------- */

  function detailRow(label, value, { copy = false, mono = false } = {}) {
    return [
      h('dt', {}, label),
      h('dd', {}, h('span', { class: mono ? 'poh-mono' : null }, value), copy ? createCopyButton(value, 'Copy') : null),
    ];
  }

  function renderPaymentPanels() {
    const { payment } = POH_CONFIG;

    const qr = els.upiPanel.querySelector('[data-poh-qr]');
    qr.src = siteUrl(payment.upi.qrImagePath);
    const upiDetails = els.upiPanel.querySelector('[data-poh-upi-details]');
    upiDetails.replaceChildren(
      ...(payment.upi.upiId ? detailRow('UPI ID', payment.upi.upiId, { copy: true, mono: true }) : []),
      ...detailRow('Payee', payment.payeeName),
    );

    const bankReady = isBankConfigured(payment.bank);
    const bankInput = els.methodInputs.find((i) => i.value === 'BANK_TRANSFER');
    bankInput.disabled = !bankReady;
    els.bankOption.classList.toggle('is-disabled', !bankReady);
    els.bankOption.querySelector('[data-poh-bank-desc]').textContent = bankReady
      ? 'NEFT, IMPS or RTGS from your bank'
      : 'Bank details will be published soon. Please use UPI for now.';
    // The "Paid by" choice on the confirmation form must not offer a method the NGO has not published.
    const bankChoice = fields.method.querySelector('option[value="BANK_TRANSFER"]');
    if (bankChoice) {
      bankChoice.disabled = !bankReady;
      bankChoice.hidden = !bankReady;
    }

    if (bankReady) {
      const b = payment.bank;
      els.bankPanel.querySelector('[data-poh-bank-details]').replaceChildren(
        ...detailRow('Account name', b.accountName, { copy: true }),
        ...detailRow('Account number', b.accountNumber, { copy: true, mono: true }),
        ...detailRow('IFSC', b.ifsc, { copy: true, mono: true }),
        ...(b.bankName ? detailRow('Bank', b.bankName) : []),
        ...(b.branch ? detailRow('Branch', b.branch) : []),
      );
    }
  }

  function renderPayAmounts() {
    const text = formatPaise(amountPaise);
    els.payAmount.textContent = text;
    root.querySelectorAll('[data-poh-amount-inline]').forEach((el) => { el.textContent = text; });
    root.querySelectorAll('[data-poh-amount-copy]').forEach((slot) => {
      slot.replaceChildren(createCopyButton(paiseToInputValue(amountPaise), 'Copy amount'));
    });
  }

  function selectedMethod() {
    return els.methodInputs.find((i) => i.checked)?.value || 'UPI';
  }

  function onMethodChange() {
    const method = selectedMethod();
    els.upiPanel.hidden = method !== 'UPI';
    els.bankPanel.hidden = method !== 'BANK_TRANSFER';
  }

  function continueToConfirm() {
    fields.amount.value = paiseToInputValue(amountPaise);
    fields.method.value = selectedMethod();
    applyDateBounds();
    if (!fields.date.value) fields.date.value = dateBounds().max;
    goTo('confirm');
  }

  /* ---------- Step 3: confirm ---------- */

  function setFieldError(input, message) {
    const errorEl = root.querySelector(`#${input.id}-error`);
    if (errorEl) errorEl.textContent = message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function applyDateBounds() {
    const { min, max } = dateBounds();
    fields.date.min = min;
    fields.date.max = max;
  }

  function validateForm() {
    const problems = [];
    const check = (input, message) => {
      setFieldError(input, message);
      if (message) problems.push({ input, message });
    };

    const paise = parseRupeesToPaise(fields.amount.value);
    check(fields.amount, amountProblem(paise, fields.amount.value));

    const name = fields.name.value.trim().replace(/\s+/g, ' ');
    check(fields.name, name.length < 2 || name.length > 120 ? MSG.name
      : MARKUP_RE.test(name) || CONTROL_RE.test(name) ? MSG.nameMarkup : '');

    const email = fields.email.value.trim();
    check(fields.email, !email ? 'Please enter your email address.' : !EMAIL_RE.test(email) || email.length > 200 ? MSG.email : '');

    // Optional. Sent without separators; the CRM accepts 10 digits or 12 with the country code.
    const phone = fields.phone.value.trim().replace(/[\s()-]+/g, '');
    check(fields.phone, phone && !PHONE_RE.test(phone) ? MSG.phone : '');

    const method = fields.method.value;
    check(fields.method, method === 'UPI' || method === 'BANK_TRANSFER' ? '' : MSG.method);

    const reference = fields.reference.value.trim().replace(/\s+/g, ' ');
    const referenceCore = reference.toUpperCase().replace(/[\s\-./]/g, '');
    check(fields.reference, !reference
      ? 'Please enter the transaction reference (UTR) from your app.'
      : !REF_RE.test(reference) || referenceCore.length < 6 ? MSG.reference : '');

    const date = fields.date.value;
    const { min, max } = dateBounds();
    check(fields.date, !date ? 'Please enter the payment date.'
      : !/^\d{4}-\d{2}-\d{2}$/.test(date) ? MSG.date
        : date > max ? 'The payment date cannot be in the future.'
          : date < min ? `Payments made more than ${MAX_PAYMENT_AGE_DAYS} days ago can’t be reported here. Please contact us with the details.` : '');

    check(fields.consent, fields.consent.checked ? '' : MSG.consent);

    return {
      problems,
      payload: {
        amountPaise: paise,
        donorName: name,
        email,
        ...(phone ? { phone } : {}),
        paymentMethod: method,
        transactionReference: reference,
        paymentDate: date,
        consent: fields.consent.checked,
      },
    };
  }

  /** @param {string|Array<string|Node>} message */
  function showFormError(message, problems = []) {
    if (!message || (Array.isArray(message) && !message.length)) {
      els.formError.hidden = true;
      els.formError.replaceChildren();
      return;
    }
    const list = problems.length
      ? h('ul', {}, problems.map((p) => h('li', {}, h('a', { href: `#${p.input.id}`, onclick: (e) => { e.preventDefault(); p.input.focus(); } }, p.message))))
      : null;
    els.formError.replaceChildren(...[h('p', {}, ...[message].flat()), list].filter(Boolean));
    els.formError.hidden = false;
  }

  const contactLink = () => h('a', { href: siteUrl(POH_CONFIG.contactPath) }, 'contact us');

  /** Maps the CRM's validation message onto form fields. Returns the problems it placed. */
  function applyServerMessage(serverMessage) {
    const problems = [];
    if (!serverMessage) return problems;
    for (const rule of SERVER_RULES) {
      const input = fields[rule.field];
      let message = '';
      if (rule.sentence && rule.sentence.test(serverMessage)) message = rule.friendly ? rule.fallback : serverMessage;
      else if (rule.property.test(serverMessage)) message = rule.fallback;
      if (input && message) {
        setFieldError(input, message);
        problems.push({ input, message });
      }
    }
    return problems;
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (submitting) return;
    showFormError('');
    const { problems, payload } = validateForm();
    if (problems.length) {
      showFormError('Please check the highlighted details.', problems);
      problems[0].input.focus();
      return;
    }

    // Same submission (same details) → same key, so a retry is never recorded twice.
    const fingerprint = JSON.stringify(payload);
    if (!idempotency || idempotency.fingerprint !== fingerprint) {
      idempotency = { key: newIdempotencyKey(), fingerprint };
    }

    submitting = true;
    els.form.setAttribute('aria-busy', 'true');
    els.submit.disabled = true;
    els.submit.textContent = 'Submitting…';
    submitWait.el.textContent = '';
    try {
      const result = await submitDonationRequest(current.slug, payload, idempotency.key, {
        onSlow: () => submitWait.show(SUBMIT_SLOW_MESSAGE),
      });
      idempotency = null;
      showDone(result);
    } catch (error) {
      const err = error instanceof ApiError ? error : new ApiError('Something went wrong. Please try again.');
      if (err.rateLimited) {
        // Not safe to retry straight away: the CRM limits submissions per connection and per email.
        showFormError('Too many submissions from this connection or email address in a short time. Please wait a while (up to an hour) before trying again. If you already received a reference for this payment, you don’t need to submit it again.');
      } else if (err.forbiddenOrigin) {
        showFormError(['We couldn’t send your details from this page. Please ', contactLink(), ' with your payment details instead.']);
      } else if (err.kind === 'timeout') {
        // The CRM may have recorded the details even though no answer arrived in time.
        showFormError('This took longer than expected, so we stopped waiting. Your details may already have been received. It’s safe to press “Submit payment details” again: the same submission won’t be recorded twice.');
      } else if (err.retriable) {
        showFormError('We couldn’t confirm that your details were received. Please try again. It’s safe to resubmit; your details won’t be recorded twice.');
      } else if (err.status === 404) {
        showFormError(['This campaign is no longer available for submissions. Please ', contactLink(), ' with your payment details.']);
      } else if (err.code === 'IDEMPOTENCY_KEY_REUSED') {
        idempotency = null; // a fresh key on the next attempt
        showFormError('Your details changed while they were being sent. Please check them and press “Submit payment details” again.');
      } else if (err.status === 400) {
        const fieldProblems = applyServerMessage(err.serverMessage);
        if (fieldProblems.length) showFormError('Please check the highlighted details.', fieldProblems);
        else showFormError(['We couldn’t accept these details. Please check them and try again, or ', contactLink(), '.']);
      } else {
        showFormError(err.message || 'Please check your details and try again.');
      }
      els.formError.focus?.();
    } finally {
      submitting = false;
      submitWait.el.textContent = '';
      els.form.removeAttribute('aria-busy');
      els.submit.disabled = false;
      els.submit.textContent = 'Submit payment details';
    }
  }

  /* ---------- Step 4: done ---------- */

  const doneStatusSlot = h('div', { class: 'poh-done__status' });
  root.querySelector('[data-step="done"] .poh-reference')?.after(doneStatusSlot);

  function showDone({ reference }) {
    els.reference.textContent = reference;
    els.referenceCopy.replaceChildren(createCopyButton(reference, 'Copy reference'));
    doneStatusSlot.replaceChildren(createStatusChecker({ reference, idPrefix: 'poh-done-status' }).el);
    mosaic?.setPreview(null);
    try {
      sessionStorage.setItem(`poh-last-ref:${current.slug}`, reference);
    } catch { /* storage unavailable */ }
    els.closed.hidden = true;
    goTo('done');
    renderPreviousReference(); // hidden on the done step itself; shown again after "Back to the campaign"
  }

  function renderPreviousReference() {
    let reference = null;
    try { reference = sessionStorage.getItem(`poh-last-ref:${current.slug}`); } catch { /* ignore */ }
    if (!reference || step === 'done') {
      els.previous.hidden = true;
      return;
    }
    els.previous.replaceChildren(
      'You submitted payment details for this campaign earlier. Reference ',
      h('strong', { class: 'poh-mono' }, reference),
      '.',
      createStatusChecker({ reference, idPrefix: 'poh-prev-status' }).el,
    );
    els.previous.hidden = false;
  }

  function resetFlow() {
    els.form.reset();
    root.querySelectorAll('.poh-field-error').forEach((el) => { el.textContent = ''; });
    root.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    showFormError('');
    els.amount.value = '';
    els.preview.textContent = '';
    amountPaise = null;
    reconcileMode = false;
    applyAvailability({ initial: true });
    renderPreviousReference();
  }

  /* ---------- Availability (open / funded / closed) ---------- */

  function applyAvailability({ initial = false } = {}) {
    const status = fundraisingStatus(current);
    const open = status === 'open';
    els.goalNotice.hidden = true;

    if (open) {
      els.closed.hidden = true;
      if (initial || step === 'closed') goTo('amount', { focus: false });
      return;
    }

    // Funded or closed. Don't pull someone out of a payment they may be making.
    if (!initial && (step === 'pay' || step === 'confirm')) {
      els.goalNotice.hidden = false;
      els.goalNotice.textContent = status === 'funded'
        ? 'Good news: this picture has just been fully funded. If you have already paid, please still submit your details below.'
        : 'This campaign has just stopped accepting new contributions. If you have already paid, please still submit your details below.';
      return;
    }
    if (step === 'done') return;

    els.closedTitle.textContent = status === 'funded'
      ? 'This picture is complete. Thank you to everyone who placed a piece.'
      : 'This campaign is not accepting new contributions right now.';
    els.closedBody.textContent = status === 'funded'
      ? 'The goal has been reached with verified contributions, so we are no longer asking for payments here. Updates on the work will appear below.'
      : 'Please don’t send new payments for this campaign. You can support another picture below.';
    els.closed.hidden = false;
    els.steps.hidden = true;
    for (const name of STEPS) {
      const panel = root.querySelector(`[data-step="${name}"]`);
      if (panel) panel.hidden = true;
    }
    mosaic?.setPreview(null);
    step = 'closed';
  }

  function startReconcile() {
    reconcileMode = true;
    els.closed.hidden = true;
    fields.amount.value = '';
    applyDateBounds();
    if (!fields.date.value) fields.date.value = dateBounds().max;
    goTo('confirm');
  }

  /* ---------- Wire up ---------- */

  applyDateBounds();
  renderSuggestions();
  renderPaymentPanels();
  onMethodChange();

  els.amount.addEventListener('input', onAmountInput);
  els.amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); continueToPay(); } });
  els.toPay.addEventListener('click', continueToPay);
  els.methodInputs.forEach((input) => input.addEventListener('change', onMethodChange));
  els.toConfirm.addEventListener('click', continueToConfirm);
  root.querySelectorAll('[data-poh-back]').forEach((btn) => btn.addEventListener('click', () => goTo(btn.dataset.pohBack)));
  els.backFromConfirm.addEventListener('click', () => {
    if (reconcileMode) { reconcileMode = false; applyAvailability({ initial: true }); }
    else goTo('pay');
  });
  els.reconcile.addEventListener('click', startReconcile);
  els.form.addEventListener('submit', onSubmit);
  Object.values(fields).forEach((input) => input.addEventListener('input', () => setFieldError(input, '')));
  els.restart.addEventListener('click', () => {
    resetFlow();
    root.querySelector('[data-poh-donate-title]')?.focus();
  });

  applyAvailability({ initial: true });
  renderPreviousReference();

  return {
    /** Called with fresh verified data from the progress poll. */
    updateCampaign(next) {
      current = next;
      renderSuggestions();
      if (step === 'amount' && els.amount.value) onAmountInput();
      applyAvailability();
    },
  };
}
