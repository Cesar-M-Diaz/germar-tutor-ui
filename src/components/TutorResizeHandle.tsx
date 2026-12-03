import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { readStorage, writeStorage } from './SessionContext';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';
import {
  TUTOR_WIDTH_CAP,
  TUTOR_WIDTH_CSS_VAR,
  TUTOR_WIDTH_DEFAULT,
  TUTOR_WIDTH_MIN,
  TUTOR_WIDTH_STORAGE_KEY,
  clampTutorWidth,
  parseStoredTutorWidth,
  tutorWidthForDrag,
  tutorWidthForKey,
  tutorWidthMax,
} from '../lib/tutorWidth';

/** id of the drawer frame, referenced by the separator's aria-controls. */
export const TUTOR_DRAWER_ID = 'tutor-drawer';

/** Set on <html> while dragging: global.css turns off transitions and text selection. */
const RESIZING_ATTRIBUTE = 'data-tutor-resizing';

interface DragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  width: number;
}

/** The layout reads the width from this custom property (drawer frame and reader margin). */
function applyTutorWidth(px: number): void {
  document.documentElement.style.setProperty(TUTOR_WIDTH_CSS_VAR, `${px}px`);
}

/**
 * Drag handle on the left edge of the tutor drawer (sm and up). It owns the width: the user's
 * choice is persisted, the width on screen is clamped to the viewport and re-clamped on resize,
 * and the drawer and the reader margin both read it from --tutor-width.
 */
export function TutorResizeHandle({ lang }: { lang: BaseLanguage }) {
  // Same values on the server and in the first client render, so hydration matches.
  const [width, setWidth] = useState(TUTOR_WIDTH_DEFAULT);
  const [maxWidth, setMaxWidth] = useState(TUTOR_WIDTH_CAP);
  // The user's choice. It survives a window shrink, so growing the window back restores it.
  const preferred = useRef(TUTOR_WIDTH_DEFAULT);
  const drag = useRef<DragState | null>(null);

  useEffect(() => {
    applyTutorWidth(width);
  }, [width]);

  useEffect(() => {
    preferred.current =
      parseStoredTutorWidth(readStorage(TUTOR_WIDTH_STORAGE_KEY)) ?? TUTOR_WIDTH_DEFAULT;
    const fit = () => {
      const viewport = window.innerWidth;
      setMaxWidth(tutorWidthMax(viewport));
      setWidth(clampTutorWidth(preferred.current, viewport));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      document.documentElement.removeAttribute(RESIZING_ATTRIBUTE);
    };
  }, []);

  function commit(next: number) {
    preferred.current = next;
    setWidth(next);
    writeStorage(TUTOR_WIDTH_STORAGE_KEY, String(next));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    // Keeps the drag from selecting text. Pointer events keep reaching the handle.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
      width,
    };
    document.documentElement.setAttribute(RESIZING_ATTRIBUTE, '');
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.width = tutorWidthForDrag(
      current.startWidth,
      current.startX,
      event.clientX,
      window.innerWidth,
    );
    // Written straight to the DOM: a React update per pointer move would re-render the session.
    applyTutorWidth(current.width);
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    document.documentElement.removeAttribute(RESIZING_ATTRIBUTE);
    if (current.width !== current.startWidth) commit(current.width);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const next = tutorWidthForKey(width, event.key, window.innerWidth);
    if (next === null) return;
    event.preventDefault();
    if (next !== width) commit(next);
  }

  function reset() {
    commit(clampTutorWidth(TUTOR_WIDTH_DEFAULT, window.innerWidth));
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t(lang, 'session.resizeTutor')}
      aria-controls={TUTOR_DRAWER_ID}
      aria-valuenow={width}
      aria-valuemin={TUTOR_WIDTH_MIN}
      aria-valuemax={maxWidth}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={reset}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 left-0 z-10 hidden w-2 cursor-col-resize touch-none select-none outline-none sm:block"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-transparent transition-colors group-hover:bg-[var(--bh-accent)] group-focus-visible:bg-[var(--bh-accent)]"
      />
    </div>
  );
}
