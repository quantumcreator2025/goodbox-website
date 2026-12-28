/**
 * Pieces of Hope: mosaic reveal.
 *
 * One artwork, shown twice: a muted copy underneath, and a full-colour copy
 * revealed piece by piece through organic (Voronoi) tiles of roughly equal size.
 * The picture has exactly the CRM's pieceCount tiles, and shows exactly the
 * CRM's revealedPieces = floor(verified share × pieceCount). Only a funded
 * campaign shows every tile. Without those figures (no artwork), the same
 * floor rule is applied to the verified percentage.
 *
 * Styles (CRM ArtworkRevealStyle):
 *  - PUZZLE_PIECES      muted picture underneath, outlined pieces fill in colour
 *  - REVEAL_MASK        blank paper underneath, pieces uncover the picture
 *  - GRAYSCALE_TO_COLOR grayscale picture underneath, colour fades in, no outlines
 *
 * Renderers:
 *  - 'mask'    : an SVG <mask> made of the tiles (Chromium, Firefox).
 *  - 'pattern' : each tile is a path filled with an image pattern. This avoids
 *                mask-repaint quirks in WebKit, so it is used for Safari and
 *                every iOS browser.
 * If the artwork cannot load, tiles fall back to a brand-coloured mosaic, so
 * progress still reads visually. The figures are always also shown as text.
 *
 * The visual pieces are not donation units and carry no price.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const FALLBACK_COLORS = ['#3A5F40', '#4E7A55', '#2C4730', '#D4A373', '#C9935F', '#BC4749', '#6B8F71'];
const MIN_PIECES = 4; // the CRM allows 4–100 pieces
const MAX_PIECES = 160;
let instanceCounter = 0;

/* ---------- Deterministic randomness ---------- */

