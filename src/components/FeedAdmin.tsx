/**
 * Admin dashboard for the feed directory, mounted at /admin by
 * src/pages/admin.astro as a client:load island.
 *
 * Three blocks, all derived from the FeedReport produced by analyzeFeed()
 * in src/lib/feedAdmin.ts (which block renders is decided by
 * adminSections(report)):
 *
 * 1. Incomplete-runs triage: report.incomplete, one card per run with
 *    IssueCode badges and a pointer to the good session of its date.
 * 2. Bulk cleanup ("Restos"): the reclaimable leftovers in report.leftovers
 *    (.ogg.bak backups, legacy -aN.ogg parts, orphaned .cues.json,
 *    off-contract files), deleted per category.
 * 3. Session inventory: every session (report.complete + report.incomplete
 *    merged newest-first), filterable by date/topic and paginated via
 *    paginate() and Pagination; always rendered, even on a clean feed
 *    (adminSections().inventory is always true).
 *
 * The first report is computed server-side in admin.astro; afterwards the
 * island talks to /api/admin/feed: GET re-runs analyzeFeed() to refresh,
 * DELETE calls deleteFeedFiles() to permanently unlink the selected files.
 */
import { useState, useCallback, useMemo, useEffect } from 'react';
import type { DeleteResult, FeedReport, FeedSessionInfo, IssueCode } from '../lib/feedAdmin';
import { adminSections } from '../lib/feedAdmin';
import type { BaseLanguage } from '../lib/preferences';
import type { I18nKey } from '../lib/i18n';
import { t } from '../lib/i18n';
import { Pagination } from './Pagination';
import { paginate } from '../lib/pagination';

interface Props {
  initialReport: FeedReport;
  /** Base language of the UI; defaults to Spanish. */
  lang?: BaseLanguage;
}

const ISSUE_LABEL_KEYS: Record<IssueCode, I18nKey> = {
  'no-text': 'admin.issueNoText',
  'missing-es': 'admin.issueMissingEs',
  'missing-de': 'admin.issueMissingDe',
  'no-audio': 'admin.issueNoAudio',
  'audio-without-cues': 'admin.issueAudioWithoutCues',
};

/** Issues that leave the session unusable in the reader, shown in red. */
const CRITICAL_ISSUES: ReadonlySet<IssueCode> = new Set(['no-text', 'no-audio']);

/** Sessions per page of the review inventory. Matches the feed list. */
const PAGE_SIZE = 10;

/**
 * Microcopy and labels for the leftover rows that the shared dictionary
 * (src/lib/i18n.ts, another workstream) does not expose yet. Bilingual so the
 * maintenance page is not left half-done.
 */
const COPY: Record<
  BaseLanguage,
  {
    warningTitle: string;
    warningBody: string;
    outputDir: string;
    incompleteRuns: string;
    junkFiles: string;
    reclaimable: string;
    removeError: string;
    cleanBanner: string;
    files: (count: number) => string;
    audioParts: (count: number) => string;
    junk: {
      backups: { label: string; hint: string };
      legacy: { label: string; hint: string };
      orphanCues: { label: string; hint: string };
      unknown: { label: string; hint: string };
    };
    deleteAll: string;
    confirmYes: string;
    viewFiles: (count: number) => string;
    noSibling: string;
    filterPlaceholder: string;
    filterLabel: string;
    matchInfo: string;
    showing: string;
    noMatch: string;
    skipped: string;
    accept: string;
  }
