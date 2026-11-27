/**
 * Admin dashboard for the hermes feed directory, mounted at `/admin` by
 * `src/pages/admin.astro` as a `client:load` island.
 *
 * Three blocks, all derived from the `FeedReport` produced by `analyzeFeed()`
 * in `src/lib/feedAdmin.ts` (which block renders is decided by
 * `adminSections(report)`):
 *
 * 1. Incomplete-runs triage — `report.incomplete`, one card per run with
 *    `IssueCode` badges and a pointer to the good session of its date.
 * 2. Bulk cleanup ("Basura acumulada") — the reclaimable leftovers in
 *    `report.leftovers` (`.ogg.bak` backups, legacy `-aN.ogg` parts, orphaned
 *    `.cues.json`, off-contract files), deleted per category.
 * 3. Session inventory — every session (`report.complete` +
 *    `report.incomplete` merged newest-first), filterable by date/topic and
 *    paginated via `paginate()` and `Pagination`; always rendered, even on a
 *    clean feed (`adminSections().inventory` is always true).
 *
 * The first report is computed server-side in `admin.astro`; afterwards the
 * island talks to `/api/admin/feed` (`src/pages/api/admin/feed.ts`): GET
 * re-runs `analyzeFeed()` to refresh, DELETE calls `deleteFeedFiles()` to
 * permanently unlink the selected files. Both operate on the directory
 * returned by `getOutputDir()` (`src/lib/config.ts`).
 */
import { useState, useCallback, useMemo, useEffect } from 'react';
import type { DeleteResult, FeedReport, FeedSessionInfo, IssueCode } from '../lib/feedAdmin';
import { adminSections } from '../lib/feedAdmin';
import { Pagination } from './Pagination';
import { paginate } from '../lib/pagination';

interface Props {
  initialReport: FeedReport;
}

const ISSUE_LABELS: Record<IssueCode, string> = {
  'no-text': 'sin texto',
  'missing-es': 'sin es.md',
  'missing-de': 'sin de.md',
  'no-audio': 'sin audio',
  'audio-without-cues': 'audio sin cues',
};

/** Issues that leave the session unusable in the reader, shown in red. */
const CRITICAL_ISSUES: ReadonlySet<IssueCode> = new Set(['no-text', 'no-audio']);

/** Sessions per page of the review inventory. Matches the feed list. */
const PAGE_SIZE = 10;

const ERROR_CLASS =
  'mb-4 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700';

