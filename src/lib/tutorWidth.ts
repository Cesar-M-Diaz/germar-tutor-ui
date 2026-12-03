/**
 * Width of the tutor drawer on desktop (the `sm:` breakpoint and up). Pure rules shared by
 * the drag handle, the keyboard and the stored preference: no DOM, no React.
 */

/** Width until the user changes it, and the target of a double-click reset. */
export const TUTOR_WIDTH_DEFAULT = 420;
/** Narrowest drawer. */
export const TUTOR_WIDTH_MIN = 320;
/** Widest drawer, whatever the viewport. */
export const TUTOR_WIDTH_CAP = 960;
/** The drawer may take at most this percentage of the viewport width. */
export const TUTOR_WIDTH_VIEWPORT_PERCENT = 70;
/** Pixels per ArrowLeft / ArrowRight press. */
export const TUTOR_WIDTH_KEY_STEP = 24;
/** localStorage key of the user's preferred width. */
export const TUTOR_WIDTH_STORAGE_KEY = 'germar-tutor-width';
/** CSS custom property that the drawer frame and the reader margin both read. */
export const TUTOR_WIDTH_CSS_VAR = '--tutor-width';

/** Widest allowed drawer for a viewport: 70% of it, at most 960px, never below the minimum. */
export function tutorWidthMax(viewportWidth: number): number {
  // Integer arithmetic before the division, so a whole-pixel result never drops to n - 1.
  const byViewport = Math.floor((viewportWidth * TUTOR_WIDTH_VIEWPORT_PERCENT) / 100);
  return Math.max(TUTOR_WIDTH_MIN, Math.min(byViewport, TUTOR_WIDTH_CAP));
}

/** Keeps a width inside [minimum, tutorWidthMax(viewport)], in whole pixels. */
export function clampTutorWidth(width: number, viewportWidth: number): number {
  const whole = Number.isFinite(width) ? Math.round(width) : TUTOR_WIDTH_DEFAULT;
  return Math.min(Math.max(whole, TUTOR_WIDTH_MIN), tutorWidthMax(viewportWidth));
}

/**
 * Parses the stored preference. Only a whole number within [minimum, cap] is accepted;
 * a missing, empty, non-numeric, fractional or out-of-range value returns null.
 */
export function parseStoredTutorWidth(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const width = Number(raw);
  return width >= TUTOR_WIDTH_MIN && width <= TUTOR_WIDTH_CAP ? width : null;
}

/**
 * New width for a key pressed on the separator, or null when the key is not handled.
 * The drawer is on the right, so ArrowLeft (the separator moves left) widens it and ArrowRight
 * narrows it. Home moves the separator to its leftmost position (widest drawer) and End to its
 * rightmost (narrowest drawer).
 */
export function tutorWidthForKey(
  current: number,
  key: string,
  viewportWidth: number,
): number | null {
  switch (key) {
    case 'ArrowLeft':
      return clampTutorWidth(current + TUTOR_WIDTH_KEY_STEP, viewportWidth);
    case 'ArrowRight':
      return clampTutorWidth(current - TUTOR_WIDTH_KEY_STEP, viewportWidth);
    case 'Home':
      return tutorWidthMax(viewportWidth);
    case 'End':
      return TUTOR_WIDTH_MIN;
    default:
      return null;
  }
}

/**
 * Width during a drag. The handle sits on the drawer's left edge, so moving the pointer
 * left by N pixels widens the drawer by N pixels.
 */
export function tutorWidthForDrag(
  startWidth: number,
  startX: number,
  pointerX: number,
  viewportWidth: number,
): number {
  return clampTutorWidth(startWidth + (startX - pointerX), viewportWidth);
}