> = {
  es: {
    warningTitle: 'El borrado es permanente.',
    warningBody:
      'Los archivos se eliminan del disco sin papelera. El generador solo los volverá a crear si se ejecuta de nuevo para ese día.',
    outputDir: 'Directorio del feed',
    incompleteRuns: 'runs incompletos',
    junkFiles: 'archivos basura',
    reclaimable: 'recuperables',
    removeError: 'No se pudo eliminar',
    cleanBanner:
      'El feed está limpio: no hay runs incompletos ni basura acumulada. Abajo tienes todas las sesiones, por si quieres borrar alguna.',
    files: (count) => count + (count === 1 ? ' archivo' : ' archivos'),
    audioParts: (count) => count + (count === 1 ? ' parte de audio' : ' partes de audio'),
    junk: {
      backups: {
        label: 'Backups .ogg.bak',
        hint: 'Respaldo que deja el backfill de cues; el lector no los usa.',
      },
      legacy: {
        label: 'Audio legacy -aN.ogg',
        hint: 'Nomenclatura antigua que el lector ignora por completo.',
      },
      orphanCues: {
        label: 'Cues huérfanos',
        hint: 'Sidecars .cues.json cuyo .ogg ya no existe.',
      },
      unknown: {
        label: 'Archivos fuera de contrato',
        hint: 'No siguen el patrón <fecha>-<topic>[-sufijo].<ext>; el lector no los ve.',
      },
    },
    deleteAll: 'Eliminar todo',
    confirmYes: 'Sí, borrar',
    viewFiles: (count) => 'Ver archivos (' + count + ')',
    noSibling: 'No hay ninguna sesión completa este día',
    filterPlaceholder: 'Filtrar por fecha o topic…',
    filterLabel: 'Filtrar sesiones',
    matchInfo: '{shown} de {total} coinciden.',
    showing: 'Mostrando {from}–{to} de {total}.',
    noMatch: 'Ninguna sesión coincide con «{query}».',
    skipped: 'omitido(s)',
    accept: 'No',
  },
  en: {
    warningTitle: 'Deletion is permanent.',
    warningBody:
      'Files are removed from disk without a trash bin. The generator only recreates them if it runs again for that day.',
    outputDir: 'Feed directory',
    incompleteRuns: 'incomplete runs',
    junkFiles: 'leftover files',
    reclaimable: 'reclaimable',
    removeError: 'Could not delete',
    cleanBanner:
      'The feed is clean: no incomplete runs or accumulated leftovers. Below is every session, in case you want to delete one.',
    files: (count) => count + (count === 1 ? ' file' : ' files'),
    audioParts: (count) => count + (count === 1 ? ' audio part' : ' audio parts'),
    junk: {
      backups: {
        label: 'Backups .ogg.bak',
        hint: 'Backup left by the cues backfill; the reader never uses them.',
      },
      legacy: {
        label: 'Legacy audio -aN.ogg',
        hint: 'Old naming that the reader ignores completely.',
      },
      orphanCues: {
        label: 'Orphan cues',
        hint: '.cues.json sidecars whose .ogg no longer exists.',
      },
      unknown: {
        label: 'Off-contract files',
        hint: 'They do not follow <date>-<topic>[-suffix].<ext>; the reader never sees them.',
      },
    },
    deleteAll: 'Delete all',
    confirmYes: 'Yes, delete',
    viewFiles: (count) => 'View files (' + count + ')',
    noSibling: 'There is no complete session that day',
    filterPlaceholder: 'Filter by date or topic…',
    filterLabel: 'Filter sessions',
    matchInfo: '{shown} of {total} match.',
    showing: 'Showing {from}–{to} of {total}.',
    noMatch: 'No session matches “{query}”.',
    skipped: 'skipped',
    accept: 'No',
  },
};

const SMALL =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:px-2.5';

const DANGER_GHOST =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-muted)] transition hover:border-red-500 hover:text-red-400 light:hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0 sm:px-2.5';

const DANGER =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-red-500 bg-red-500 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] text-white transition hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0 sm:px-2.5';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  const kb = bytes / 1024;
  if (kb < 1024) return kb.toFixed(1) + ' KB';
  return (kb / 1024).toFixed(1) + ' MB';
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]),
  );
}

