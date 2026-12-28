/**
 * Pieces of Hope: turns API payloads into the shapes the UI uses.
 *
 * Follows the implemented CRM public API (CRM repo: backend/src/pieces-of-hope/
 * public-campaign.ts and public.service.ts). It never trusts a type, and drops
 * records that lack the essentials instead of rendering half a campaign.
 */
import { toSafeInt } from './format.js';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isValidSlug(value) {
  return typeof value === 'string' && SLUG_RE.test(value);
}

function text(value, max = 5000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function upper(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/**
 * Only https URLs may be put into src/href attributes. http is accepted only for a
 * local dev host, and only while the site itself runs locally, so on the live site
 * a misconfigured http://localhost media URL falls back to the brand-coloured tiles.
 */
export function safeUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), document.baseURI);
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname) && LOCAL_HOSTS.has(new URL(document.baseURI).hostname)) return url.href;
  } catch { /* invalid URL */ }
  return null;
}

/* ---------- Category (CRM enum) ---------- */

export const CATEGORY_LABELS = Object.freeze({
  EDUCATION: 'Education',
  HEALTHCARE: 'Healthcare',
  FOOD: 'Food support',
  SHELTER: 'Shelter',
  DISASTER_RELIEF: 'Disaster relief',
  LIVELIHOOD: 'Livelihood',
  WATER_SANITATION: 'Water & sanitation',
  OTHER: 'Other causes',
});

/** EDUCATION → { key: 'education', label: 'Education' }. Unknown values get a readable label. */
export function category(raw) {
  const code = upper(raw).replace(/[^A-Z0-9_]/g, '').slice(0, 40);
  if (!code) return null;
  const label = CATEGORY_LABELS[code]
    || code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
  return { key: code.toLowerCase(), label };
}

/* ---------- Progress ---------- */

const REVEAL_STYLES = new Set(['PUZZLE_PIECES', 'REVEAL_MASK', 'GRAYSCALE_TO_COLOR']);

function percentValue(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Progress fields; shared by the list, detail and /progress payloads.
 * The piece figures sit in `artwork` on list/detail and at the top level on /progress;
 * both end up at the top level here (null when the campaign has no artwork).
 */
export function normalizeProgress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const target = toSafeInt(raw.targetAmountPaise);
  const collected = toSafeInt(raw.collectedAmountPaise);
  if (target === null || collected === null || target < 0 || collected < 0) return null;
  let remaining = toSafeInt(raw.remainingAmountPaise);
  if (remaining === null || remaining < 0) remaining = Math.max(0, target - collected);
  let percent = percentValue(raw.progressPercent);
  if (percent === null) percent = target > 0 ? Math.floor((collected / target) * 10000) / 100 : 0;
  let visual = percentValue(raw.visualPercent);
  if (visual === null) visual = Math.min(100, percent);

  const art = raw.artwork && typeof raw.artwork === 'object' ? raw.artwork : raw;
  const pieceCount = toSafeInt(art.pieceCount);
  const revealed = toSafeInt(art.revealedPieces);
  const piecesValid = pieceCount !== null && pieceCount > 0 && revealed !== null && revealed >= 0 && revealed <= pieceCount;

  return {
    targetAmountPaise: target,
    collectedAmountPaise: collected,
    remainingAmountPaise: remaining,
    progressPercent: percent,
    visualPercent: Math.min(100, visual),
    pieceCount: piecesValid ? pieceCount : null,
    revealedPieces: piecesValid ? revealed : null,
    fundraisingState: upper(raw.fundraisingState),
    acceptingDonations: raw.acceptingDonations === true,
    asOf: text(raw.asOf, 40) || null,
  };
}

/* ---------- Campaign ---------- */

export function normalizeCampaign(raw) {
  if (!raw || typeof raw !== 'object' || !isValidSlug(raw.slug)) return null;
  const title = text(raw.title, 160);
  const progress = normalizeProgress(raw);
  if (!title || !progress) return null;

  const art = raw.artwork && typeof raw.artwork === 'object' ? raw.artwork : null;
  const width = toSafeInt(art?.width);
  const height = toSafeInt(art?.height);
  const style = upper(art?.style);
  const coverUrl = safeUrl(raw.coverUrl);

  return {
    slug: raw.slug,
    title,
    summary: text(raw.summary, 600),
    category: category(raw.category),
    coverUrl,
    artwork: {
      // No artwork: the mosaic uses the cover photo if there is one, else brand-coloured tiles.
      url: safeUrl(art?.url) || coverUrl,
      hasArtwork: Boolean(art && safeUrl(art.url)),
      alt: text(art?.alt, 300),
      width: width && width > 0 ? width : null,
      height: height && height > 0 ? height : null,
      style: REVEAL_STYLES.has(style) ? style : 'PUZZLE_PIECES',
    },
    currency: text(raw.currency, 8).toUpperCase() || 'INR',
    deliveryState: upper(raw.deliveryState),
    isFeatured: raw.isFeatured === true,
    // Detail-only fields (absent on list items).
    story: text(raw.story, 20000),
    minDonationPaise: toSafeInt(raw.minDonationPaise),
    maxDonationPaise: toSafeInt(raw.maxDonationPaise),
    fundedAt: text(raw.fundedAt, 40) || null,
    endDate: text(raw.endDate, 40) || null,
    ...progress,
  };
}

