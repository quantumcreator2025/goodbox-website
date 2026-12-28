/**
 * Pieces of Hope: campaign detail page (pieces-of-hope/campaign.html?c=<slug>).
 */
import { POH_CONFIG } from './config.js';
import {
  ApiError, fixtureMode, getCampaign, getCampaignProgress, listCampaignUpdates, listCampaigns,
} from './api.js';
import {
  artworkLabel, campaignUrl, createCampaignCard, createCopyButton, createMessage, createProgress,
  h, loadErrorBody, optimizedImageUrl, showFixtureBanner, siteUrl, statusInfo, WAKING_MESSAGE,
} from './components.js';
import { formatAsOf, formatDate } from './format.js';
import { deliveryStatus, fundraisingStatus, isValidSlug, revealSpec } from './model.js';
import { createMosaicReveal } from './reveal.js';
import { initDonation } from './donation.js';
import { initSiteShell } from './site-shell.js';

const $ = (selector) => document.querySelector(selector);

const els = {
  pageState: $('[data-poh-page-state]'),
  detail: $('[data-poh-detail]'),
  more: $('[data-poh-detail-more]'),
  meta: $('[data-poh-meta]'),
  title: $('[data-poh-title]'),
  summary: $('[data-poh-summary]'),
  art: $('[data-poh-art]'),
  progress: $('[data-poh-progress]'),
  asOf: $('[data-poh-asof]'),
  donate: $('[data-poh-donate]'),
  storyWrap: $('[data-poh-story-wrap]'),
  story: $('[data-poh-story]'),
  journey: $('[data-poh-journey]'),
  journeyNote: $('[data-poh-journey-note]'),
  updatesWrap: $('[data-poh-updates-wrap]'),
  updates: $('[data-poh-updates]'),
  share: $('[data-poh-share]'),
  othersWrap: $('[data-poh-others-wrap]'),
  others: $('[data-poh-others]'),
};

/* ---------- Slug ---------- */

