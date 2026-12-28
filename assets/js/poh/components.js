/**
 * Pieces of Hope: shared UI building blocks (cards, progress, messages).
 * Everything is built with DOM APIs and textContent, never innerHTML,
 * because campaign text comes from the CRM.
 */
import { createMosaicReveal } from './reveal.js';
import { formatPaise, formatPercent } from './format.js';
import { deliveryStatus, fundraisingStatus, revealPercent, revealSpec } from './model.js';
import { apiOverride } from './api.js';

/** Site root, worked out from this file's location (assets/js/poh/). */
export const SITE_ROOT = new URL('../../../', import.meta.url);

export function siteUrl(path) {
  return new URL(path, SITE_ROOT).href;
}

export function campaignUrl(slug, hash = '') {
  return siteUrl(`pieces-of-hope/campaign.html?c=${encodeURIComponent(slug)}${hash}`);
}

/** Small element helper: h('p', { class: 'x' }, 'text', childNode) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Requests a resized, auto-format image when the URL is a plain Cloudinary delivery URL. */
export function optimizedImageUrl(url, width) {
  if (!url) return url;
  const match = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?![^/]*[a-z]_[^/]*\/)(.*)$/.exec(url);
  return match ? `${match[1]}f_auto,q_auto,c_limit,w_${Math.round(width)}/${match[2]}` : url;
}

/* ---------- Status ---------- */

export function statusInfo(c) {
  const fundraising = fundraisingStatus(c);
  const delivery = deliveryStatus(c);
  if (fundraising === 'funded') {
    if (delivery === 'delivered') return { key: 'delivered', label: 'Impact delivered' };
    if (delivery === 'underway') return { key: 'funded', label: 'Fully funded · work underway' };
    return { key: 'funded', label: 'Fully funded' };
  }
  if (fundraising === 'closed') return { key: 'closed', label: 'Not accepting contributions' };
  return { key: 'open', label: 'Raising funds' };
}

export function progressSentence(c) {
  const raised = formatPaise(c.collectedAmountPaise);
  const target = formatPaise(c.targetAmountPaise);
  const pct = formatPercent(revealPercent(c));
  return `${raised} raised of a ${target} goal. ${pct} of the picture is complete.`;
}

export function artworkLabel(c) {
  const subject = c.artwork.alt || `Illustration for ${c.title}`;
  return `${subject}. ${progressSentence(c)}`;
}

/* ---------- Progress block ---------- */

/**
 * Raised / goal / remaining figures with an accessible bar.
 * Returns { el, update(campaignOrProgress) }.
 */
export function createProgress(c, { size = 'md' } = {}) {
  const raisedValue = h('strong', { class: 'poh-progress__raised' });
  const goalText = h('span', { class: 'poh-progress__goal' });
  const percentText = h('span', { class: 'poh-progress__pct' });
  const fill = h('span', { class: 'poh-progress__fill' });
  const bar = h('div', {
    class: 'poh-progress__bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100',
  }, fill);
  const remainingText = h('p', { class: 'poh-progress__remaining' });

  const el = h('div', { class: `poh-progress poh-progress--${size}` },
    h('div', { class: 'poh-progress__figures' },
      h('p', { class: 'poh-progress__amounts' }, raisedValue, ' ', goalText),
      percentText),
    bar,
    remainingText);

  let first = true;
  function update(next) {
    const funded = fundraisingStatus(next) === 'funded';
    const pct = revealPercent(next);
    raisedValue.textContent = formatPaise(next.collectedAmountPaise);
    goalText.textContent = `raised of ${formatPaise(next.targetAmountPaise)}`;
    percentText.textContent = funded ? 'Funded' : formatPercent(pct);

    const over = next.collectedAmountPaise - next.targetAmountPaise;
    if (funded) {
      remainingText.textContent = over > 0 ? `Goal reached, with ${formatPaise(over)} beyond it` : 'Goal reached';
    } else {
      remainingText.replaceChildren(h('strong', {}, formatPaise(next.remainingAmountPaise)), ' still needed');
    }

    bar.setAttribute('aria-valuenow', String(Math.min(100, Math.floor(pct))));
    bar.setAttribute('aria-valuetext', progressSentence(next));
    el.classList.toggle('is-funded', funded);

    const scale = Math.min(1, Math.max(0, pct / 100));
    if (first) {
      first = false;
      fill.style.transform = 'scaleX(0)';
      requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.transform = `scaleX(${scale})`; }));
    } else {
      fill.style.transform = `scaleX(${scale})`;
    }
  }
  update(c);
  return { el, update };
}

/* ---------- Campaign card ---------- */

/**
 * @param {object} c                  normalised campaign
 * @param {object} [opts]
 * @param {'card'|'feature'} [opts.variant]
 * @param {number} [opts.headingLevel]
 */
