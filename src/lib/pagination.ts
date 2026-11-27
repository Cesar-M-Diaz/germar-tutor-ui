/**
 * Pagination helpers shared by the feed list and the admin session inventory.
 *
 * Extracted from `SessionList` so both call sites clamp out-of-range pages the
 * same way: a page goes stale after a filter change or after items are deleted,
 * and rendering an empty page in that case is never the intent.
 */

export interface Page<T> {
  items: T[];
  /** Requested page, clamped to `1..totalPages`. */
  page: number;
  totalPages: number;
  total: number;
  /** 1-based index of the first visible item, or 0 when the page is empty. */
  from: number;
  /** 1-based index of the last visible item, or 0 when the page is empty. */
  to: number;
}

export function paginate<T>(all: T[], requestedPage: number, pageSize: number): Page<T> {
  const size = Math.max(1, Math.trunc(pageSize));
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const requested = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1;
  const page = Math.min(Math.max(1, requested), totalPages);

  const start = (page - 1) * size;
  const items = all.slice(start, start + size);

  return {
    items,
    page,
    totalPages,
    total,
    from: items.length > 0 ? start + 1 : 0,
    to: items.length > 0 ? start + items.length : 0,
  };
}

/**
 * Compact list of page numbers with ellipsis gaps, e.g. for page 6 of 12:
 *   [1, null, 4, 5, 6, 7, 8, null, 12]
 * `null` marks where an ellipsis should render.
 */
export function buildPageWindow(current: number, total: number): Array<number | null> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const result: Array<number | null> = [];
  const windowStart = Math.max(2, current - 2);
  const windowEnd = Math.min(total - 1, current + 2);

  result.push(1);
  if (windowStart > 2) result.push(null);
  for (let n = windowStart; n <= windowEnd; n++) result.push(n);
  if (windowEnd < total - 1) result.push(null);
  result.push(total);
  return result;
}
