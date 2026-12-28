/**
 * Pieces of Hope: homepage section.
 * The section ships hidden. It is shown only if the CRM returns at least one
 * featured campaign. On any error it stays hidden, so the rest of the homepage
 * is never affected.
 */
import { fixtureMode, isConfigured, listCampaigns } from './api.js';
import { createCampaignCard, showFixtureBanner } from './components.js';
import { fundraisingStatus } from './model.js';

async function init() {
  const section = document.querySelector('[data-poh-home]');
  const list = section?.querySelector('[data-poh-home-list]');
  if (!section || !list || !isConfigured()) return;
  showFixtureBanner(fixtureMode());

  try {
    // Same patience as the listing page (up to a minute, one retry, for a Render cold start),
    // but no "waking up" message here: the section simply appears once campaigns arrive.
    const { items } = await listCampaigns({ featured: true, limit: 3 });
    // Featured campaigns that are still open lead; funded ones follow.
    const rank = { open: 0, funded: 1, closed: 2 };
    const campaigns = items
      .filter((c) => c.isFeatured !== false)
      .sort((a, b) => rank[fundraisingStatus(a)] - rank[fundraisingStatus(b)])
      .slice(0, 3);
    if (!campaigns.length) return;

    const [lead, ...rest] = campaigns;
    const nodes = [createCampaignCard(lead, { variant: 'feature', headingLevel: 3 }).el];
    if (rest.length) {
      nodes.push(Object.assign(document.createElement('div'), { className: 'poh-home__secondary' }));
      rest.forEach((c) => nodes[1].append(createCampaignCard(c, { headingLevel: 3 }).el));
    }
    list.replaceChildren(...nodes);
    section.hidden = false;
  } catch (error) {
    // Deliberately quiet for visitors; the homepage carries on without this section.
    console.info('[Pieces of Hope] Homepage section hidden:', error?.message || error);
  }
}

init();