export function createCampaignCard(c, { variant = 'card', headingLevel = 3 } = {}) {
  const status = statusInfo(c);
  const href = campaignUrl(c.slug);
  const artHost = h('div', { class: 'poh-card__art-inner' });
  const art = h('a', { class: 'poh-card__art', href, tabindex: '-1', 'aria-hidden': 'true' }, artHost);

  const mosaic = createMosaicReveal(artHost, {
    imageUrl: optimizedImageUrl(c.artwork.url, variant === 'feature' ? 1400 : 800),
    seed: c.slug,
    width: c.artwork.width,
    height: c.artwork.height,
    ...revealSpec(c),
    label: artworkLabel(c),
  });

  const progress = createProgress(c, { size: variant === 'feature' ? 'lg' : 'md' });
  const fundraising = fundraisingStatus(c);
  const cta = fundraising === 'open'
    ? h('a', { class: 'poh-btn poh-btn--accent', href: campaignUrl(c.slug, '#contribute') }, 'Add your piece')
    : h('a', { class: 'poh-btn poh-btn--outline', href }, fundraising === 'funded' ? 'See the story' : 'View campaign');

  const meta = h('div', { class: 'poh-card__meta' },
    c.category ? h('span', { class: 'poh-card__category' }, c.category.label) : null,
    status.key !== 'open' ? h('span', { class: `poh-status poh-status--${status.key}` }, status.label) : null);

  const heading = h(`h${headingLevel}`, { class: 'poh-card__title' }, h('a', { href }, c.title));

  const el = h('article', { class: `poh-card poh-card--${variant} is-${status.key}`, dataset: { slug: c.slug } },
    art,
    h('div', { class: 'poh-card__body' },
      meta,
      heading,
      c.summary ? h('p', { class: 'poh-card__summary' }, c.summary) : null,
      progress.el,
      h('div', { class: 'poh-card__actions' }, cta)));

  return {
    el,
    mosaic,
    update(next) {
      progress.update(next);
      mosaic.setLabel(artworkLabel(next));
      mosaic.setProgress(revealSpec(next));
    },
  };
}

/* ---------- Messages, skeletons, utilities ---------- */

export function createMessage({ title, body, actions = [], tone = 'neutral' }) {
  return h('div', { class: `poh-message poh-message--${tone}` },
    title ? h('p', { class: 'poh-message__title' }, title) : null,
    body ? h('p', { class: 'poh-message__body' }, body) : null,
    actions.length ? h('div', { class: 'poh-message__actions' }, actions) : null);
}

/** Shown when a visible request is slow: the CRM server is most likely waking up (Render cold start). */
export const WAKING_MESSAGE = 'Waking up our server, this can take up to a minute…';

/**
 * A polite live region that starts empty (so screen readers already know it)
 * and is filled only if loading turns out to be slow. Hidden by CSS while empty.
 * @returns {{ el: HTMLElement, show: (text?: string) => void }}
 */
export function createWakingNotice({ inline = false } = {}) {
  const el = h('p', { class: `poh-waking${inline ? ' poh-waking--inline' : ''}`, role: 'status', 'aria-live': 'polite' });
  return {
    el,
    show(text = WAKING_MESSAGE) { el.textContent = text; },
  };
}

/** Plain words for a failed page load: a timeout after a long wait reads differently. */
export function loadErrorBody(error) {
  return error?.kind === 'timeout'
    ? 'Our server is taking longer than usual to start. Please try again in a minute.'
    : 'This is usually temporary. Please try again in a moment.';
}

export function createSkeletonCards(count, variant = 'card') {
  return Array.from({ length: count }, () => h('div', { class: `poh-card poh-card--${variant} poh-skeleton`, 'aria-hidden': 'true' },
    h('div', { class: 'poh-card__art' }, h('div', { class: 'poh-skeleton__block' })),
    h('div', { class: 'poh-card__body' },
      h('span', { class: 'poh-skeleton__line poh-skeleton__line--short' }),
      h('span', { class: 'poh-skeleton__line poh-skeleton__line--title' }),
      h('span', { class: 'poh-skeleton__line' }),
      h('span', { class: 'poh-skeleton__line' }),
      h('span', { class: 'poh-skeleton__bar' }))));
}

/** Copies text; falls back to a hidden textarea where the Clipboard API is unavailable. */
export async function copyText(value) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall through */ }
  const area = h('textarea', { readonly: true, class: 'poh-visually-hidden', 'aria-hidden': 'true' });
  area.value = value;
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

/** A button that copies `value` and briefly confirms it (announced via its own live region). */
export function createCopyButton(value, label = 'Copy') {
  const status = h('span', { class: 'poh-visually-hidden', role: 'status' });
  const button = h('button', { type: 'button', class: 'poh-copy' }, label);
  let timer;
  button.addEventListener('click', async () => {
    const ok = await copyText(typeof value === 'function' ? value() : value);
    button.textContent = ok ? 'Copied' : 'Copy failed';
    status.textContent = ok ? 'Copied to clipboard' : 'Could not copy. Please select and copy manually.';
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = label; status.textContent = ''; }, 2200);
  });
  return h('span', { class: 'poh-copy-wrap' }, button, status);
}

/**
 * Shows a localhost-only banner while development fixtures or a local API override
 * are active, so sample or local data can never be mistaken for production.
 */
export function showFixtureBanner(mode) {
  if (document.querySelector('.poh-dev-banner')) return;
  const override = mode ? null : apiOverride();
  if (!mode && !override) return;
  document.body.append(h('div', { class: 'poh-dev-banner', role: 'note' }, mode
    ? `Development fixtures (${mode}): sample data, not real campaigns. Visible on localhost only.`
    : `Local API: ${override} (localhost only; add ?poh-api=off to use the configured API).`));
}
