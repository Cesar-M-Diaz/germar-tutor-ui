import { useEffect, useState } from 'react';

export interface ThemeToggleProps {
  /** Visible button labels; defaults to OSCURO / CLARO. */
  labels?: {
    dark: string;
    light: string;
    ariaLabel?: string;
  };
  /** Short labels on mobile (< sm) when the full labels are too wide. */
  shortLabels?: {
    dark: string;
    light: string;
  };
}

const DEFAULT_LABELS = {
  dark: 'OSCURO',
  light: 'CLARO',
  ariaLabel: 'Toggle theme',
} as const;

/** Automatic mobile abbreviation when the label has a prefix ("Tema oscuro" → "Oscuro", "Dark mode" → "Dark"). */
function compactLabel(label: string): string {
  const cleaned = label
    .replace(/^tema\s+/i, '')
    .replace(/\s+mode$/i, '')
    .trim();
  return cleaned || label;
}

export function ThemeToggle({ labels, shortLabels }: ThemeToggleProps = {}) {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const darkLabel = labels?.dark ?? DEFAULT_LABELS.dark;
  const lightLabel = labels?.light ?? DEFAULT_LABELS.light;
  const shortDark = shortLabels?.dark ?? compactLabel(darkLabel);
  const shortLight = shortLabels?.light ?? compactLabel(lightLabel);
  const ariaLabel = labels?.ariaLabel ?? DEFAULT_LABELS.ariaLabel;

  useEffect(() => {
    // theme-init.js (in <head>) already applied the saved theme before the first
    // paint; here we reflect it and keep any other ThemeToggle mounted on the same
    // page (header + reader) in sync.
    const root = document.documentElement;
    const sync = () => setTheme(root.classList.contains('light') ? 'light' : 'dark');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      localStorage.setItem('theme', next);
    } catch {
      /* storage unavailable: the theme still applies for this page */
    }
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.classList.add(next);
  };

  const fullLabel = theme === 'dark' ? darkLabel : lightLabel;
  const mobileLabel = theme === 'dark' ? shortDark : shortLight;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={ariaLabel}
      aria-pressed={theme === 'light'}
      className="bh-btn-outline min-h-9 gap-1.5 px-2 py-1.5 text-[10px] tracking-[0.1em] sm:min-h-0 sm:gap-2 sm:px-3 sm:py-2 sm:tracking-[0.12em]"
    >
      <span className="bh-led" aria-hidden="true" />
      <span className="sm:hidden">{mobileLabel}</span>
      <span className="hidden sm:inline">{fullLabel}</span>
    </button>
  );
}
