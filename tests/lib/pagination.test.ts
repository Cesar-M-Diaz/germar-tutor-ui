import { describe, it, expect } from 'vitest';
import { paginate, buildPageWindow } from '../../src/lib/pagination';

const items = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('paginate', () => {
  it('slices the requested page and reports its 1-based range', () => {
    const page = paginate(items(67), 2, 10);

    expect(page.items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(page).toMatchObject({ page: 2, totalPages: 7, total: 67, from: 11, to: 20 });
  });

  it('returns a short last page', () => {
    const page = paginate(items(67), 7, 10);

    expect(page.items).toEqual([61, 62, 63, 64, 65, 66, 67]);
    expect(page).toMatchObject({ page: 7, from: 61, to: 67 });
  });

  it('clamps a page that no longer exists, so deletions never strand the viewer', () => {
    // 21 items → 3 pages; the caller was on page 3, then everything shrank to 5 items.
    expect(paginate(items(5), 3, 10)).toMatchObject({ page: 1, totalPages: 1, from: 1, to: 5 });
  });

  it('clamps page 0, negatives and non-finite input to the first page', () => {
    for (const requested of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(paginate(items(30), requested, 10).page).toBe(1);
    }
  });

  it('reports a single empty page for an empty list', () => {
    const page = paginate([], 4, 10);

    expect(page).toEqual({ items: [], page: 1, totalPages: 1, total: 0, from: 0, to: 0 });
  });

  it('survives a degenerate page size instead of dividing by zero', () => {
    // A size below 1 is clamped to 1: the contract is "never crash, never Infinity".
    const page = paginate(items(3), 1, 0);

    expect(page.totalPages).toBe(3);
    expect(page.items).toEqual([1]);
    expect(paginate(items(3), 2, -5).items).toEqual([2]);
  });

  it('does not mutate the input array', () => {
    const source = items(12);
    paginate(source, 2, 5);

    expect(source).toEqual(items(12));
  });
});

describe('buildPageWindow', () => {
  it('lists every page when they all fit', () => {
    expect(buildPageWindow(1, 1)).toEqual([1]);
    expect(buildPageWindow(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('collapses the middle into ellipsis gaps around the current page', () => {
    expect(buildPageWindow(6, 12)).toEqual([1, null, 4, 5, 6, 7, 8, null, 12]);
  });

  it('keeps the first and last page reachable at the edges', () => {
    expect(buildPageWindow(1, 12)).toEqual([1, 2, 3, null, 12]);
    expect(buildPageWindow(12, 12)).toEqual([1, null, 10, 11, 12]);
  });
});
