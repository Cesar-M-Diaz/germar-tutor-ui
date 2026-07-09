## SM-2 Spaced-Repetition Practice Feature

Add an Anki-style practice mode. Saved vocabulary words become reviewable cards using the SM-2 algorithm (ease factor + growing intervals). A new `/practice` page presents due cards with a flip UI and 4-grade review buttons.

### Design decisions (from your answers)
- **Algorithm:** full SM-2 (ease factor, interval, repetitions, due dates)
- **Location:** dedicated `/practice` page, linked from home
- **Source:** all words globally (single deck)

---

### 1. Schema migration — `src/lib/database.ts`

`CREATE TABLE IF NOT EXISTS` won't add columns to the existing `vocab.db`, so add a `PRAGMA user_version`-gated migration. New columns (all nullable/defaulted so existing rows survive):

```
ease_factor    REAL NOT NULL DEFAULT 2.5
interval_days  INTEGER NOT NULL DEFAULT 0
repetitions    INTEGER NOT NULL DEFAULT 0
due_at         INTEGER            -- epoch ms; null = never reviewed / due now
last_reviewed  INTEGER
```

- Bump `SCHEMA_SQL` to include these columns (for fresh DBs).
- Add a `runMigrations(db)` step in `openDatabase` after `db.exec(SCHEMA_SQL)`: read `PRAGMA user_version`; if `0`, run `ALTER TABLE vocabulary ADD COLUMN ...` for each new column, then `PRAGMA user_version = 1`.
- Add a new index in `SCHEMA_SQL`: `CREATE INDEX IF NOT EXISTS idx_vocabulary_due ON vocabulary(due_at)`.

### 2. Types — `src/types/vocabulary.ts`

Extend `Vocabulary` with the 5 new fields:
- `ease_factor: number; interval_days: number; repetitions: number;` (required)
- `due_at: number | null; last_reviewed: number | null;` (nullable)

Add a new interface for review input:
```ts
export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy';
```

### 3. SM-2 logic — `src/lib/srs.ts` (new file)

A pure, unit-testable function:
```ts
export function applyReview(grade: ReviewGrade, prev: SrsState, now: number): SrsState
```
where `SrsState = { ease_factor, interval_days, repetitions, due_at, last_reviewed }`.

Implements standard SM-2: `again` resets repetitions to 0 and sets a short same-day due (10 min); `hard`/`good`/`easy` advance the interval using `ease_factor` (clamped ≥ 1.3) and the standard multiplier table. Returns the next `due_at` as `now + interval_days * DAY_MS`.

### 4. Vocabulary lib — `src/lib/vocabulary.ts`

Add two functions:
- `getWordById(db, id): Vocabulary | null` — single-row fetch.
- `getDueWords(db, now: number): Vocabulary[]` — `SELECT * WHERE due_at IS NULL OR due_at <= ? ORDER BY due_at ASC` (new + overdue first).
- `reviewWord(db, id, grade, now): Vocabulary | null` — load current state, run `applyReview`, write back the 5 columns, return the updated row.

### 5. API routes

- **`src/pages/api/vocabulary/due.ts`** (new) — `GET` returns `{ words: Vocabulary[] }` via `getDueWords(getDb(), Date.now())`.
- **`src/pages/api/vocabulary/[id].ts`** — add `POST` (or `PATCH`) handler that reads `{ grade }` from body, calls `reviewWord`, returns the updated word (200) or 404.

### 6. Practice UI

- **`src/pages/practice.astro`** (new) — renders `<Layout title="Practicar — German Learning Feed">` with `<PracticeDeck client:load />`.
- **`src/components/PracticeDeck.tsx`** (new island) — the flashcard flow:
  1. On mount, `GET /api/vocabulary/due` → fetch due cards.
  2. Shows a progress indicator (`3 / 12`).
  3. **Card front:** German word (`word`), source session.
  4. **Flip** (click "Mostrar respuesta"): reveals `translation` + `ai_note` (rendered via existing `Markdown` component) + `context`.
  5. **4 review buttons:** `De nuevo` / `Difícil` / `Bien` / `Fácil` (Again/Hard/Good/Easy) — each `POST /api/vocabulary/{id}` with `{ grade }`, then advances to the next card.
  6. Empty state ("No hay palabras para repasar 🎉") + "Volver al inicio" link.
- Dark-first styling with `light:` overrides (matching existing convention).
- **`src/pages/index.astro`** — add a prominent "Practicar" button/link in the header next to the title that links to `/practice`.

### 7. Tests (mirroring existing patterns)

- **`tests/lib/srs.test.ts`** — pure unit tests of `applyReview`: fresh card (reps=0) Good → 1 day; reps=1 Good → ~6 days; Again resets reps to 0 and due to ~10 min; ease floor 1.3; intervals grow multiplicatively. No DB needed.
- **`tests/lib/vocabulary.test.ts`** — extend with `getDueWords` (new words have `due_at` null → due now) and `reviewWord` (updates columns, advances due_at). Use existing `openDatabase(':memory:')` / `db.close()` pattern.
- **`tests/lib/database.test.ts`** — extend `PRAGMA table_info` assertion to include the 5 new columns + assert `PRAGMA user_version` becomes `1` after open; test that opening an "old-shape" DB (created with the pre-migration schema) gets the columns added.
- **`tests/api/vocabulary.test.ts`** — add cases for `GET /api/vocabulary/due` and the review `POST`.

### 8. Verification & commit
- `npx astro check` → 0 errors/warnings/hints.
- `npm test` → all green (existing 46 + new tests).
- Single commit: `feat: add SM-2 spaced-repetition practice mode`.

### Files touched
- **New:** `src/lib/srs.ts`, `src/pages/api/vocabulary/due.ts`, `src/pages/practice.astro`, `src/components/PracticeDeck.tsx`, `tests/lib/srs.test.ts`
- **Modified:** `src/lib/database.ts`, `src/lib/vocabulary.ts`, `src/types/vocabulary.ts`, `src/pages/api/vocabulary/[id].ts`, `src/pages/index.astro`, `tests/lib/database.test.ts`, `tests/lib/vocabulary.test.ts`, `tests/api/vocabulary.test.ts`