/**
 * Pieces of Hope: the only module that talks to the backend.
 *
 * Contract: the CRM public API (CRM repo, docs/pieces-of-hope.md and
 * backend/src/pieces-of-hope/public.controller.ts).
 * - The base URL comes from config.js, so it is never hard-coded anywhere else.
 * - Every response uses the CRM envelope: { success: true, data } or
 *   { success: false, error: { code, message, details? } }. Validation errors
 *   arrive as one message string (NestJS messages joined with ", ").
 * - It never sends cookies or credentials. The public API needs none.
 *
 * Local development (localhost / 127.0.0.1 only):
 *   ?poh-api=http://localhost:4000/api/v1/public   point at a local CRM backend
 *   ?poh-api=off                                   back to config.js
 *   ?poh-fixtures[=mode]                           sample data from assets/poh-dev/fixtures.js
 *   ?poh-fixtures=off                              fixtures off
 * Both are remembered for the tab (sessionStorage) and ignored on every other
 * host. Setting ?poh-api switches fixtures off. .vercelignore keeps the
 * fixtures folder out of deployments.
 */
import { POH_CONFIG } from './config.js';
import {
  isValidSlug, normalizeCampaign, normalizePagination, normalizeProgress, normalizeRequestStatus, normalizeUpdate,
} from './model.js';

