/**
 * Pieces of Hope: money, percentage and date formatting.
 * The API sends money as integer paise. All arithmetic stays in integers;
 * rupees appear only at the moment of display.
 */

const inrWhole = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const inrExact = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

/** Accepts a safe integer or an integer string; anything else becomes null. */
export function toSafeInt(value) {
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) value = Number(value.trim());
  return Number.isSafeInteger(value) ? value : null;
}

/** 150000 → "₹1,500"; 150050 → "₹1,500.50". */
export function formatPaise(paise) {
  if (!Number.isSafeInteger(paise)) return '—';
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / 100);
  const rest = abs % 100;
  const text = rest === 0 ? inrWhole.format(rupees) : inrExact.format(rupees + rest / 100);
  return paise < 0 ? `-${text}` : text;
}

/**
 * Parses what a visitor types ("1,500", "₹ 1500.5") into paise.
 * Returns null for anything that is not a plain positive amount with at most 2 decimals.
 */
export function parseRupeesToPaise(input) {
  if (typeof input !== 'string') return null;
  const cleaned = input.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const paise = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Paise → a plain value for an <input>: 150000 → "1500", 150050 → "1500.50". */
export function paiseToInputValue(paise) {
  if (!Number.isSafeInteger(paise) || paise < 0) return '';
  const rupees = Math.trunc(paise / 100);
  const rest = paise % 100;
  return rest === 0 ? String(rupees) : `${rupees}.${String(rest).padStart(2, '0')}`;
}

/**
 * Percentage label. Rounds down so the label never overstates progress
 * (99.6% shows as 99%, not 100%).
 */
export function formatPercent(percent) {
  if (!Number.isFinite(percent) || percent <= 0) return '0%';
  if (percent < 1) return '<1%';
  return `${Math.floor(percent)}%`;
}

/** Parses "2026-12-22" as a local calendar date, and full ISO strings normally. */
export function parseDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value) {
  const date = value instanceof Date ? value : parseDate(value);
  return date ? dateFmt.format(date) : '';
}

/** "as of" label: time only for today, date and time otherwise. */
export function formatAsOf(value) {
  const date = value instanceof Date ? value : parseDate(value);
  if (!date) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay ? timeFmt.format(date) : `${dateFmt.format(date)}, ${timeFmt.format(date)}`;
}

/** Today's local date as YYYY-MM-DD, for <input type="date">. */
export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Today's date in India (Asia/Kolkata) as YYYY-MM-DD. The CRM checks payment
 * dates against this, so the form does too, wherever the visitor is.
 */
export function todayInIndiaISO() {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const value = `${get('year')}-${get('month')}-${get('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  } catch { /* fall through */ }
  return todayISO();
}

/** "2026-12-23", 90 → "2026-09-24" (calendar arithmetic, no time zones involved). */
export function isoDaysBefore(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}