function readSlug() {
  const fromQuery = new URLSearchParams(window.location.search).get('c');
  if (fromQuery) return fromQuery.trim();
  // Supports an optional clean URL rewrite: /pieces-of-hope/<slug>
  const match = /\/pieces-of-hope\/([^/?#]+)\/?$/.exec(window.location.pathname);
  return match && !match[1].endsWith('.html') ? decodeURIComponent(match[1]) : '';
}

/* ---------- Page states ---------- */

function showPageState(node) {
  els.pageState.replaceChildren(...(node ? [node] : []));
  els.pageState.hidden = !node;
}

function listingLink(label = 'See all campaigns') {
  return h('a', { class: 'poh-btn poh-btn--outline', href: siteUrl('pieces-of-hope.html') }, label);
}

function showLoadError(error, retry) {
  if (error instanceof ApiError && error.kind === 'config') {
    showPageState(createMessage({
      title: 'Pieces of Hope is coming soon.',
      body: 'We are preparing our first campaigns. In the meantime, you can support our everyday work.',
      actions: [h('a', { class: 'poh-btn poh-btn--primary', href: siteUrl('donate.html') }, 'Donate')],
    }));
  } else if (error instanceof ApiError && error.status === 404) {
    showPageState(createMessage({
      title: 'We couldn’t find this campaign.',
      body: 'It may have been completed, renamed, or not published yet.',
      actions: [listingLink()],
    }));
  } else {
    showPageState(createMessage({
      tone: 'error',
      title: 'We couldn’t load this campaign right now.',
      body: loadErrorBody(error),
      actions: [h('button', { type: 'button', class: 'poh-btn poh-btn--primary', onclick: retry }, 'Try again'), listingLink()],
    }));
  }
  document.title = 'Pieces of Hope | The Good Box Project';
}

/* ---------- Rendering ---------- */

function renderHeader(c) {
  const status = statusInfo(c);
  els.meta.replaceChildren(...[
    c.category ? h('span', { class: 'poh-card__category' }, c.category.label) : null,
    status.key !== 'open' ? h('span', { class: `poh-status poh-status--${status.key}` }, status.label) : null,
  ].filter(Boolean));
  els.meta.hidden = !els.meta.childNodes.length;
  els.title.textContent = c.title;
  els.summary.textContent = c.summary;
  els.summary.hidden = !c.summary;
  document.title = `${c.title} | Pieces of Hope | The Good Box Project`;
  if (c.summary) document.querySelector('meta[name="description"]')?.setAttribute('content', c.summary.slice(0, 160));
}

function renderAsOf(asOf, stale = false) {
  const when = formatAsOf(asOf);
  els.asOf.classList.toggle('is-stale', stale);
  if (stale) {
    els.asOf.textContent = when
      ? `Live figures are temporarily unavailable. Showing verified figures as of ${when}.`
      : 'Live figures are temporarily unavailable.';
  } else {
    els.asOf.textContent = when ? `Verified total as of ${when}.` : '';
  }
}

/** Plain text from the CRM → paragraphs (blank lines); single line breaks are kept by CSS (pre-line). */
function paragraphs(textValue) {
  return textValue.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => h('p', {}, p));
}

function renderStory(c) {
  if (!c.story) { els.storyWrap.hidden = true; return; }
  els.story.replaceChildren(...paragraphs(c.story));
  els.storyWrap.hidden = false;
}

function renderJourney(c) {
  const fundraising = fundraisingStatus(c);
  const delivery = deliveryStatus(c);
  const funded = fundraising === 'funded';
  const steps = [
    { label: 'Raising funds', done: funded, current: !funded },
    { label: 'Fully funded', done: funded, current: false, note: funded && c.fundedAt ? formatDate(c.fundedAt) : '' },
    { label: 'Work underway', done: delivery === 'delivered', current: delivery === 'underway' },
    { label: 'Impact delivered', done: delivery === 'delivered', current: false },
  ];
  els.journey.replaceChildren(...steps.map((s) => h('li', {
    class: `poh-journey__step${s.done ? ' is-done' : ''}${s.current ? ' is-current' : ''}`,
    'aria-current': s.current ? 'step' : null,
  }, h('span', { class: 'poh-journey__dot', 'aria-hidden': 'true' }), h('span', { class: 'poh-journey__label' }, s.label),
  s.note ? h('span', { class: 'poh-journey__note' }, s.note) : null,
  h('span', { class: 'poh-visually-hidden' }, s.done ? ' (completed)' : s.current ? ' (current stage)' : ' (not yet)'))));

  els.journeyNote.textContent = delivery === 'delivered'
    ? 'This work has been completed. See the updates below for what your contributions made possible.'
    : funded
      ? 'Fundraising is complete. Our team shares updates here as the work happens; it is marked delivered only once it is done.'
      : 'When this picture is complete, our team begins the work and shares progress here.';
}

async function renderUpdates(slug) {
  try {
    const updates = await listCampaignUpdates(slug);
    if (!updates.length) {
      els.updates.replaceChildren(h('li', { class: 'poh-updates__empty' }, 'No updates yet. We’ll share progress here as the work happens.'));
    } else {
      els.updates.replaceChildren(...updates.map((u) => h('li', { class: 'poh-update' },
        u.publishedAt ? h('time', { class: 'poh-update__date', datetime: u.publishedAt }, formatDate(u.publishedAt)) : null,
        u.title ? h('h3', { class: 'poh-update__title' }, u.title) : null,
        u.description ? h('div', { class: 'poh-prose' }, paragraphs(u.description)) : null,
        u.media.length ? h('div', { class: 'poh-update__media' }, u.media.map((m) => h('img', {
          src: optimizedImageUrl(m.url, 900), alt: m.alt, width: m.width, height: m.height, loading: 'lazy', decoding: 'async',
        }))) : null)));
    }
  } catch {
    els.updates.replaceChildren(h('li', { class: 'poh-updates__empty' }, 'Updates couldn’t be loaded right now. Please check back later.'));
  }
  els.updatesWrap.hidden = false;
}

function renderShare(c) {
  const url = campaignUrl(c.slug);
  const text = `Help complete “${c.title}” with The Good Box Project.`;
  const enc = encodeURIComponent;
  const external = (label, href) => h('a', { class: 'poh-share__link', href, target: '_blank', rel: 'noopener noreferrer' }, label);
  els.share.replaceChildren(...[
    typeof navigator.share === 'function'
      ? h('button', {
        type: 'button',
        class: 'poh-share__link',
        onclick: () => navigator.share({ title: c.title, text, url }).catch(() => {}),
      }, 'Share…')
      : null,
    external('WhatsApp', `https://wa.me/?text=${enc(`${text} ${url}`)}`),
    external('Facebook', `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`),
    external('X', `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(url)}`),
    external('LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`),
    h('a', { class: 'poh-share__link', href: `mailto:?subject=${enc(c.title)}&body=${enc(`${text}\n\n${url}`)}` }, 'Email'),
    createCopyButton(url, 'Copy link'),
  ].filter(Boolean));
}

async function renderOthers(slug) {
  try {
    const { items } = await listCampaigns({ limit: 6 });
    const others = items.filter((c) => c.slug !== slug && fundraisingStatus(c) === 'open').slice(0, 3);
    if (!others.length) return;
    els.others.replaceChildren(...others.map((c) => createCampaignCard(c, { headingLevel: 3 }).el));
    els.othersWrap.hidden = false;
  } catch {
    /* optional section; stays hidden */
  }
}

/* ---------- Progress polling ---------- */

function startPolling(slug, apply) {
  const interval = Math.max(15000, POH_CONFIG.progressPollMs);
  let timer = null;
  let lastFetch = Date.now();
  let inFlight = false;

  async function tick() {
    if (inFlight || document.visibilityState !== 'visible') return;
    inFlight = true;
    lastFetch = Date.now();
    try {
      apply(await getCampaignProgress(slug), null);
    } catch (error) {
      apply(null, error);
    } finally {
      inFlight = false;
      schedule(interval);
    }
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') timer = setTimeout(tick, delay);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      clearTimeout(timer);
      return;
    }
    const elapsed = Date.now() - lastFetch;
    schedule(elapsed >= interval ? 0 : interval - elapsed);
  });
  schedule(interval);
}