function hashString(value) {
  let h = 2166136261 >>> 0;
  for (const ch of String(value)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- Geometry ---------- */

/** Keeps the part of `poly` closer to (ax,ay) than to (bx,by). */
function clipToHalfPlane(poly, ax, ay, bx, by) {
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const nx = bx - ax;
  const ny = by - ay;
  const out = [];
  for (let i = 0; i < poly.length; i += 1) {
    const [px, py] = poly[i];
    const [qx, qy] = poly[(i + 1) % poly.length];
    const dp = (px - mx) * nx + (py - my) * ny;
    const dq = (qx - mx) * nx + (qy - my) * ny;
    if (dp <= 0) out.push([px, py]);
    if ((dp <= 0) !== (dq <= 0)) {
      const t = dp / (dp - dq);
      out.push([px + (qx - px) * t, py + (qy - py) * t]);
    }
  }
  return out;
}

function voronoiCells(seeds, width, height) {
  return seeds.map(([sx, sy], i) => {
    let poly = [[0, 0], [width, 0], [width, height], [0, height]];
    for (let j = 0; j < seeds.length && poly.length >= 3; j += 1) {
      if (j !== i) poly = clipToHalfPlane(poly, sx, sy, seeds[j][0], seeds[j][1]);
    }
    return poly;
  });
}

function polygonArea(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function polygonCentroid(poly) {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-9) return poly[0];
  return [cx / (3 * a), cy / (3 * a)];
}

function toPath(poly) {
  return `M${poly.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
}

/**
 * Builds the tiles for an artwork, sorted in reveal order.
 * Same (seed, size, count) → same tiles and order, on every device.
 */
export function buildTiles({ width, height, count, seed }) {
  const n = Math.max(MIN_PIECES, Math.min(MAX_PIECES, Math.round(count) || 60));
  const rnd = mulberry32(hashString(seed));
  const cols = Math.max(1, Math.round(Math.sqrt((n * width) / height)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const cw = width / cols;
  const ch = height / rows;

  let seeds = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      seeds.push([(c + 0.12 + rnd() * 0.76) * cw, (r + 0.12 + rnd() * 0.76) * ch]);
    }
  }
  while (seeds.length > n) seeds.splice(Math.floor(rnd() * seeds.length), 1);

  // One relaxation pass evens out slivers while keeping an organic feel.
  seeds = voronoiCells(seeds, width, height).map((poly, i) => (poly.length >= 3 ? polygonCentroid(poly) : seeds[i]));
  const cells = voronoiCells(seeds, width, height).filter((poly) => poly.length >= 3);

  // The picture blooms outwards from a seeded focal point, with gentle irregularity.
  const fx = width * (0.32 + rnd() * 0.36);
  const fy = height * (0.38 + rnd() * 0.28);
  const diagonal = Math.hypot(width, height);
  const tiles = cells.map((poly) => {
    const [cx, cy] = polygonCentroid(poly);
    return {
      d: toPath(poly),
      area: polygonArea(poly),
      order: Math.hypot(cx - fx, cy - fy) / diagonal + rnd() * 0.32,
      color: FALLBACK_COLORS[Math.floor(rnd() * FALLBACK_COLORS.length)],
    };
  });
  tiles.sort((a, b) => a.order - b.order);
  return tiles;
}

/**
 * Pieces to reveal for a verified percentage, by the CRM's rule: floor of the
 * share, and the last piece only at 100%. The picture never overstates.
 */
export function piecesForPercent(total, percent) {
  const p = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  if (p >= 100) return total;
  return Math.min(total - 1, Math.floor((total * p) / 100 + 1e-9));
}

/**
 * Tiles to show for a reveal spec. Uses the CRM's revealedPieces when it sends
 * them (scaled only if the tile count ever differed), else the percentage.
 */
function tilesForSpec(tileCount, { percent, revealedPieces, pieceCount }) {
  if (Number.isInteger(revealedPieces) && Number.isInteger(pieceCount) && pieceCount > 0) {
    const r = Math.max(0, Math.min(pieceCount, revealedPieces));
    if (r >= pieceCount) return tileCount;
    if (pieceCount === tileCount) return r;
    return Math.min(tileCount - 1, Math.floor((r * tileCount) / pieceCount));
  }
  return piecesForPercent(tileCount, percent);
}

function toSpec(value, fallback = {}) {
  if (value && typeof value === 'object') {
    return {
      percent: Number(value.percent) || 0,
      revealedPieces: value.revealedPieces ?? null,
      pieceCount: value.pieceCount ?? fallback.pieceCount ?? null,
    };
  }
  return { percent: Number(value) || 0, revealedPieces: null, pieceCount: fallback.pieceCount ?? null };
}

/* ---------- Environment ---------- */

const reducedMotionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
export function prefersReducedMotion() {
  return Boolean(reducedMotionQuery?.matches);
}

function defaultRenderer() {
  try {
    const forced = new URLSearchParams(window.location.search).get('poh-reveal');
    if (forced === 'mask' || forced === 'pattern') return forced;
  } catch { /* ignore */ }
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const desktopSafari = /AppleWebKit/.test(ua) && !/(Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android)/.test(ua);
  return iOS || desktopSafari ? 'pattern' : 'mask';
}

function svgEl(name, attrs = {}) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined) el.setAttribute(key, String(value));
  }
  return el;
}

/* ---------- Component ---------- */

/**
 * @param {HTMLElement} host  Element to render into (its contents are replaced).
 * @param {object} options
 * @param {string|null} options.imageUrl  Validated artwork URL (or null to use the colour fallback).
 * @param {string} options.seed           Stable per campaign, e.g. the slug.
 * @param {number} [options.width]       Artwork intrinsic width.
 * @param {number} [options.height]      Artwork intrinsic height.
 * @param {number} [options.pieceCount]  The CRM's piece count (4–100).
 * @param {number} [options.percent]     Verified progress, 0–100 (the CRM's visualPercent).
 * @param {number} [options.revealedPieces] The CRM's revealedPieces; preferred over percent.
 * @param {'PUZZLE_PIECES'|'REVEAL_MASK'|'GRAYSCALE_TO_COLOR'} [options.style]
 * @param {string} [options.label]       Accessible description; updated with setLabel().
 * @param {'slice'|'meet'} [options.fit]
 * @param {boolean} [options.lazy]       Load and reveal only when near the viewport.
 * @param {'mask'|'pattern'} [options.renderer]
 */
export function createMosaicReveal(host, options) {
  const id = `poh-m${(instanceCounter += 1)}`;
  const width = options.width || 1200;
  const height = options.height || 900;
  const fit = options.fit === 'meet' ? 'xMidYMid meet' : 'xMidYMid slice';
  const renderer = options.renderer || defaultRenderer();
  const tiles = buildTiles({ width, height, count: options.pieceCount || 60, seed: options.seed || id });
  const style = ['PUZZLE_PIECES', 'REVEAL_MASK', 'GRAYSCALE_TO_COLOR'].includes(options.style) ? options.style : 'PUZZLE_PIECES';

  const state = {
    spec: toSpec({ percent: options.percent, revealedPieces: options.revealedPieces, pieceCount: options.pieceCount }),
    shown: 0,          // tiles currently revealed
    started: false,    // entrance has happened
    imageState: 'idle', // idle | loading | loaded | failed
    celebrated: false,
    destroyed: false,
  };

  /* --- Build the SVG --- */
  const figure = document.createElement('div');
  figure.className = `poh-mosaic poh-mosaic--${renderer} poh-mosaic--${style.toLowerCase().replace(/_/g, '-')}`;
  figure.style.setProperty('--poh-aspect', `${width} / ${height}`);

  const svg = svgEl('svg', {
    class: 'poh-mosaic__svg', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: fit,
    role: 'img', focusable: 'false',
  });
  const titleEl = svgEl('title', { id: `${id}-t` });
  svg.setAttribute('aria-labelledby', `${id}-t`);
  svg.append(titleEl);

  const defs = svgEl('defs');
  const filter = svgEl('filter', { id: `${id}-muted`, 'color-interpolation-filters': 'sRGB' });
  if (style === 'GRAYSCALE_TO_COLOR') {
    // A true grayscale copy, softened slightly so the colour pieces stand out.
    filter.append(svgEl('feColorMatrix', { type: 'saturate', values: '0' }));
    const soften = svgEl('feComponentTransfer');
    soften.append(
      svgEl('feFuncR', { type: 'linear', slope: '0.8', intercept: '0.14' }),
      svgEl('feFuncG', { type: 'linear', slope: '0.8', intercept: '0.14' }),
      svgEl('feFuncB', { type: 'linear', slope: '0.8', intercept: '0.13' }),
    );
    filter.append(soften);
  } else {
    filter.append(svgEl('feColorMatrix', { type: 'saturate', values: '0.12' }));
    const transfer = svgEl('feComponentTransfer');
    transfer.append(
      svgEl('feFuncR', { type: 'linear', slope: '0.55', intercept: '0.43' }),
      svgEl('feFuncG', { type: 'linear', slope: '0.53', intercept: '0.41' }),
      svgEl('feFuncB', { type: 'linear', slope: '0.5', intercept: '0.37' }),
    );
    filter.append(transfer);
  }
  defs.append(filter);
  svg.append(defs);

  svg.append(svgEl('rect', { class: 'poh-mosaic__paper', x: 0, y: 0, width, height }));

  const imageAttrs = { x: 0, y: 0, width, height, preserveAspectRatio: 'xMidYMid slice' };
  const baseImage = svgEl('image', { ...imageAttrs, class: 'poh-mosaic__base', filter: `url(#${id}-muted)` });
  svg.append(baseImage);

  const colorImages = [baseImage];
  const tileEls = []; // per tile: the elements that toggle together
  const fallbackGroup = svgEl('g', { class: 'poh-mosaic__fallback' });

  if (renderer === 'mask') {
    const mask = svgEl('mask', { id: `${id}-mask`, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width, height });
    tiles.forEach((tile, i) => {
      const path = svgEl('path', { d: tile.d, class: 'poh-tile', fill: '#fff', stroke: '#fff', 'stroke-width': 1.5 });
      mask.append(path);
      tileEls[i] = [path];
    });
    defs.append(mask);
    const colorImage = svgEl('image', { ...imageAttrs, class: 'poh-mosaic__color', mask: `url(#${id}-mask)` });
    colorImages.push(colorImage);
    svg.append(colorImage);
  } else {
    const pattern = svgEl('pattern', { id: `${id}-art`, patternUnits: 'userSpaceOnUse', x: 0, y: 0, width, height });
    const patternImage = svgEl('image', imageAttrs);
    pattern.append(patternImage);
    defs.append(pattern);
    colorImages.push(patternImage);
    const group = svgEl('g', { class: 'poh-mosaic__tiles' });
    tiles.forEach((tile, i) => {
      const path = svgEl('path', {
        d: tile.d, class: 'poh-tile', fill: `url(#${id}-art)`, stroke: `url(#${id}-art)`, 'stroke-width': 1.5,
      });
      group.append(path);
      tileEls[i] = [path];
    });
    svg.append(group);
  }

  // Brand-coloured fallback tiles (visible only if the artwork fails to load).
  tiles.forEach((tile, i) => {
    const path = svgEl('path', { d: tile.d, class: 'poh-tile', fill: tile.color, stroke: '#FDFBF7', 'stroke-width': 2 });
    fallbackGroup.append(path);
    tileEls[i].push(path);
  });
  svg.append(fallbackGroup);

  // Full-colour image shown once complete, to hide any hairline seams at 100%.
  const fullImage = svgEl('image', { ...imageAttrs, class: 'poh-mosaic__full' });
  colorImages.push(fullImage);
  svg.append(fullImage);

  // Seams outline the pieces still to come; preview outlines pieces a gift could add.
  const seams = svgEl('g', { class: 'poh-mosaic__seams', 'aria-hidden': 'true' });
  const seamEls = tiles.map((tile) => {
    const path = svgEl('path', { d: tile.d, class: 'poh-seam' });
    seams.append(path);
    return path;
  });
  svg.append(seams);

  const sweep = document.createElement('span');
  sweep.className = 'poh-mosaic__sweep';
  sweep.setAttribute('aria-hidden', 'true');

  figure.append(svg, sweep);
  host.replaceChildren(figure);

  /* --- Behaviour --- */

  function setLabel(textValue) {
    titleEl.textContent = textValue || '';
  }
  setLabel(options.label || '');

  function loadImage() {
    if (state.imageState !== 'idle') return;
    if (!options.imageUrl) {
      state.imageState = 'failed';
      figure.classList.add('is-fallback');
      return;
    }
    state.imageState = 'loading';
    figure.classList.add('is-loading');
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      if (state.destroyed) return;
      colorImages.forEach((img) => img.setAttribute('href', options.imageUrl));
      state.imageState = 'loaded';
      figure.classList.remove('is-loading');
      figure.classList.add('is-loaded');
    };
    probe.onerror = () => {
      if (state.destroyed) return;
      state.imageState = 'failed';
      figure.classList.remove('is-loading');
      figure.classList.add('is-fallback');
    };
    probe.src = options.imageUrl;
  }

  function applyTiles({ animate, highlight }) {
    const target = tilesForSpec(tiles.length, state.spec);
    const from = state.shown;
    if (target === from && state.started) return;
    const reduced = prefersReducedMotion();
    const changed = Math.abs(target - from);
    const step = animate && !reduced ? Math.min(45, 1100 / Math.max(1, changed)) : 0;

    for (let i = 0; i < tiles.length; i += 1) {
      const on = i < target;
      const isChanging = (on && i >= from) || (!on && i < from);
      const delay = isChanging ? `${Math.round((on ? i - from : from - 1 - i) * step)}ms` : '0ms';
      for (const el of tileEls[i]) {
        el.style.setProperty('--poh-delay', delay);
        el.classList.toggle('is-on', on);
      }
      const seam = seamEls[i];
      seam.style.setProperty('--poh-delay', delay);
      seam.classList.toggle('is-on', on);
      seam.classList.toggle('is-new', Boolean(highlight && on && i >= from && !reduced));
    }
    state.shown = target;
    figure.classList.toggle('is-complete', target === tiles.length);
    figure.dataset.revealed = String(target);
    figure.dataset.pieces = String(tiles.length);
  }

  function start() {
    if (state.started || state.destroyed) return;
    loadImage();
    applyTiles({ animate: true, highlight: false });
    state.started = true;
    if (state.shown === tiles.length) celebrate();
  }

  /**
   * Moves to new verified figures: a percentage, or { percent, revealedPieces, pieceCount }
   * from the CRM. Only call this with real backend data.
   * New pieces glow briefly when `highlight` is set (e.g. after a poll shows growth).
   */
  function setProgress(spec, { animate = true, highlight = true } = {}) {
    const wasComplete = state.shown === tiles.length;
    state.spec = toSpec(spec, { pieceCount: options.pieceCount });
    if (!state.started) return;
    applyTiles({ animate, highlight });
    if (!wasComplete && state.shown === tiles.length) celebrate();
  }

  /** Dashed outline of the pieces a contribution would add, labelled as a preview by the caller. */
  function setPreview(percent) {
    const target = percent === null || percent === undefined
      ? state.shown
      : Math.max(state.shown, piecesForPercent(tiles.length, percent));
    seamEls.forEach((seam, i) => seam.classList.toggle('is-preview', i >= state.shown && i < target));
  }

  /** A single, gentle light sweep. Skipped for reduced motion. */
  function celebrate() {
    if (state.celebrated || prefersReducedMotion()) return;
    state.celebrated = true;
    figure.classList.add('is-celebrating');
    sweep.addEventListener('animationend', () => figure.classList.remove('is-celebrating'), { once: true });
  }

  let observer = null;
  if (options.lazy !== false && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        observer = null;
        start();
      }
    }, { rootMargin: '120px 0px', threshold: 0.15 });
    observer.observe(figure);
  } else {
    start();
  }

  return {
    element: figure,
    renderer,
    style,
    pieceCount: tiles.length,
    setProgress,
    setPreview,
    setLabel,
    destroy() {
      state.destroyed = true;
      observer?.disconnect();
      figure.remove();
    },
  };
}
