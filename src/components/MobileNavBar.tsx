import { useEffect, useState } from 'react';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

export interface MobileNavUser {
  displayName: string;
  email: string;
  picture?: string | null;
  initial: string;
}

export interface MobileNavBarProps {
  lang: BaseLanguage;
  pathname: string;
  dueCount: number;
  user: MobileNavUser | null;
}

const COPY: Record<
  BaseLanguage,
  {
    feed: string;
    practice: string;
    comprehension: string;
    vocab: string;
    more: string;
    moreTitle: string;
  }
> = {
  es: {
    feed: 'Feed',
    practice: 'Repaso',
    comprehension: 'Audio',
    vocab: 'Vocab',
    more: 'Más',
    moreTitle: 'Herramientas y cuenta',
  },
  en: {
    feed: 'Feed',
    practice: 'Practice',
    comprehension: 'Listen',
    vocab: 'Vocab',
    more: 'More',
    moreTitle: 'Tools & account',
  },
};

const badgeLabel = (count: number) => (count > 99 ? '99+' : String(count));

const isRouteActive = (pathname: string, href: string) =>
  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);

/**
 * Navegación inferior exclusiva de móvil (< lg): 4 rutas principales de estudio al
 * alcance del pulgar y un menú "Más" con Generación, Ajustes, Admin y Cuenta.
 * En escritorio (lg+) está oculta (`lg:hidden`) y manda la barra superior de Layout.astro.
 */