/** Standing warning about the irreversible nature of the delete action. */
const WARNING_CLASS =
  'mb-6 rounded-lg border border-red-900/50 bg-red-900/20 px-4 py-3 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function FeedAdmin({ initialReport }: Props) {
  const [report, setReport] = useState<FeedReport>(initialReport);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const refresh = useCallback(async () => {
    const res = await fetch('/api/admin/feed');
    if (!res.ok) throw new Error(`no se pudo recargar el informe (${res.status})`);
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
        if (!res.ok) throw new Error(`el servidor respondió ${res.status}`);
        const result = (await res.json()) as DeleteResult;
        await refresh();
        setConfirming(null);
        const parts = [countLabel(result.deleted.length, 'archivo eliminado', 'archivos eliminados')];
        if (result.skipped.length > 0) {
          const reasons = [...new Set(result.skipped.map((s) => s.reason))].join(', ');
          parts.push(`${result.skipped.length} omitido(s): ${reasons}`);
        }
        setNotice(parts.join(' · '));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'no se pudo eliminar');
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const { backups, legacy, orphanCues, unknown } = report.leftovers;
  const { leftoverBytes } = report;
  const incompleteBytes = report.incomplete.reduce((total, s) => total + s.bytes, 0);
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
      (s) => s.date.includes(q) || s.topic.toLowerCase().includes(q),
    );
  }, [allSessions, query]);

  // Reset to page 1 whenever the filter changes.
  useEffect(() => {
    setPage(1);
  }, [query]);

  // `paginate` clamps, so a page left empty by a deletion falls back to the last one.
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
      label: 'Backups `.ogg.bak`',
      hint: 'Respaldo que deja el backfill de cues de hermes; el lector no los usa.',
      files: backups,
      bytes: leftoverBytes.backups,
    },
    {
      key: 'junk:legacy',
      label: 'Audio legacy `-aN.ogg`',
      hint: 'Nomenclatura antigua que el lector ignora por completo.',
      files: legacy,
      bytes: leftoverBytes.legacy,
    },
    {
      key: 'junk:orphan-cues',
      label: 'Cues huérfanos',
      hint: 'Sidecars `.cues.json` cuyo `.ogg` ya no existe.',
      files: orphanCues,
      bytes: leftoverBytes.orphanCues,
    },
    {
      key: 'junk:unknown',
      label: 'Archivos fuera de contrato',
      hint: 'No siguen el patrón `<fecha>-<topic>[-sufijo].<ext>`; el lector no los ve.',
      files: unknown,
      bytes: leftoverBytes.unknown,
    },
  ];

  const renderSession = (session: FeedSessionInfo, prefix: string) => {
    const key = `${prefix}:${session.date}-${session.topic}`;
    return (
      <SessionCard
        key={key}
        session={session}
        confirming={confirming === key}
        busy={busy}
        onConfirm={() => setConfirming(key)}
        onCancel={() => setConfirming(null)}
        onDelete={() => remove(session.files)}
      />
    );
  };

  return (
    <div className="mx-auto max-w-4xl">
      <p className="mb-4 text-xs text-zinc-500 light:text-zinc-400">
        Directorio del feed:{' '}
        <code className="text-zinc-400 light:text-zinc-600">{report.outputDir}</code>
      </p>

      <div className={WARNING_CLASS}>
        <strong className="font-semibold">El borrado es permanente.</strong> Los archivos se eliminan
        del disco con <code>unlink</code>; no hay papelera. Hermes solo los volverá a generar si el
        cron se ejecuta de nuevo para ese día.
      </div>

      <div className="mb-6 flex flex-wrap gap-3 text-sm">
        <Stat label="sesiones" value={String(report.totals.sessions)} tone="neutral" />
        <Stat
          label="runs incompletos"
          value={String(report.totals.incomplete)}
          tone={report.totals.incomplete > 0 ? 'danger' : 'success'}
        />
        <Stat
          label="archivos basura"
          value={String(report.totals.leftoverFiles)}
          tone={report.totals.leftoverFiles > 0 ? 'warn' : 'success'}
        />
        <Stat
          label="recuperables"
          value={formatBytes(incompleteBytes + report.totals.leftoverBytes)}
          tone="neutral"
        />
      </div>

      {error && <p className={ERROR_CLASS}>No se pudo eliminar: {error}</p>}
      {notice && (
        <p className="mb-4 rounded-md border border-emerald-900/50 bg-emerald-900/20 px-3 py-2 text-sm text-emerald-300 light:border-emerald-300 light:bg-emerald-50 light:text-emerald-700">
          {notice}
        </p>
      )}

      {sections.cleanBanner && (
        <p className="mb-10 rounded-xl border border-emerald-900/50 bg-emerald-900/10 px-4 py-8 text-center text-sm text-emerald-300 light:border-emerald-300 light:bg-emerald-50 light:text-emerald-700">
          El feed está limpio: no hay runs incompletos ni basura acumulada. Abajo tienes todas las
          sesiones, por si quieres borrar alguna.
        </p>
      )}

      {sections.incomplete && (
        <section className="mb-10">
          <h2 className="mb-3 text-lg font-semibold">
            Runs incompletos{' '}
            <span className="text-zinc-500 light:text-zinc-400">({report.incomplete.length})</span>
          </h2>
          <div className="space-y-3">
            {report.incomplete.map((s) => renderSession(s, 'incomplete'))}
          </div>
        </section>
      )}

      {sections.junk && (
        <section className="mb-10">
          <h2 className="mb-3 text-lg font-semibold">Basura acumulada</h2>
          <div className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 light:divide-zinc-200 light:border-zinc-200">
            {junkRows.map((row) =>
              // Rows with nothing to delete stay hidden: only real junk needs a button.
              row.files.length > 0 && (
                <JunkRow
                  key={row.key}
                  label={row.label}
                  hint={row.hint}
                  files={row.files}
                  bytes={row.bytes}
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
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-lg font-semibold">
              Todas las sesiones{' '}
              <span className="text-zinc-500 light:text-zinc-400">({report.totals.sessions})</span>
            </h2>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrar por fecha o topic…"
              aria-label="Filtrar sesiones"
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 sm:w-64 light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400"
            />
          </div>
          <p className="mb-3 text-xs text-zinc-500 light:text-zinc-400">
            Incluye las sesiones completas y las incompletas: los badges indican el estado de cada
            una.
            {query.trim() && ` ${visibleSessions.length} de ${allSessions.length} coinciden.`}
            {sessionPage.items.length > 0 &&
              ` Mostrando ${sessionPage.from}–${sessionPage.to} de ${sessionPage.total}.`}
          </p>
          {visibleSessions.length === 0 ? (
            <p className="rounded-xl border border-zinc-800 px-4 py-8 text-center text-sm text-zinc-500 light:border-zinc-200 light:text-zinc-400">
              Ninguna sesión coincide con «{query.trim()}».
            </p>
          ) : (
            <>
              <div className="space-y-3">
                {sessionPage.items.map((s) => renderSession(s, 'all'))}
              </div>
              <Pagination
                page={sessionPage.page}
                totalPages={sessionPage.totalPages}
                onChange={setPage}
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
    neutral: 'text-zinc-100 light:text-zinc-900',
    danger: 'text-red-400',
    warn: 'text-amber-400',
    success: 'text-emerald-400',
  }[tone];

  return (
    <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 light:border-zinc-200 light:bg-white">
      <span className={`text-lg font-bold ${toneClass}`}>{value}</span>
      <span className="ml-1 text-zinc-400 light:text-zinc-500">{label}</span>
    </span>
  );
}

function SessionCard({
  session,
  confirming,
  busy,
  onConfirm,
  onCancel,
  onDelete,
}: {
  session: FeedSessionInfo;
  confirming: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-zinc-400 light:text-zinc-500">{session.date}</span>
            <span className="font-semibold text-zinc-100 light:text-zinc-900">{session.topic}</span>
            {session.declaredByHermes && (
              <span className="rounded-full bg-indigo-900/40 px-2 py-0.5 text-xs font-medium text-indigo-300 light:bg-indigo-100 light:text-indigo-700">
                declarada por hermes
              </span>
            )}
            {session.issues.map((issue) => (
              <span
                key={issue}
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  CRITICAL_ISSUES.has(issue)
                    ? 'bg-red-900/40 text-red-300 light:bg-red-100 light:text-red-700'
                    : 'bg-amber-900/40 text-amber-300 light:bg-amber-100 light:text-amber-700'
                }`}
              >
                {ISSUE_LABELS[issue]}
              </span>
            ))}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500 light:text-zinc-400">
            <span>
              {countLabel(session.files.length, 'archivo', 'archivos')} · {formatBytes(session.bytes)}
            </span>
            <span>·</span>
            <span>{countLabel(session.audioParts, 'parte de audio', 'partes de audio')}</span>
          </div>

          {session.siblingTopic && (
            <p className="mt-2 text-xs text-emerald-400 light:text-emerald-600">
              ↳ El run bueno de este día es{' '}
              <span className="font-mono">{session.siblingTopic}</span>
            </p>
          )}
          {!session.complete && !session.siblingTopic && (
            <p className="mt-2 text-xs text-amber-400 light:text-amber-600">
              ↳ No hay ninguna sesión completa este día
            </p>
          )}

          <details className="mt-2">
            <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-300 light:text-zinc-400 light:hover:text-zinc-600">
              Ver archivos ({session.files.length})
            </summary>
            <ul className="mt-1 space-y-0.5">
              {session.files.map((file) => (
                <li key={file} className="font-mono text-xs text-zinc-500 light:text-zinc-400">
                  {file}
                </li>
              ))}
            </ul>
          </details>
        </div>

        <div className="shrink-0">
          {confirming ? (
            <div className="flex flex-col items-end gap-1">
              <span className="text-xs text-red-400">¿Borrar {session.files.length} archivos?</span>
              <div className="flex items-center gap-1">
                <button
                  onClick={onDelete}
                  disabled={busy}
                  className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  Sí, borrar
                </button>
                <button
                  onClick={onCancel}
                  disabled={busy}
                  className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
                >
                  No
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={onConfirm}
              disabled={busy}
              className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-red-600 hover:text-red-400 disabled:opacity-50 light:border-zinc-300 light:text-zinc-500"
            >
              Eliminar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function JunkRow({
  label,
  hint,
  files,
  bytes,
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
  confirming: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-zinc-200 light:text-zinc-800">{label}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              files.length > 0
                ? 'bg-amber-900/40 text-amber-300 light:bg-amber-100 light:text-amber-700'
                : 'bg-zinc-800 text-zinc-400 light:bg-zinc-100 light:text-zinc-500'
            }`}
          >
            {countLabel(files.length, 'archivo', 'archivos')}
            {files.length > 0 && bytes > 0 && ` · ${formatBytes(bytes)}`}
          </span>
        </div>
        <p className="mt-1 text-xs text-zinc-500 light:text-zinc-400">{hint}</p>
      </div>

      <div className="shrink-0">
        {confirming ? (
          <div className="flex items-center gap-1">
            <button
              onClick={onDelete}
              disabled={busy}
              className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              Sí, borrar {files.length}
            </button>
            <button
              onClick={onCancel}
              disabled={busy}
              className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
            >
              No
            </button>
          </div>
        ) : (
          <button
            onClick={onConfirm}
            disabled={busy}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-red-600 hover:text-red-400 disabled:opacity-50 light:border-zinc-300 light:text-zinc-500"
          >
            Eliminar todo
          </button>
        )}
      </div>
    </div>
  );
}