export class ApiError extends Error {
  /**
   * @param {string} message  Safe to show to visitors.
   * @param {{kind?: 'config'|'network'|'timeout'|'http'|'data', status?: number, code?: string, details?: unknown, serverMessage?: string}} info
   *   serverMessage: the CRM's own error.message (for mapping validation errors to fields).
   */
  constructor(message, { kind = 'http', status = 0, code = 'ERROR', details, serverMessage = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.details = details;
    this.serverMessage = serverMessage;
  }

  /**
   * Worth retrying straight away with the same request (and the same Idempotency-Key).
   * 429 is deliberately NOT retriable: the visitor has to wait.
   */
  get retriable() {
    return this.kind === 'network' || this.kind === 'timeout' || this.status === 408 || this.status >= 500;
  }

  get rateLimited() {
    return this.status === 429;
  }

  /** The CRM refused this website's origin (PUBLIC_SITE_ORIGINS). */
  get forbiddenOrigin() {
    return this.status === 403 || this.code === 'FORBIDDEN_ORIGIN';
  }
}

/* ---------- Local development switches (localhost only) ---------- */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const FIXTURE_PARAM = 'poh-fixtures';
const FIXTURE_KEY = 'poh-fixtures-mode';
const API_PARAM = 'poh-api';
const API_KEY = 'poh-api-base';

function isLocalHost() {
  try { return LOCAL_HOSTS.has(window.location.hostname); } catch { return false; }
}

/** An http(s) URL without query or hash, trailing slashes removed; null otherwise. */
function cleanBase(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.search || url.hash || url.username || url.password) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The local API override from ?poh-api, or null. Never active outside localhost. */
export function apiOverride() {
  if (!isLocalHost()) return null;
  try {
    const param = new URLSearchParams(window.location.search).get(API_PARAM);
    if (param === 'off') { sessionStorage.removeItem(API_KEY); return null; }
    if (param) {
      const base = cleanBase(param);
      if (!base) { console.warn(`[Pieces of Hope] Ignoring ?${API_PARAM}: not an http(s) URL.`); return null; }
      sessionStorage.setItem(API_KEY, base);
      sessionStorage.removeItem(FIXTURE_KEY); // a real backend was asked for
      return base;
    }
    return cleanBase(sessionStorage.getItem(API_KEY) || '');
  } catch {
    return null;
  }
}

/** The fixture scenario name, or null. Only on localhost and only when explicitly asked for. */
export function fixtureMode() {
  if (!isLocalHost()) return null;
  try {
    const query = new URLSearchParams(window.location.search);
    if (query.get(API_PARAM) && query.get(API_PARAM) !== 'off') return null;
    const param = query.get(FIXTURE_PARAM);
    if (param === 'off') { sessionStorage.removeItem(FIXTURE_KEY); return null; }
    if (param !== null) { sessionStorage.setItem(FIXTURE_KEY, param || 'on'); return param || 'on'; }
    return sessionStorage.getItem(FIXTURE_KEY);
  } catch {
    return null;
  }
}

let fixtureModule = null;
async function fixtureTransport(method, path, init, mode) {
  fixtureModule ??= import(new URL('../../poh-dev/fixtures.js', import.meta.url).href);
  const mod = await fixtureModule;
  return mod.handleRequest(method, path, init, mode);
}

/* ---------- Core request ---------- */

function apiBase() {
  const configured = isLocalHost() && POH_CONFIG.localApiBaseUrl ? POH_CONFIG.localApiBaseUrl : POH_CONFIG.apiBaseUrl;
  return apiOverride() || String(configured || '').trim().replace(/\/+$/, '');
}

export function isConfigured() {
  return Boolean(apiBase()) || Boolean(fixtureMode());
}

const FRIENDLY = {
  generic: 'Something went wrong on our side. Please try again in a moment.',
  rateLimited: 'Too many requests from this connection in a short time. Please wait a few minutes before trying again.',
  forbidden: 'This website is not able to send this request right now. Please contact us instead.',
};

/** One attempt. timeoutMs covers the whole attempt, including reading the body. */
async function request(method, path, {
  body, headers = {}, signal, fresh = false, timeoutMs = POH_CONFIG.timing.pollTimeoutMs,
} = {}) {
  const mode = fixtureMode();
  const base = apiBase();
  if (!mode && !base) {
    throw new ApiError('Pieces of Hope is not connected yet.', { kind: 'config' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), Math.max(1000, timeoutMs));
  const onAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  const init = {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: controller.signal,
    credentials: 'omit',
    cache: fresh || method !== 'GET' ? 'no-store' : 'default',
  };

  let status;
  let payload;
  try {
    if (mode) {
      ({ status, body: payload } = await fixtureTransport(method, path, init, mode));
    } else {
      const response = await fetch(`${base}${path}`, init);
      status = response.status;
      payload = await response.json().catch(() => null);
    }
  } catch (error) {
    if (signal?.aborted) throw error; // the caller cancelled; not a failure to report
    if (controller.signal.aborted) throw new ApiError('The request took too long. Please try again.', { kind: 'timeout' });
    // Includes CORS refusals: a browser on an origin missing from PUBLIC_SITE_ORIGINS sees a network error.
    throw new ApiError('We could not reach the server. Please check your connection and try again.', { kind: 'network' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (status >= 200 && status < 300 && payload && payload.success === true) return payload.data;

  const err = payload && typeof payload === 'object' && payload.error && typeof payload.error === 'object' ? payload.error : null;
  const code = typeof err?.code === 'string' ? err.code.toUpperCase() : 'ERROR';
  const serverMessage = typeof err?.message === 'string' ? err.message.trim().slice(0, 600) : '';
  let message;
  if (status === 429) message = FRIENDLY.rateLimited;
  else if (status === 403 || code === 'FORBIDDEN_ORIGIN') message = FRIENDLY.forbidden;
  else if (status >= 400 && status < 500 && serverMessage) message = serverMessage;
  else message = FRIENDLY.generic;
  throw new ApiError(message, {
    kind: status >= 200 && status < 300 ? 'data' : 'http',
    status,
    code,
    details: err?.details,
    serverMessage,
  });
}

/* ---------- Patience: Render cold starts ---------- */

/**
 * How long to wait, and whether to retry, for each kind of request.
 * - load:       what a visitor is waiting to see. Long budget (the server may be
 *               waking up), automatic retry of GETs on transient failures.
 * - background: progress polling. Short, no retry, never shows a message.
 * - submit:     the donation request POST. Generous, but one attempt only: the
 *               visitor retries by hand, with the same Idempotency-Key.
 */
function patienceProfile(name) {
  const t = POH_CONFIG.timing;
  if (name === 'background') return { budgetMs: t.pollTimeoutMs, retries: 0 };
  if (name === 'submit') return { budgetMs: t.submitTimeoutMs, retries: 0 };
  return { budgetMs: t.loadBudgetMs, retries: Math.max(0, Math.trunc(t.loadRetries) || 0) };
}

const TRANSIENT_STATUSES = new Set([502, 503, 504]);
/** Do not start a retry with less time than this left in the budget. */
const MIN_ATTEMPT_MS = 5000;

/** Worth one more automatic try of an idempotent GET. (Render answers 502/503 while it starts.) */
export function isTransient(error) {
  return error instanceof ApiError
    && (error.kind === 'network' || error.kind === 'timeout' || TRANSIENT_STATUSES.has(error.status));
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

/**
 * request() with a time budget, an optional automatic retry (GET only) and an
 * onSlow callback, called at most once: after timing.wakingNoticeAfterMs, or as
 * soon as a retry is needed, whichever comes first. The UI uses it to say the
 * server may be waking up.
 */
async function send(method, path, options = {}, { patience = 'load', onSlow } = {}) {
  const { budgetMs, retries } = patienceProfile(patience);
  const maxRetries = method === 'GET' ? retries : 0; // never repeat a POST automatically
  const started = Date.now();
  const { signal } = options;

  let slowTimer = null;
  let slowShown = false;
  const notifySlow = () => {
    if (slowShown || typeof onSlow !== 'function') return;
    slowShown = true;
    clearTimeout(slowTimer);
    try { onSlow(); } catch { /* UI callbacks must never break the request */ }
  };
  if (typeof onSlow === 'function') slowTimer = setTimeout(notifySlow, Math.max(0, POH_CONFIG.timing.wakingNoticeAfterMs));

  try {
    for (let attempt = 0; ; attempt += 1) {
      const remaining = budgetMs - (Date.now() - started);
      try {
        return await request(method, path, { ...options, timeoutMs: remaining });
      } catch (error) {
        if (attempt >= maxRetries || signal?.aborted || !isTransient(error)) throw error;
        const delay = POH_CONFIG.timing.retryDelayMs * 2 ** attempt;
        if (budgetMs - (Date.now() - started) - delay < MIN_ATTEMPT_MS) throw error;
        notifySlow();
        await wait(delay, signal);
      }
    }
  } finally {
    clearTimeout(slowTimer);
  }
}

function slugPath(slug) {
  if (!isValidSlug(slug)) throw new ApiError('This campaign link is not valid.', { kind: 'data', status: 404, code: 'NOT_FOUND' });
  return `/campaigns/${encodeURIComponent(slug)}`;
}

/* ---------- Public endpoints ---------- */

/**
 * GET /campaigns?featured=true&page&limit (limit 1–50; no other query parameters are accepted).
 * → { items, page, hasNext, total, totalPages, asOf }
 */
export async function listCampaigns({
  featured = false, page = 1, limit = 12, signal, onSlow,
} = {}) {
  const safePage = Math.max(1, Math.min(1000, Math.trunc(page) || 1));
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit) || 12));
  const query = new URLSearchParams({ page: String(safePage), limit: String(safeLimit) });
  if (featured) query.set('featured', 'true');
  const data = await send('GET', `/campaigns?${query}`, { signal }, { onSlow });
  const rawItems = Array.isArray(data?.items) ? data.items : [];
  const items = rawItems.map(normalizeCampaign).filter(Boolean);
  const pagination = normalizePagination(data?.pagination, safePage, rawItems.length, safeLimit);
  return { items, ...pagination, asOf: typeof data?.asOf === 'string' ? data.asOf : null };
}

/** GET /campaigns/:slug (404 NOT_FOUND when unknown or unpublished). */
export async function getCampaign(slug, { signal, onSlow } = {}) {
  const data = await send('GET', slugPath(slug), { signal, fresh: true }, { onSlow });
  const campaign = normalizeCampaign(data);
  if (!campaign) throw new ApiError('This campaign could not be loaded.', { kind: 'data', code: 'INVALID_DATA' });
  return campaign;
}

/** GET /campaigns/:slug/progress: always bypasses the browser cache. Background polling: short timeout, no retry. */
export async function getCampaignProgress(slug, { signal } = {}) {
  const data = await send('GET', `${slugPath(slug)}/progress`, { signal, fresh: true }, { patience: 'background' });
  const progress = normalizeProgress(data);
  if (!progress) throw new ApiError('Progress data was incomplete.', { kind: 'data', code: 'INVALID_DATA' });
  return progress;
}

/** GET /campaigns/:slug/updates → { items: [{ title, description, media, publishedAt }], asOf } */
export async function listCampaignUpdates(slug, { signal } = {}) {
  const data = await send('GET', `${slugPath(slug)}/updates`, { signal });
  const list = Array.isArray(data?.items) ? data.items : [];
  return list.map(normalizeUpdate).filter(Boolean);
}

/**
 * POST /campaigns/:slug/donation-requests
 * Reuse the same idempotencyKey when retrying the same submission: the CRM then
 * answers 200 with the original reference instead of recording it twice.
 * Resolves to { reference, status }. That means "received for verification", never "paid".
 * One attempt with a generous timeout (the server may be waking up); never retried automatically.
 * A timeout does not mean the details were lost: the CRM may still have recorded them.
 */
export async function submitDonationRequest(slug, payload, idempotencyKey, { onSlow } = {}) {
  const data = await send('POST', `${slugPath(slug)}/donation-requests`, {
    body: { ...payload, website: '' }, // honeypot: always empty from real visitors
    headers: { 'Idempotency-Key': idempotencyKey },
  }, { patience: 'submit', onSlow });
  const reference = typeof data?.reference === 'string' ? data.reference.trim().slice(0, 40) : '';
  if (!reference) throw new ApiError('Your details may not have been saved. Please try again.', { kind: 'data', code: 'INVALID_DATA' });
  return { reference, status: typeof data?.status === 'string' ? data.status.toUpperCase() : 'SUBMITTED' };
}

/** Submission references look like POH-E7F2X7UD (no 0/O, 1/I/L). */
export const REFERENCE_RE = /^POH-[A-HJ-KM-NP-Z2-9]{8}$/;

export function normalizeReferenceInput(value) {
  return typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '') : '';
}

/**
 * GET /donation-requests/:reference
 * → { reference, status: SUBMITTED|UNDER_REVIEW|APPROVED|REJECTED, campaignSlug|null, submittedAt }
 * No amount and no donor data are returned.
 */
export async function getDonationRequestStatus(reference, { signal, onSlow } = {}) {
  const ref = normalizeReferenceInput(reference);
  if (!REFERENCE_RE.test(ref)) {
    throw new ApiError('Please enter the reference exactly as shown, for example POH-E7F2X7UD.', { kind: 'data', status: 400, code: 'INVALID_REFERENCE' });
  }
  const data = await send('GET', `/donation-requests/${encodeURIComponent(ref)}`, { signal, fresh: true }, { onSlow });
  const status = normalizeRequestStatus(data);
  if (!status) throw new ApiError('The status could not be read. Please try again.', { kind: 'data', code: 'INVALID_DATA' });
  return status;
}

/** 8–80 characters of A-Z a-z 0-9 . _ : - (a UUID qualifies). One per distinct submission. */
export function newIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return `poh-${crypto.randomUUID()}`;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `poh-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