/* ---------- Boot ---------- */

async function load() {
  const slug = readSlug();
  if (!isValidSlug(slug)) {
    showLoadError(new ApiError('Not found', { status: 404, kind: 'data' }), load);
    return;
  }

  // The page-state container is a polite live region: if loading is slow (the server
  // waking up after a Render cold start), the added line is announced.
  showPageState(createMessage({ title: 'Loading campaign…' }));

  let campaign;
  try {
    campaign = await getCampaign(slug, {
      onSlow: () => showPageState(createMessage({ title: 'Loading campaign…', body: WAKING_MESSAGE })),
    });
  } catch (error) {
    showLoadError(error, load);
    return;
  }
  showPageState(null);

  renderHeader(campaign);

  const mosaic = createMosaicReveal(els.art, {
    imageUrl: optimizedImageUrl(campaign.artwork.url, 1600),
    seed: campaign.slug,
    width: campaign.artwork.width,
    height: campaign.artwork.height,
    ...revealSpec(campaign),
    label: artworkLabel(campaign),
    fit: 'meet',
  });
  const progress = createProgress(campaign, { size: 'lg' });
  els.progress.replaceChildren(progress.el);
  renderAsOf(campaign.asOf);

  const donation = initDonation(els.donate, { campaign, mosaic });

  renderStory(campaign);
  renderJourney(campaign);
  renderShare(campaign);
  els.detail.hidden = false;
  els.more.hidden = false;

  renderUpdates(slug);
  renderOthers(slug);

  // Only verified figures from the backend move the picture or the totals.
  startPolling(slug, (fresh, error) => {
    if (error || !fresh) {
      renderAsOf(campaign.asOf, true);
      return;
    }
    const changed = fresh.collectedAmountPaise !== campaign.collectedAmountPaise
      || fresh.targetAmountPaise !== campaign.targetAmountPaise
      || fresh.revealedPieces !== campaign.revealedPieces
      || fresh.fundraisingState !== campaign.fundraisingState
      || fresh.acceptingDonations !== campaign.acceptingDonations;
    campaign = { ...campaign, ...fresh };
    renderAsOf(campaign.asOf);
    if (!changed) return;
    progress.update(campaign);
    mosaic.setLabel(artworkLabel(campaign));
    mosaic.setProgress(revealSpec(campaign), { animate: true, highlight: true });
    renderHeader(campaign);
    renderJourney(campaign);
    donation.updateCampaign(campaign);
  });

  // Arriving via "Add your piece" (#contribute): bring the form into view once rendered.
  if (window.location.hash === '#contribute') {
    requestAnimationFrame(() => document.getElementById('contribute')?.scrollIntoView({ block: 'start' }));
  }
}

initSiteShell();
showFixtureBanner(fixtureMode());
// Never leave a blank page: an unexpected error while rendering shows the same "try again" state.
load().catch((error) => {
  console.error(error);
  els.detail.hidden = true;
  els.more.hidden = true;
  showLoadError(error instanceof ApiError ? error : new ApiError('Unexpected error', { kind: 'data' }), () => window.location.reload());
});