export function FeedAdmin({ initialReport, lang = 'es' }: Props) {
  const [report, setReport] = useState<FeedReport>(initialReport);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const copy = COPY[lang];

  const refresh = useCallback(async () => {
    const res = await fetch('/api/admin/feed');
    if (!res.ok) throw new Error('no se pudo recargar el informe (' + res.status + ')');
    setReport((await res.json()) as FeedReport);
  }, []);

  const remove = useCallback(
    async (files: string[]) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await fetch('/api/admin/feed', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files }),
        });
        if (!res.ok) throw new Error('el servidor respondió ' + res.status);
        const result = (await res.json()) as DeleteResult;
        await refresh();
        setConfirming(null);
        const parts = [t(lang, 'admin.deleted', { count: result.deleted.length })];
        if (result.skipped.length > 0) {
          const reasons = [...new Set(result.skipped.map((entry) => entry.reason))].join(', ');
          parts.push(result.skipped.length + ' ' + copy.skipped + ': ' + reasons);
        }
        setNotice(parts.join(' · '));
      } catch (e) {
        setError(e instanceof Error ? e.message : t(lang, 'common.error'));
      } finally {
        setBusy(false);
      }
    },
    [refresh, lang, copy.skipped],
  );

  const { backups, legacy, orphanCues, unknown } = report.leftovers;
  const { leftoverBytes } = report;
  const incompleteBytes = report.incomplete.reduce((total, session) => total + session.bytes, 0);
  const sections = adminSections(report);

  /** Complete inventory of the feed, newest first: the review list for manual deletion. */
  const allSessions = useMemo(
    () =>
      [...report.incomplete, ...report.complete].sort((a, b) =>
        a.date === b.date ? a.topic.localeCompare(b.topic) : b.date.localeCompare(a.date),
      ),
    [report],
  );

  const visibleSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allSessions;
    return allSessions.filter(
      (session) => session.date.includes(q) || session.topic.toLowerCase().includes(q),
    );
  }, [allSessions, query]);

  // Reset to page 1 whenever the filter changes.
  useEffect(() => {
    setPage(1);
  }, [query]);

  // paginate clamps, so a page left empty by a deletion falls back to the last one.
  const sessionPage = paginate(visibleSessions, page, PAGE_SIZE);

  const junkRows: {
    key: string;
    label: string;
    hint: string;
    files: string[];
    bytes: number;
  }[] = [
    {
      key: 'junk:backups',
      label: copy.junk.backups.label,
      hint: copy.junk.backups.hint,
      files: backups,
      bytes: leftoverBytes.backups,
    },
    {
      key: 'junk:legacy',
      label: copy.junk.legacy.label,
      hint: copy.junk.legacy.hint,
      files: legacy,
      bytes: leftoverBytes.legacy,
    },
    {
      key: 'junk:orphan-cues',
      label: copy.junk.orphanCues.label,
      hint: copy.junk.orphanCues.hint,
      files: orphanCues,
      bytes: leftoverBytes.orphanCues,
    },
    {
      key: 'junk:unknown',
      label: copy.junk.unknown.label,
      hint: copy.junk.unknown.hint,
      files: unknown,
      bytes: leftoverBytes.unknown,
    },
  ];

  const renderSession = (session: FeedSessionInfo, prefix: string) => {
    const key = prefix + ':' + session.date + '-' + session.topic;
    return (
      <SessionCard
        key={key}
        session={session}
        lang={lang}
        confirming={confirming === key}
        busy={busy}
        onConfirm={() => setConfirming(key)}
        onCancel={() => setConfirming(null)}
        onDelete={() => remove(session.files)}
      />
    );
  };

  return (
    <div>
      <p className="mb-4 break-all font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--bh-muted)]">
        {copy.outputDir}:{' '}
        <span className="normal-case tracking-normal text-[var(--bh-text)]">{report.outputDir}</span>
      </p>

      <div className="mb-6 border-l-2 border-l-vermilion bg-[var(--bh-surface-2)] px-4 py-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-vermilion">
          {copy.warningTitle}
        </p>
        <p className="mt-1 text-sm text-[var(--bh-text)]">{copy.warningBody}</p>
      </div>

      <dl className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t(lang, 'admin.sessions')} value={String(report.totals.sessions)} tone="neutral" />
        <Stat
          label={copy.incompleteRuns}
          value={String(report.totals.incomplete)}
          tone={report.totals.incomplete > 0 ? 'danger' : 'success'}
        />
        <Stat
          label={copy.junkFiles}
          value={String(report.totals.leftoverFiles)}
          tone={report.totals.leftoverFiles > 0 ? 'warn' : 'success'}
        />
        <Stat
          label={copy.reclaimable}
          value={formatBytes(incompleteBytes + report.totals.leftoverBytes)}
          tone="neutral"
        />
      </dl>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {copy.removeError}: {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mb-4 rounded-[3px] border border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-400 light:text-emerald-700"
        >
          {notice}
        </p>
      )}

      {sections.cleanBanner && (
        <p className="mb-10 rounded-[4px] border border-emerald-500/40 bg-emerald-500/5 px-4 py-8 text-center text-sm text-emerald-400 light:text-emerald-700">
          {copy.cleanBanner}
        </p>
      )}

      {sections.incomplete && (
        <section className="mb-10">
          <div className="mb-3 border-b border-[var(--bh-border)] pb-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">01</p>
            <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]">
              {t(lang, 'admin.incompleteTitle')}{' '}
              <span className="font-mono text-sm font-normal text-[var(--bh-muted)]">
                ({report.incomplete.length})
              </span>
            </h2>
            <p className="mt-1 text-xs text-[var(--bh-muted)]">{t(lang, 'admin.incompleteHint')}</p>
          </div>
          <div className="space-y-2">
            {report.incomplete.map((session) => renderSession(session, 'incomplete'))}
          </div>
        </section>
      )}

      {sections.junk && (
        <section className="mb-10">
          <div className="mb-3 border-b border-[var(--bh-border)] pb-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">02</p>
            <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]">
              {t(lang, 'admin.junkTitle')}
            </h2>
            <p className="mt-1 text-xs text-[var(--bh-muted)]">{t(lang, 'admin.junkHint')}</p>
          </div>
          <div className="divide-y divide-[var(--bh-border)] overflow-hidden rounded-[4px] border border-[var(--bh-border)] bg-[var(--bh-surface)]">
            {junkRows.map((row) =>
              // Rows with nothing to delete stay hidden: only real junk needs a button.
              row.files.length > 0 && (
                <JunkRow
                  key={row.key}
                  label={row.label}
                  hint={row.hint}
                  files={row.files}
                  bytes={row.bytes}
                  lang={lang}
                  confirming={confirming === row.key}
                  busy={busy}
                  onConfirm={() => setConfirming(row.key)}
                  onCancel={() => setConfirming(null)}
                  onDelete={() => remove(row.files)}
                />
              ),
            )}
          </div>
        </section>
      )}

      {/* The inventory is always rendered: it is the only place to review and
          delete any session, so it must survive a fully clean feed. */}
      {sections.inventory && (
        <section>
          <div className="mb-3 flex flex-col gap-3 border-b border-[var(--bh-border)] pb-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">03</p>
              <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]">
                {t(lang, 'admin.inventoryTitle')}{' '}
                <span className="font-mono text-sm font-normal text-[var(--bh-muted)]">
                  ({report.totals.sessions})
                </span>
              </h2>
              <p className="mt-1 max-w-xl text-xs text-[var(--bh-muted)]">
                {t(lang, 'admin.inventoryHint')}
              </p>
            </div>
            <label className="flex w-full flex-col gap-1 sm:w-64">
              <span className="sr-only">{copy.filterLabel}</span>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={copy.filterPlaceholder}
                aria-label={copy.filterLabel}
                className="min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:py-1.5 sm:text-sm"
              />
            </label>
          </div>
          <p className="mb-3 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)]">
            {query.trim()
              ? fill(copy.matchInfo, {
                  shown: visibleSessions.length,
                  total: allSessions.length,
                }) + ' '
              : ''}
            {sessionPage.items.length > 0 &&
              fill(copy.showing, {
                from: sessionPage.from,
                to: sessionPage.to,
                total: sessionPage.total,
              })}
          </p>
          {visibleSessions.length === 0 ? (
            <p className="rounded-[4px] border border-[var(--bh-border)] px-4 py-8 text-center text-sm text-[var(--bh-muted)]">
              {fill(copy.noMatch, { query: query.trim() })}
            </p>
          ) : (
            <>
              <div className="space-y-2">
                {sessionPage.items.map((session) => renderSession(session, 'all'))}
              </div>
              <Pagination
                page={sessionPage.page}
                totalPages={sessionPage.totalPages}
                onChange={setPage}
                lang={lang}
              />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'neutral' | 'danger' | 'warn' | 'success';
}) {
  const toneClass = {
    neutral: 'text-[var(--bh-text)]',
    danger: 'text-red-400 light:text-red-700',
    warn: 'text-amber-500 light:text-amber-700',
    success: 'text-emerald-400 light:text-emerald-700',
  }[tone];

  return (
    <div className="bh-card px-3 py-2.5">
      <dt className="font-mono text-[9px] uppercase tracking-[0.12em] text-[var(--bh-muted)]">
        {label}
      </dt>
      <dd className={'font-display text-xl font-semibold tabular-nums ' + toneClass}>{value}</dd>
    </div>
  );
}

function SessionCard({
  session,
  lang,
  confirming,
  busy,
  onConfirm,
  onCancel,
  onDelete,
}: {
  session: FeedSessionInfo;
  lang: BaseLanguage;
  confirming: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const copy = COPY[lang];
  return (
    <article
      className={
        session.complete
          ? 'bh-card p-4'
          : 'rounded-[4px] border border-[var(--bh-border)] border-l-2 border-l-red-500 bg-[var(--bh-surface)] p-4'
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] tabular-nums text-[var(--bh-muted)]">
              {session.date}
            </span>
            <span className="font-display text-base font-semibold tracking-tight text-[var(--bh-text)]">
              {session.topic}
            </span>
            {session.declaredByHermes && (
              <span className="bh-tag">{t(lang, 'admin.declaredByHermes')}</span>
            )}
            {session.issues.map((issue) => (
              <span
                key={issue}
                className={
                  CRITICAL_ISSUES.has(issue)
                    ? 'rounded-[2px] border border-red-500/50 bg-red-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-red-400 light:text-red-700'
                    : 'rounded-[2px] border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-amber-500 light:text-amber-700'
                }
              >
                {t(lang, ISSUE_LABEL_KEYS[issue])}
              </span>
            ))}
          </div>

          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)]">
            <span>
              {copy.files(session.files.length)} · {formatBytes(session.bytes)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{copy.audioParts(session.audioParts)}</span>
          </p>

          {session.siblingTopic && (
            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.05em] text-emerald-400 light:text-emerald-700">
              ↳ {t(lang, 'admin.sibling', { topic: session.siblingTopic })}
            </p>
          )}
          {!session.complete && !session.siblingTopic && (
            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.05em] text-amber-500 light:text-amber-700">
              ↳ {copy.noSibling}
            </p>
          )}

          <details className="mt-2">
            <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--bh-muted)] transition hover:text-vermilion">
              {copy.viewFiles(session.files.length)}
            </summary>
            <ul className="mt-1 space-y-0.5">
              {session.files.map((file) => (
                <li key={file} className="font-mono text-[10px] text-[var(--bh-muted)]">
                  {file}
                </li>
              ))}
            </ul>
          </details>
        </div>

        {!confirming && (
          <div className="shrink-0">
            <button type="button" onClick={onConfirm} disabled={busy} className={DANGER_GHOST}>
              {t(lang, 'common.delete')}
            </button>
          </div>
        )}
      </div>

      {confirming && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--bh-border)] pt-3">
          <span className="min-w-0 text-xs text-red-400 light:text-red-700">
            {t(lang, 'admin.confirmDelete', { count: session.files.length })}
          </span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={onDelete} disabled={busy} className={DANGER}>
              {copy.confirmYes}
            </button>
            <button type="button" onClick={onCancel} disabled={busy} className={SMALL}>
              {copy.accept}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function JunkRow({
  label,
  hint,
  files,
  bytes,
  lang,
  confirming,
  busy,
  onConfirm,
  onCancel,
  onDelete,
}: {
  label: string;
  hint: string;
  files: string[];
  bytes: number;
  lang: BaseLanguage;
  confirming: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const copy = COPY[lang];
  return (
    <>
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--bh-text)]">
              {label}
            </span>
            <span
              className={
                files.length > 0
                  ? 'rounded-[2px] border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-amber-500 light:text-amber-700'
                  : 'bh-tag'
              }
            >
              {copy.files(files.length)}
              {files.length > 0 && bytes > 0 && ' · ' + formatBytes(bytes)}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--bh-muted)]">{hint}</p>
        </div>

        {!confirming && (
          <div className="shrink-0">
            <button type="button" onClick={onConfirm} disabled={busy} className={SMALL}>
              {copy.deleteAll}
            </button>
          </div>
        )}
      </div>
      {confirming && (
        <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--bh-border)] pt-3">
          <span className="min-w-0 text-xs text-red-400 light:text-red-700">
            {t(lang, 'admin.confirmDelete', { count: files.length })}
          </span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={onDelete} disabled={busy} className={DANGER}>
              {copy.confirmYes}
            </button>
            <button type="button" onClick={onCancel} disabled={busy} className={SMALL}>
              {copy.accept}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
