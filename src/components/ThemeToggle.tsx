import { useEffect, useState } from 'react';

export interface ThemeToggleProps {
  /** Etiquetas visibles del botón; por defecto OSCURO / CLARO. */
  labels?: {
    dark: string;
    light: string;
    ariaLabel?: string;
  };
}

const DEFAULT_LABELS = {
  dark: 'OSCURO',
  light: 'CLARO',
  ariaLabel: 'Toggle theme',
} as const;

export function ThemeToggle({ labels }: ThemeToggleProps = {}) {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const darkLabel = labels?.dark ?? DEFAULT_LABELS.dark;
  const lightLabel = labels?.light ?? DEFAULT_LABELS.light;
  const ariaLabel = labels?.ariaLabel ?? DEFAULT_LABELS.ariaLabel;

  useEffect(() => {
    // theme-init.js (en <head>) ya aplicó el tema guardado antes del primer
    // pintado; aquí lo reflejamos y mantenemos en sintonía cualquier otro
    // ThemeToggle montado en la misma página (cabecera + lector).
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

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={ariaLabel}
      aria-pressed={theme === 'light'}
      className="bh-btn-outline gap-2 px-2.5 py-2 text-[10px] tracking-[0.12em] sm:px-3"
    >
      <span className="bh-led" aria-hidden="true" />
      <span>{theme === 'dark' ? darkLabel : lightLabel}</span>
    </button>
  );
}
