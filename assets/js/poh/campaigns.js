/**
 * Pieces of Hope: campaign listing page (pieces-of-hope.html).
 */
import { POH_CONFIG } from './config.js';
import { ApiError, fixtureMode, isConfigured, listCampaigns } from './api.js';
import {
  createCampaignCard, createMessage, createSkeletonCards, createWakingNotice, h, loadErrorBody, showFixtureBanner, siteUrl,
} from './components.js';
import { fundraisingStatus } from './model.js';
import { initSiteShell } from './site-shell.js';
import { mountStatusLookup } from './status.js';

const ALL = 'all';

const els = {
  state: document.querySelector('[data-poh-state]'),
  filters: document.querySelector('[data-poh-filters]'),
  status: document.querySelector('[data-poh-status]'),
  openWrap: document.querySelector('[data-poh-open-wrap]'),
  open: document.querySelector('[data-poh-open]'),
  fundedWrap: document.querySelector('[data-poh-funded-wrap]'),
  funded: document.querySelector('[data-poh-funded]'),
  more: document.querySelector('[data-poh-more]'),
};

const state = {
  cards: new Map(), // slug → { campaign, el }
  page: 0,
  hasNext: false,
  filter: ALL,
  loading: false,
};

function donateLink() {
  return h('a', { class: 'poh-btn poh-btn--outline', href: siteUrl('donate.html') }, 'Make a general donation');
}

function showState(node) {
  els.state.replaceChildren(...(node ? [node] : []));
}

function renderFilters() {
  const categories = new Map();
  for (const { campaign } of state.cards.values()) {
    if (campaign.category) categories.set(campaign.category.key, campaign.category.label);
  }
  if (categories.size < 2) {
    els.filters.hidden = true;
    return;
  }
  const options = [[ALL, 'All causes'], ...[...categories.entries()].sort((a, b) => a[1].localeCompare(b[1]))];
  if (!categories.has(state.filter)) state.filter = ALL;
  els.filters.replaceChildren(...options.map(([key, label]) => h('button', {
    type: 'button',
    class: 'poh-chip',
    'aria-pressed': String(key === state.filter),
    onclick: () => {
      state.filter = key;
      renderFilters();
      applyFilter();
    },
  }, label)));
  els.filters.hidden = false;
}

function applyFilter() {
  let openCount = 0;
  let fundedCount = 0;
  for (const { campaign, el } of state.cards.values()) {
    const visible = state.filter === ALL || campaign.category?.key === state.filter;
    el.hidden = !visible;
    if (!visible) continue;
    if (fundraisingStatus(campaign) === 'funded') fundedCount += 1;
    else openCount += 1;
  }
  els.openWrap.hidden = openCount === 0;
  els.fundedWrap.hidden = fundedCount === 0;
  const total = openCount + fundedCount;
  els.status.textContent = `Showing ${total} campaign${total === 1 ? '' : 's'}.`;
  if (total === 0 && state.cards.size > 0) {
    showState(createMessage({ title: 'No campaigns in this cause right now.', body: 'Try another cause, or view all campaigns.' }));
  } else if (state.cards.size > 0) {
    showState(null);
  }
}

function addCampaigns(items) {
  // Open campaigns first (closed ones at the end), funded ones in their own section.
  const rank = { open: 0, closed: 1, funded: 2 };
  const sorted = [...items].sort((a, b) => rank[fundraisingStatus(a)] - rank[fundraisingStatus(b)]);
  for (const campaign of sorted) {
    if (state.cards.has(campaign.slug)) continue;
    const card = createCampaignCard(campaign, { headingLevel: 3 });
    state.cards.set(campaign.slug, { campaign, el: card.el });
    (fundraisingStatus(campaign) === 'funded' ? els.funded : els.open).append(card.el);
  }
}

function renderMoreButton(errorText = '') {
  if (!state.hasNext) {
    els.more.hidden = true;
    return;
  }
  const button = h('button', { type: 'button', class: 'poh-btn poh-btn--outline', onclick: () => loadPage(state.page + 1) }, 'Show more campaigns');
  els.more.replaceChildren(...[button, errorText ? h('p', { class: 'poh-inline-error', role: 'alert' }, errorText) : null].filter(Boolean));
  els.more.hidden = false;
}

async function loadPage(page) {
  if (state.loading) return;
  state.loading = true;
  const firstPage = page === 1;
  // "Waking up our server…" if the first load is slow (Render cold start).
  const waking = createWakingNotice({ inline: !firstPage });
  if (firstPage) {
    // aria-busy stays on the skeleton grid only, so the notice is still announced.
    showState(h('div', {}, waking.el, h('div', { class: 'poh-grid', 'aria-busy': 'true' }, createSkeletonCards(3))));
    els.status.textContent = 'Loading campaigns…';
  } else {
    els.more.querySelector('button')?.setAttribute('disabled', '');
    els.more.append(waking.el);
  }

  try {
    const result = await listCampaigns({ page, limit: POH_CONFIG.listingPageSize, onSlow: () => waking.show() });
    state.page = page;
    state.hasNext = result.hasNext;
    addCampaigns(result.items);
    els.state.removeAttribute('aria-busy');

    if (state.cards.size === 0) {
      showState(createMessage({
        title: 'There are no open campaigns right now.',
        body: 'New pictures appear here as soon as they are published. You can still support our everyday work.',
        actions: [donateLink()],
      }));
      els.status.textContent = 'No campaigns are published right now.';
    } else {
      renderFilters();
      applyFilter();
    }
    renderMoreButton();
  } catch (error) {
    els.state.removeAttribute('aria-busy');
    if (!firstPage) {
      renderMoreButton(error instanceof ApiError ? error.message : 'Could not load more campaigns.');
    } else if (error instanceof ApiError && error.kind === 'config') {
      showState(createMessage({
        title: 'Pieces of Hope is coming soon.',
        body: 'We are preparing our first campaigns. In the meantime, you can support our everyday work.',
        actions: [donateLink()],
      }));
      els.status.textContent = 'Campaigns are not available yet.';
    } else {
      showState(createMessage({
        tone: 'error',
        title: 'We couldn’t load the campaigns right now.',
        body: loadErrorBody(error),
        actions: [h('button', { type: 'button', class: 'poh-btn poh-btn--primary', onclick: () => loadPage(1) }, 'Try again'), donateLink()],
      }));
      els.status.textContent = 'Campaigns could not be loaded.';
    }
  } finally {
    state.loading = false;
  }
}

initSiteShell();
showFixtureBanner(fixtureMode());
loadPage(1);
// "Already sent a payment?": check a submission by its POH- reference (also ?ref=POH-XXXXXXXX).
if (isConfigured()) mountStatusLookup(document.querySelector('.poh-listing > .container'));