/** One item of GET /campaigns/:slug/updates: { title, description, media: [{url, alt, width, height}], publishedAt } */
export function normalizeUpdate(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const title = text(raw.title, 200);
  const description = text(raw.description, 10000);
  if (!title && !description) return null;
  const mediaList = Array.isArray(raw.media) ? raw.media : [];
  const media = mediaList
    .map((m) => {
      const width = toSafeInt(m?.width);
      const height = toSafeInt(m?.height);
      return {
        url: safeUrl(m?.url),
        alt: text(m?.alt, 300),
        width: width && width > 0 ? width : null,
        height: height && height > 0 ? height : null,
      };
    })
    .filter((m) => m.url)
    .slice(0, 6);
  return {
    id: String(index),
    title,
    description,
    media,
    publishedAt: text(raw.publishedAt, 40) || null,
  };
}

/** { page, limit, total, totalPages } → { page, hasNext, total, totalPages } */
export function normalizePagination(raw, fallbackPage, itemCount, limit) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const page = toSafeInt(p.page) ?? fallbackPage;
  const total = toSafeInt(p.total);
  const totalPages = toSafeInt(p.totalPages);
  let hasNext;
  if (totalPages !== null) hasNext = page < totalPages;
  else if (total !== null) hasNext = page * (toSafeInt(p.limit) ?? limit) < total;
  else hasNext = itemCount >= limit && itemCount > 0;
  // With zero campaigns the CRM still reports totalPages: 1, so only trust totals when items exist.
  if (total === 0) hasNext = false;
  return { page, hasNext, total, totalPages };
}

/* ---------- Donation request status ---------- */

const REQUEST_STATUSES = new Set(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED']);

/** GET /donation-requests/:reference → { reference, status, campaignSlug, submittedAt } */
export function normalizeRequestStatus(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = upper(raw.status);
  const reference = text(raw.reference, 40);
  if (!reference || !REQUEST_STATUSES.has(status)) return null;
  return {
    reference,
    status,
    campaignSlug: isValidSlug(raw.campaignSlug) ? raw.campaignSlug : null,
    submittedAt: text(raw.submittedAt, 40) || null,
  };
}

/* ---------- Display states ---------- */

/** 'open' | 'funded' | 'closed': the backend's fundraisingState first, then its flags. */
export function fundraisingStatus(c) {
  if (c.fundraisingState === 'FUNDED') return 'funded';
  if (c.fundraisingState === 'CLOSED') return 'closed';
  if (c.targetAmountPaise > 0 && c.collectedAmountPaise >= c.targetAmountPaise) return 'funded';
  return c.acceptingDonations ? 'open' : 'closed';
}

/** Work is called delivered or underway only when the CRM explicitly says so (PublicDeliveryState). */
export function deliveryStatus(c) {
  if (c.deliveryState === 'DELIVERED') return 'delivered';
  if (c.deliveryState === 'IN_PROGRESS') return 'underway';
  return 'not-started';
}

/** Verified progress for bars and labels: the backend's visualPercent (0–100). */
export function revealPercent(c) {
  if (c.fundraisingState === 'FUNDED') return 100;
  return Math.max(0, Math.min(100, Number.isFinite(c.visualPercent) ? c.visualPercent : c.progressPercent));
}

/**
 * What the mosaic should show: the backend's own piece figures when it sends them
 * (revealedPieces = floor(share × pieceCount); every piece only once funded),
 * otherwise the verified percentage.
 */
export function revealSpec(c) {
  return {
    percent: revealPercent(c),
    pieceCount: c.pieceCount ?? null,
    revealedPieces: c.revealedPieces ?? null,
    style: c.artwork?.style || 'PUZZLE_PIECES',
  };
}