export function MobileNavBar({ lang, pathname, dueCount, user }: MobileNavBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const copy = COPY[lang];

  const moreActive =
    isRouteActive(pathname, '/generation') ||
    isRouteActive(pathname, '/settings') ||
    isRouteActive(pathname, '/admin');

  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [moreOpen]);

  const primaryItems = [
    {
      href: '/',
      label: copy.feed,
      title: t(lang, 'nav.feed'),
      badge: 0,
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-[18px] w-[18px]" aria-hidden="true">
          <rect x="2.5" y="3" width="6.5" height="6.5" rx="1" />
          <rect x="11" y="3" width="6.5" height="6.5" rx="1" />
          <rect x="2.5" y="11.5" width="6.5" height="5.5" rx="1" />
          <rect x="11" y="11.5" width="6.5" height="5.5" rx="1" />
        </svg>
      ),
    },
    {
      href: '/practice',
      label: copy.practice,
      title: t(lang, 'nav.practice'),
      badge: dueCount,
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-[18px] w-[18px]" aria-hidden="true">
          <rect x="3" y="4.5" width="14" height="11" rx="1.5" />
          <path d="M6.5 9h7M6.5 12h4.5" strokeLinecap="square" />
        </svg>
      ),
    },
    {
      href: '/comprehension',
      label: copy.comprehension,
      title: t(lang, 'nav.comprehension'),
      badge: 0,
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-[18px] w-[18px]" aria-hidden="true">
          <path d="M3.5 10v3.5a2 2 0 0 0 2 2h1v-5.5h-3Zm13 0v3.5a2 2 0 0 1-2 2h-1v-5.5h3Z" />
          <path d="M4.5 10a5.5 5.5 0 0 1 11 0" />
        </svg>
      ),
    },
    {
      href: '/vocab',
      label: copy.vocab,
      title: t(lang, 'nav.vocab'),
      badge: 0,
      icon: (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-[18px] w-[18px]" aria-hidden="true">
          <path d="M5 3.5h10v13.5l-5-3-5 3V3.5Z" strokeLinejoin="miter" />
        </svg>
      ),
    },
  ];

  const secondaryItems = [
    { href: '/generation', label: t(lang, 'nav.generation'), code: '01' },
    { href: '/settings', label: t(lang, 'nav.settings'), code: '02' },
    { href: '/admin', label: t(lang, 'nav.admin'), code: '03', muted: true },
  ];

  return (
    <div className="lg:hidden">
      {moreOpen && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setMoreOpen(false)}
            className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-label={copy.moreTitle}
            className="fixed inset-x-3 bottom-[calc(4.1rem+env(safe-area-inset-bottom,0px))] z-50 overflow-hidden rounded-[4px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-4 py-2.5">
              <span className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--bh-muted)]">
                <span className="bh-led" aria-hidden="true" />
                {copy.moreTitle}
              </span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label={t(lang, 'common.close')}
                className="flex h-8 w-8 items-center justify-center rounded-[3px] font-mono text-xs text-[var(--bh-muted)] hover:text-[var(--bh-text)]"
              >
                ✕
              </button>
            </div>

            <nav aria-label={copy.moreTitle} className="divide-y divide-[var(--bh-border)]">
              {secondaryItems.map((item) => {
                const active = isRouteActive(pathname, item.href);
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setMoreOpen(false)}
                    className={`flex min-h-12 items-center justify-between gap-3 px-4 py-3 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] transition-colors ${
                      active
                        ? 'bg-[var(--bh-accent-soft)] text-[var(--bh-accent)]'
                        : item.muted
                          ? 'text-[var(--bh-muted)] hover:bg-[var(--bh-surface-2)] hover:text-[var(--bh-text)]'
                          : 'text-[var(--bh-text)] hover:bg-[var(--bh-surface-2)]'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <span className="text-[10px] text-[var(--bh-muted)]">[{item.code}]</span>
                      <span>{item.label}</span>
                    </span>
                    <span aria-hidden="true" className="text-[var(--bh-muted)]">
                      →
                    </span>
                  </a>
                );
              })}
            </nav>

            {user && (
              <div className="flex items-center justify-between gap-3 border-t border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {user.picture ? (
                    <img
                      src={user.picture}
                      alt={user.displayName}
                      width="28"
                      height="28"
                      referrerPolicy="no-referrer"
                      className="h-7 w-7 shrink-0 rounded-[3px] border border-[var(--bh-border-strong)] object-cover"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface)] font-mono text-[11px] font-semibold text-[var(--bh-text)]"
                    >
                      {user.initial}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[11px] font-semibold text-[var(--bh-text)]">
                      {user.displayName}
                    </p>
                    {user.displayName !== user.email && (
                      <p className="truncate font-mono text-[10px] text-[var(--bh-muted)]">
                        {user.email}
                      </p>
                    )}
                  </div>
                </div>
                <form method="post" action="/auth/logout" className="shrink-0">
                  <button type="submit" className="bh-btn-outline min-h-9 px-3 py-1.5 text-[10px]">
                    {t(lang, 'nav.logout')}
                  </button>
                </form>
              </div>
            )}
          </div>
        </>
      )}

      <nav
        aria-label={t(lang, 'nav.menu')}
        className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-[var(--bh-border)] bg-[var(--bh-surface)]/95 backdrop-blur"
      >
        <div className="grid grid-cols-5">
          {primaryItems.map((item) => {
            const active = isRouteActive(pathname, item.href);
            return (
              <a
                key={item.href}
                href={item.href}
                title={item.title}
                aria-current={active ? 'page' : undefined}
                className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 border-t-2 px-1 py-1.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] transition-colors ${
                  active
                    ? 'border-[var(--bh-accent)] text-[var(--bh-text)]'
                    : 'border-transparent text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
                }`}
              >
                <span className="relative flex items-center justify-center">
                  {item.icon}
                  {item.badge > 0 && (
                    <span className="absolute -right-3 -top-1.5 min-w-[1.05rem] rounded-[2px] bg-[var(--bh-accent)] px-1 py-px text-center font-mono text-[8px] font-bold leading-[1.3] tracking-normal text-[var(--bh-accent-fg)]">
                      {badgeLabel(item.badge)}
                    </span>
                  )}
                </span>
                <span className="truncate">{item.label}</span>
              </a>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreOpen((open) => !open)}
            aria-expanded={moreOpen}
            aria-label={copy.more}
            className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 border-t-2 px-1 py-1.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] transition-colors ${
              moreOpen || moreActive
                ? 'border-[var(--bh-accent)] text-[var(--bh-text)]'
                : 'border-transparent text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
            }`}
          >
            <span className="relative flex items-center justify-center">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-[18px] w-[18px]" aria-hidden="true">
                <path d="M3.5 6h13M3.5 10h13M3.5 14h13" strokeLinecap="square" />
              </svg>
              {moreActive && !moreOpen && (
                <span
                  aria-hidden="true"
                  className="absolute -right-1.5 -top-1 h-[6px] w-[6px] rounded-full bg-[var(--bh-accent)]"
                />
              )}
            </span>
            <span className="truncate">{copy.more}</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
