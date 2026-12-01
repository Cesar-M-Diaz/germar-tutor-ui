# Highlighting + AI Tutor Implementation Plan (Phase 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add text highlighting with save/translate/grammar popover and an AI chatbot drawer with multi-provider model selection to the bilingual reader.

**Architecture:** SQLite (`better-sqlite3`) for vocabulary storage. Vercel AI SDK (`@ai-sdk/openai-compatible`) for multi-provider chat with streaming. New React island `StudySession` wraps the modified `BilingualReader`, a `SelectionPopover`, and a `StudyDrawer` (chat + vocab tabs). All API keys stay server-side; the client only receives provider names and model lists.

**Tech Stack:** Astro 6 SSR, React 19 islands, better-sqlite3, Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`, `@ai-sdk/react`), uuid, Vitest.

**Spec:** `docs/superpowers/specs/2026-06-14-highlighting-and-ai-tutor-design.md`

---

## File Structure

### New files

| File | Responsibility |
|------|---------------|
| `src/types/vocabulary.ts` | `Vocabulary` and `NewVocabulary` types |
| `src/types/provider.ts` | `ProviderConfig`, `ProvidersConfigFile`, `ModelInfo` types |
| `src/lib/database.ts` | SQLite connection singleton + schema init |
| `src/lib/vocabulary.ts` | CRUD operations for vocabulary table |
| `src/lib/providers.ts` | Load config, filter available providers, fetch models, create AI model |
| `src/lib/chat.ts` | System prompt builder |
| `src/pages/api/vocabulary/index.ts` | GET (list) + POST (create) |
| `src/pages/api/vocabulary/[id].ts` | DELETE |
| `src/pages/api/providers/index.ts` | GET available providers |
| `src/pages/api/providers/[providerId]/models.ts` | GET models (proxied + cached) |
| `src/pages/api/chat.ts` | POST streaming chat |
| `src/components/StudySession.tsx` | Parent island — shared state |
| `src/components/SelectionPopover.tsx` | Floating action menu on selection |
| `src/components/ModelSelector.tsx` | Searchable model combobox |
| `src/components/StudyDrawer.tsx` | Side drawer (chat + vocab tabs) |
| `providers.config.json` | Provider connection config (no secrets) |
| `tests/lib/database.test.ts` | Database schema tests |
| `tests/lib/vocabulary.test.ts` | Vocabulary CRUD tests |
| `tests/api/vocabulary.test.ts` | Vocabulary API tests |
| `tests/api/providers.test.ts` | Providers + models API tests |
| `tests/api/chat.test.ts` | Chat API tests |

### Modified files

| File | Change |
|------|--------|
| `src/lib/config.ts` | Add `getDataDir()` helper |
| `src/components/BilingualReader.tsx` | Add `onSelect` callback + selection listeners |
| `src/pages/session/[date]/[topic].astro` | Replace `BilingualReader` with `StudySession`, pass session metadata |
| `.env.example` | Document new env vars |

---

## Task 1: Install dependencies + config files

**Files:**
- Create: `providers.config.json`
- Create: `.env.example`
- Modify: `src/lib/config.ts`
- Modify: `package.json` (via npm install)

- [ ] **Step 1: Install npm packages**

Run:
```bash
npm install better-sqlite3 ai @ai-sdk/openai-compatible @ai-sdk/react uuid
npm install -D @types/better-sqlite3 @types/uuid
```

Expected: packages added to `dependencies` and `devDependencies` in `package.json`.

- [ ] **Step 2: Add `getDataDir` to config.ts**

Add to `src/lib/config.ts`:

```typescript
export function getDataDir(): string {
  const defaultDir = path.join(process.env.HOME ?? '/tmp', '.germar-tutor', 'data');
  return process.env.DATA_DIR ?? defaultDir;
}
```

- [ ] **Step 3: Create `providers.config.json`**

Create `providers.config.json` in project root:

```json
{
  "providers": [
    {
      "id": "opencode-go",
      "name": "OpenCode Go",
      "baseURL": "http://localhost:<PORT>/v1",
      "apiKeyEnv": "OPENCODE_GO_API_KEY"
    },
    {
      "id": "kimi",
      "name": "Kimi (Moonshot)",
      "baseURL": "https://api.moonshot.cn/v1",
      "apiKeyEnv": "KIMI_API_KEY"
    },
    {
      "id": "openrouter",
      "name": "OpenRouter",
      "baseURL": "https://openrouter.ai/api/v1",
      "apiKeyEnv": "OPENROUTER_API_KEY"
    },
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "baseURL": "https://api.deepseek.com/v1",
      "apiKeyEnv": "DEEPSEEK_API_KEY"
    },
    {
      "id": "glm",
      "name": "GLM (Zhipu)",
      "baseURL": "https://open.bigmodel.cn/api/paas/v4",
      "apiKeyEnv": "GLM_API_KEY"
    },
    {
      "id": "lmstudio",
      "name": "LM Studio (local)",
      "baseURL": "http://127.0.0.1:1234/v1",
      "apiKeyEnv": "LMSTUDIO_API_KEY"
    }
  ],
  "defaultProvider": "opencode-go"
}
```

- [ ] **Step 4: Create `.env.example`**

Create `.env.example`:

```
# Feed output directory (existing)
# FEED_OUTPUT_DIR=/home/cesardiaz/.hermes/cron/output/german-news-feed

# SQLite database directory (new)
# DATA_DIR=/home/cesardiaz/.germar-tutor/data

# AI provider API keys (new — set the ones you have)
OPENCODE_GO_API_KEY=
KIMI_API_KEY=
OPENROUTER_API_KEY=
DEEPSEEK_API_KEY=
GLM_API_KEY=
LMSTUDIO_API_KEY=lm-studio
```

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json providers.config.json .env.example src/lib/config.ts
git commit -m "chore: add dependencies and config for highlighting + AI tutor"
```

---

## Task 2: Vocabulary and Provider types

**Files:**
- Create: `src/types/vocabulary.ts`
- Create: `src/types/provider.ts`

- [ ] **Step 1: Create vocabulary types**

Create `src/types/vocabulary.ts`:

```typescript
export interface Vocabulary {
  id: string;
  word: string;
  translation: string | null;
  context: string | null;
  ai_note: string | null;
  session_date: string;
  session_topic: string;
  language: string;
  created_at: number;
}

export interface NewVocabulary {
  word: string;
  translation?: string;
  context?: string;
  ai_note?: string;
  session_date: string;
  session_topic: string;
  language?: string;
}
```

- [ ] **Step 2: Create provider types**

Create `src/types/provider.ts`:

```typescript
export interface ProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  apiKeyEnv: string;
}

export interface ProvidersConfigFile {
  providers: ProviderConfig[];
  defaultProvider: string;
}

export interface AvailableProvider {
  id: string;
  name: string;
}

export interface ModelInfo {
  id: string;
  name?: string;
}
```

- [ ] **Step 3: Commit**

```bash
git add src/types/vocabulary.ts src/types/provider.ts
git commit -m "feat: add vocabulary and provider types"
```

---

## Task 3: Database layer

**Files:**
- Create: `src/lib/database.ts`
- Test: `tests/lib/database.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/lib/database.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';

describe('openDatabase', () => {
  it('creates the vocabulary table with all columns', () => {
    const db = openDatabase(':memory:');
    const columns = db.prepare("PRAGMA table_info(vocabulary)").all() as { name: string }[];
    const columnNames = columns.map((c) => c.name);
    expect(columnNames).toEqual(
      expect.arrayContaining([
        'id', 'word', 'translation', 'context', 'ai_note',
        'session_date', 'session_topic', 'language', 'created_at',
      ]),
    );
    db.close();
  });

  it('creates indexes on session and created_at', () => {
    const db = openDatabase(':memory:');
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='vocabulary'").all() as { name: string }[];
    const indexNames = indexes.map((i) => i.name);
    expect(indexNames).toEqual(
      expect.arrayContaining(['idx_vocabulary_session', 'idx_vocabulary_created']),
    );
    db.close();
  });

  it('is idempotent — calling twice does not error', () => {
    const db = openDatabase(':memory:');
    expect(() => openDatabase(db.name)).not.toThrow();
    db.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/lib/database.test.ts`
Expected: FAIL — `Cannot find module '../../src/lib/database'`

- [ ] **Step 3: Write the implementation**

Create `src/lib/database.ts`:

```typescript
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './config';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vocabulary (
  id TEXT PRIMARY KEY,
  word TEXT NOT NULL,
  translation TEXT,
  context TEXT,
  ai_note TEXT,
  session_date TEXT NOT NULL,
  session_topic TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'de',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vocabulary_session
  ON vocabulary(session_date, session_topic);

CREATE INDEX IF NOT EXISTS idx_vocabulary_created
  ON vocabulary(created_at DESC);
`;

let _db: DatabaseType | null = null;

export function openDatabase(dbPath: string): DatabaseType {
  if (dbPath !== ':memory:' && !fs.existsSync(path.dirname(dbPath))) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.exec(SCHEMA_SQL);
  return db;
}

export function getDb(): DatabaseType {
  if (!_db) {
    _db = openDatabase(path.join(getDataDir(), 'vocab.db'));
  }
  return _db;
}

export function resetDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/lib/database.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add src/lib/database.ts tests/lib/database.test.ts
git commit -m "feat: add SQLite database layer with schema initialization"
```

---

## Task 4: Vocabulary CRUD library

**Files:**
- Create: `src/lib/vocabulary.ts`
- Test: `tests/lib/vocabulary.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/lib/vocabulary.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDatabase } from '../../src/lib/database';
import type { Database as DatabaseType } from 'better-sqlite3';
import { insertWord, getWordsBySession, getAllWords, deleteWord } from '../../src/lib/vocabulary';

describe('vocabulary CRUD', () => {
  let db: DatabaseType;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  describe('insertWord', () => {
    it('inserts a word and returns it with id and created_at', () => {
      const result = insertWord(db, {
        word: 'beschleunigte Rechenleistung',
        context: 'Die beschleunigte Rechenleistung ist wichtig.',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
      });
      expect(result.id).toBeTruthy();
      expect(result.word).toBe('beschleunigte Rechenleistung');
      expect(result.translation).toBeNull();
      expect(result.ai_note).toBeNull();
      expect(result.language).toBe('de');
      expect(result.created_at).toBeGreaterThan(0);
    });

    it('stores optional fields when provided', () => {
      const result = insertWord(db, {
        word: 'Haus',
        translation: 'casa',
        ai_note: 'Sustantivo neutro.',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
        language: 'de',
      });
      expect(result.translation).toBe('casa');
      expect(result.ai_note).toBe('Sustantivo neutro.');
    });
  });

  describe('getWordsBySession', () => {
    it('returns words for a specific session', () => {
      insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Auto', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' });

      const words = getWordsBySession(db, '2026-06-12', 'llm-hardware');
      expect(words).toHaveLength(2);
      expect(words.map((w) => w.word)).toEqual(expect.arrayContaining(['Haus', 'Auto']));
    });

    it('returns empty array for unknown session', () => {
      const words = getWordsBySession(db, '2099-01-01', 'nope');
      expect(words).toEqual([]);
    });

    it('orders by created_at descending', () => {
      const first = insertWord(db, { word: 'first', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const second = insertWord(db, { word: 'second', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const words = getWordsBySession(db, '2026-06-12', 'llm-hardware');
      expect(words[0].id).toBe(second.id);
      expect(words[1].id).toBe(first.id);
    });
  });

  describe('getAllWords', () => {
    it('returns all words across sessions', () => {
      insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' });
      expect(getAllWords(db)).toHaveLength(2);
    });
  });

  describe('deleteWord', () => {
    it('deletes a word and returns true', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const result = deleteWord(db, word.id);
      expect(result).toBe(true);
      expect(getWordsBySession(db, '2026-06-12', 'llm-hardware')).toHaveLength(0);
    });

    it('returns false for unknown id', () => {
      const result = deleteWord(db, 'nonexistent-id');
      expect(result).toBe(false);
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/vocabulary.test.ts`
Expected: FAIL — `Cannot find module '../../src/lib/vocabulary'`

- [ ] **Step 3: Write the implementation**

Create `src/lib/vocabulary.ts`:

```typescript
import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { Vocabulary, NewVocabulary } from '../types/vocabulary';

export function insertWord(db: DatabaseType, input: NewVocabulary): Vocabulary {
  const id = uuidv4();
  const created_at = Date.now();
  const language = input.language ?? 'de';

  db.prepare(`
    INSERT INTO vocabulary (id, word, translation, context, ai_note, session_date, session_topic, language, created_at)
    VALUES (@id, @word, @translation, @context, @ai_note, @session_date, @session_topic, @language, @created_at)
  `).run({
    id,
    word: input.word,
    translation: input.translation ?? null,
    context: input.context ?? null,
    ai_note: input.ai_note ?? null,
    session_date: input.session_date,
    session_topic: input.session_topic,
    language,
    created_at,
  });

  return {
    id,
    word: input.word,
    translation: input.translation ?? null,
    context: input.context ?? null,
    ai_note: input.ai_note ?? null,
    session_date: input.session_date,
    session_topic: input.session_topic,
    language,
    created_at,
  };
}

export function getWordsBySession(
  db: DatabaseType,
  session_date: string,
  session_topic: string,
): Vocabulary[] {
  return db.prepare(`
    SELECT * FROM vocabulary
    WHERE session_date = ? AND session_topic = ?
    ORDER BY created_at DESC
  `).all(session_date, session_topic) as Vocabulary[];
}

export function getAllWords(db: DatabaseType): Vocabulary[] {
  return db.prepare(`
    SELECT * FROM vocabulary ORDER BY created_at DESC
  `).all() as Vocabulary[];
}

export function deleteWord(db: DatabaseType, id: string): boolean {
  const result = db.prepare('DELETE FROM vocabulary WHERE id = ?').run(id);
  return result.changes > 0;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/lib/vocabulary.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add src/lib/vocabulary.ts tests/lib/vocabulary.test.ts
git commit -m "feat: add vocabulary CRUD library with tests"
```

---

## Task 5: Vocabulary API endpoints

**Files:**
- Create: `src/pages/api/vocabulary/index.ts`
- Create: `src/pages/api/vocabulary/[id].ts`
- Test: `tests/api/vocabulary.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/api/vocabulary.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GET as listGet, POST } from '../../src/pages/api/vocabulary/index';
import { DELETE } from '../../src/pages/api/vocabulary/[id]';
import { resetDb } from '../../src/lib/database';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-test-'));
  process.env.DATA_DIR = tempDir;
  resetDb();
});

afterEach(() => {
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('POST /api/vocabulary', () => {
  it('creates a word and returns 201', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({
          word: 'beschleunigte Rechenleistung',
          context: 'Die beschleunigte Rechenleistung ist wichtig.',
          session_date: '2026-06-12',
          session_topic: 'llm-hardware',
        }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.word).toBe('beschleunigte Rechenleistung');
    expect(body.id).toBeTruthy();
    expect(body.language).toBe('de');
  });

  it('returns 400 when word is missing', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    expect(response.status).toBe(400);
  });
});

describe('GET /api/vocabulary', () => {
  it('returns words filtered by session', async () => {
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await listGet({
      request: new Request('http://localhost/api/vocabulary?date=2026-06-12&topic=llm-hardware'),
      url: new URL('http://localhost/api/vocabulary?date=2026-06-12&topic=llm-hardware'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.words).toHaveLength(1);
    expect(body.words[0].word).toBe('Haus');
  });

  it('returns all words when no filters', async () => {
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await listGet({
      request: new Request('http://localhost/api/vocabulary'),
      url: new URL('http://localhost/api/vocabulary'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.words.length).toBeGreaterThanOrEqual(1);
  });
});

describe('DELETE /api/vocabulary/:id', () => {
  it('deletes a word and returns 204', async () => {
    const createRes = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    const created = await createRes.json();

    const response = await DELETE({
      request: new Request('http://localhost/api/vocabulary/' + created.id),
      params: { id: created.id },
    } as any);

    expect(response.status).toBe(204);
  });

  it('returns 404 for unknown id', async () => {
    const response = await DELETE({
      request: new Request('http://localhost/api/vocabulary/nope'),
      params: { id: 'nope' },
    } as any);

    expect(response.status).toBe(404);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/api/vocabulary.test.ts`
Expected: FAIL — `Cannot find module '../../src/pages/api/vocabulary/index'`

- [ ] **Step 3: Write the GET/POST endpoint**

Create `src/pages/api/vocabulary/index.ts`:

```typescript
import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { insertWord, getWordsBySession, getAllWords } from '../../../lib/vocabulary';

export const GET: APIRoute = async ({ url }) => {
  const db = getDb();
  const date = url.searchParams.get('date');
  const topic = url.searchParams.get('topic');

  const words = date && topic
    ? getWordsBySession(db, date, topic)
    : getAllWords(db);

  return new Response(JSON.stringify({ words }), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.word || !body.session_date || !body.session_topic) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: word, session_date, session_topic' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const db = getDb();
  const word = insertWord(db, body);

  return new Response(JSON.stringify(word), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
```

- [ ] **Step 4: Write the DELETE endpoint**

Create `src/pages/api/vocabulary/[id].ts`:

```typescript
import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { deleteWord } from '../../../lib/vocabulary';

export const DELETE: APIRoute = async ({ params }) => {
  const { id } = params;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Missing id' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const db = getDb();
  const deleted = deleteWord(db, id);

  if (!deleted) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(null, { status: 204 });
};
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/api/vocabulary.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 6: Commit**

```bash
git add src/pages/api/vocabulary/ tests/api/vocabulary.test.ts
git commit -m "feat: add vocabulary API endpoints (GET, POST, DELETE)"
```

---

## Task 6: Provider config + filtering library

**Files:**
- Create: `src/lib/providers.ts`
- Test: `tests/lib/providers.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/lib/providers.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadProvidersConfig, getAvailableProviders, getProviderConfig } from '../../src/lib/providers';

describe('loadProvidersConfig', () => {
  it('loads the config file with providers array', () => {
    const config = loadProvidersConfig();
    expect(config.providers.length).toBeGreaterThan(0);
    expect(config.defaultProvider).toBeTruthy();
  });

  it('each provider has id, name, baseURL, apiKeyEnv', () => {
    const config = loadProvidersConfig();
    for (const p of config.providers) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.baseURL).toBeTruthy();
      expect(p.apiKeyEnv).toBeTruthy();
    }
  });
});

describe('getAvailableProviders', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns only providers whose API key env var is set', () => {
    process.env.KIMI_API_KEY = 'test-key';
    delete process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const providers = getAvailableProviders();
    const ids = providers.map((p) => p.id);
    expect(ids).toContain('kimi');
    expect(ids).not.toContain('opencode-go');
  });

  it('returns empty array when no keys configured', () => {
    for (const key of ['OPENCODE_GO_API_KEY', 'KIMI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GLM_API_KEY', 'LMSTUDIO_API_KEY']) {
      delete process.env[key];
    }
    expect(getAvailableProviders()).toEqual([]);
  });

  it('does not expose API keys or base URLs', () => {
    process.env.KIMI_API_KEY = 'secret-key';
    const providers = getAvailableProviders();
    const json = JSON.stringify(providers);
    expect(json).not.toContain('secret-key');
    for (const p of providers) {
      expect(p).not.toHaveProperty('baseURL');
      expect(p).not.toHaveProperty('apiKeyEnv');
    }
  });
});

describe('getProviderConfig', () => {
  it('returns the full config for a known provider', () => {
    const config = getProviderConfig('kimi');
    expect(config).toBeTruthy();
    expect(config!.id).toBe('kimi');
    expect(config!.baseURL).toBeTruthy();
  });

  it('returns null for unknown provider', () => {
    expect(getProviderConfig('nonexistent')).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/providers.test.ts`
Expected: FAIL — `Cannot find module '../../src/lib/providers'`

- [ ] **Step 3: Write the implementation**

Create `src/lib/providers.ts`:

```typescript
import fs from 'node:fs';
import path from 'node:path';
import { createOpenAI } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { ProvidersConfigFile, ProviderConfig, AvailableProvider, ModelInfo } from '../types/provider';

const CONFIG_PATH = path.resolve(process.cwd(), 'providers.config.json');

let _config: ProvidersConfigFile | null = null;
const _modelCache = new Map<string, { data: ModelInfo[]; expires: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function loadProvidersConfig(): ProvidersConfigFile {
  if (_config) return _config;
  const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
  _config = JSON.parse(raw) as ProvidersConfigFile;
  return _config;
}

export function getAvailableProviders(): AvailableProvider[] {
  const config = loadProvidersConfig();
  return config.providers
    .filter((p) => {
      const key = process.env[p.apiKeyEnv];
      return key !== undefined && key !== '';
    })
    .map((p) => ({ id: p.id, name: p.name }));
}

export function getProviderConfig(providerId: string): ProviderConfig | null {
  const config = loadProvidersConfig();
  return config.providers.find((p) => p.id === providerId) ?? null;
}

export function getModel(providerId: string, modelId: string): LanguageModel {
  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = process.env[providerConfig.apiKeyEnv];
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured (missing ${providerConfig.apiKeyEnv})`);
  }
  const provider = createOpenAI({
    baseURL: providerConfig.baseURL,
    apiKey,
    name: providerConfig.name,
  });
  return provider(modelId);
}

export async function fetchProviderModels(providerId: string): Promise<ModelInfo[]> {
  const cacheKey = providerId;
  const cached = _modelCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return cached.data;
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = process.env[providerConfig.apiKeyEnv];
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured`);
  }

  const url = `${providerConfig.baseURL.replace(/\/$/, '')}/models`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch models from ${providerId}: ${response.status}`);
  }

  const data = await response.json();
  const models: ModelInfo[] = (data.data ?? []).map((m: { id: string; owned_by?: string }) => ({
    id: m.id,
    name: m.id,
  }));

  _modelCache.set(cacheKey, { data: models, expires: Date.now() + CACHE_TTL_MS });
  return models;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/lib/providers.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add src/lib/providers.ts tests/lib/providers.test.ts
git commit -m "feat: add provider config loading, filtering, and model creation"
```

---

## Task 7: Providers API endpoints

**Files:**
- Create: `src/pages/api/providers/index.ts`
- Create: `src/pages/api/providers/[providerId]/models.ts`
- Test: `tests/api/providers.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/api/providers.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GET as providersGet } from '../../src/pages/api/providers/index';
import { GET as modelsGet } from '../../src/pages/api/providers/[providerId]/models';

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
});

describe('GET /api/providers', () => {
  it('returns only providers with API keys set', async () => {
    process.env.KIMI_API_KEY = 'test-key';
    delete process.env.OPENCODE_GO_API_KEY;

    const response = await providersGet({
      request: new Request('http://localhost/api/providers'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    const ids = body.providers.map((p: { id: string }) => p.id);
    expect(ids).toContain('kimi');
    expect(ids).not.toContain('opencode-go');
  });

  it('returns empty list when no keys configured', async () => {
    for (const key of ['OPENCODE_GO_API_KEY', 'KIMI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GLM_API_KEY', 'LMSTUDIO_API_KEY']) {
      delete process.env[key];
    }

    const response = await providersGet({
      request: new Request('http://localhost/api/providers'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.providers).toEqual([]);
  });
});

describe('GET /api/providers/:providerId/models', () => {
  it('returns models from the provider', async () => {
    process.env.KIMI_API_KEY = 'test-key';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        data: [
          { id: 'moonshot-v1-8k' },
          { id: 'moonshot-v1-32k' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );

    const response = await modelsGet({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.models).toHaveLength(2);
    expect(body.models[0].id).toBe('moonshot-v1-8k');
  });

  it('returns 404 for unknown provider', async () => {
    const response = await modelsGet({
      request: new Request('http://localhost/api/providers/nonexistent/models'),
      params: { providerId: 'nonexistent' },
    } as any);

    expect(response.status).toBe(404);
  });

  it('returns 502 when provider endpoint fails', async () => {
    process.env.KIMI_API_KEY = 'test-key';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );

    const response = await modelsGet({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(502);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/api/providers.test.ts`
Expected: FAIL — `Cannot find module '../../src/pages/api/providers/index'`

- [ ] **Step 3: Write the providers list endpoint**

Create `src/pages/api/providers/index.ts`:

```typescript
import type { APIRoute } from 'astro';
import { getAvailableProviders } from '../../../lib/providers';

export const GET: APIRoute = async () => {
  const providers = getAvailableProviders();
  return new Response(JSON.stringify({ providers }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
```

- [ ] **Step 4: Write the models endpoint**

Create `src/pages/api/providers/[providerId]/models.ts`:

```typescript
import type { APIRoute } from 'astro';
import { getProviderConfig, fetchProviderModels } from '../../../../lib/providers';

export const GET: APIRoute = async ({ params }) => {
  const { providerId } = params;
  if (!providerId) {
    return new Response(JSON.stringify({ error: 'Missing providerId' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const config = getProviderConfig(providerId);
  if (!config) {
    return new Response(JSON.stringify({ error: 'Provider not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const apiKey = process.env[config.apiKeyEnv];
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Provider not configured' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const models = await fetchProviderModels(providerId);
    return new Response(JSON.stringify({ models }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return new Response(
      JSON.stringify({ error: message, fallback: true }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
};
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/api/providers.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 6: Commit**

```bash
git add src/pages/api/providers/ tests/api/providers.test.ts
git commit -m "feat: add providers and models API endpoints"
```

---

## Task 8: Chat library + API endpoint

**Files:**
- Create: `src/lib/chat.ts`
- Create: `src/pages/api/chat.ts`
- Test: `tests/api/chat.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/api/chat.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { buildSystemPrompt } from '../../src/lib/chat';

describe('buildSystemPrompt', () => {
  it('includes German and Spanish text in the prompt', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Die Katze schläft auf dem Sofa.',
      contentEs: 'El gato duerme en el sofá.',
    });

    expect(prompt).toContain('Die Katze schläft auf dem Sofa.');
    expect(prompt).toContain('El gato duerme en el sofá.');
  });

  it('instructs the tutor to respond in Spanish', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test text',
      contentEs: 'Texto de prueba',
    });

    expect(prompt.toLowerCase()).toContain('español');
  });

  it('instructs to decompose compound words', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test',
      contentEs: 'Prueba',
    });

    expect(prompt.toLowerCase()).toContain('compuesta');
  });

  it('handles null content gracefully', () => {
    const prompt = buildSystemPrompt({
      contentDe: null,
      contentEs: null,
    });

    expect(prompt).toBeTruthy();
    expect(prompt).toContain('no disponible');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/api/chat.test.ts`
Expected: FAIL — `Cannot find module '../../src/lib/chat'`

- [ ] **Step 3: Write the chat library**

Create `src/lib/chat.ts`:

```typescript
interface SessionContext {
  contentDe: string | null;
  contentEs: string | null;
}

export function buildSystemPrompt(context: SessionContext): string {
  const germanText = context.contentDe ?? '(texto no disponible)';
  const spanishText = context.contentEs ?? '(texto no disponible)';

  return `Eres un tutor de alemán para hispanohablantes. El usuario está leyendo el siguiente texto:

TEXTO EN ALEMÁN:
${germanText}

TRADUCCIÓN AL ESPAÑOL:
${spanishText}

Instrucciones:
- Responde siempre en español, a menos que el usuario escriba en alemán.
- Cuando traduzcas una palabra o frase, proporciona la traducción al español.
- Si la palabra es compuesta (Kompositum), descomponla en sus partes y explica cada una.
- Cuando expliques gramática, usa terminología clara con ejemplos.
- Mantén las explicaciones concisas y enfocadas.
- Si el usuario destacó una frase, concéntrate en esa frase específica.`;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/api/chat.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Write the chat API endpoint**

Create `src/pages/api/chat.ts`:

```typescript
import type { APIRoute } from 'astro';
import { streamText } from 'ai';
import { loadSession } from '../../lib/sessions';
import { getOutputDir } from '../../lib/config';
import { getModel, getProviderConfig } from '../../lib/providers';
import { buildSystemPrompt } from '../../lib/chat';

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { messages, providerId, modelId, sessionDate, sessionTopic } = body;

  if (!messages || !providerId || !modelId || !sessionDate || !sessionTopic) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: messages, providerId, modelId, sessionDate, sessionTopic' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    return new Response(JSON.stringify({ error: `Unknown provider: ${providerId}` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = loadSession(getOutputDir(), sessionDate, sessionTopic);
  const systemPrompt = buildSystemPrompt({
    contentDe: session?.contentDe ?? null,
    contentEs: session?.contentEs ?? null,
  });

  let model;
  try {
    model = getModel(providerId, modelId);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const result = streamText({
    model,
    system: systemPrompt,
    messages,
  });

  return result.toDataStreamResponse();
};
```

- [ ] **Step 6: Run all tests to verify nothing broke**

Run: `npx vitest run`
Expected: ALL PASS

- [ ] **Step 7: Commit**

```bash
git add src/lib/chat.ts src/pages/api/chat.ts tests/api/chat.test.ts
git commit -m "feat: add chat library with system prompt and streaming API endpoint"
```

---

## Task 9: SelectionPopover component

**Files:**
- Create: `src/components/SelectionPopover.tsx`

No automated tests — this is a presentational React component. Verified manually in Task 14.

- [ ] **Step 1: Write the component**

Create `src/components/SelectionPopover.tsx`:

```tsx
import { useEffect, useRef, useState } from 'react';

export interface SelectionData {
  text: string;
  rect: DOMRect;
  language: 'de' | 'es';
}

interface Props {
  selection: SelectionData;
  onSave: (selection: SelectionData) => void;
  onTranslate: (selection: SelectionData) => void;
  onGrammar: (selection: SelectionData) => void;
  onDismiss: () => void;
}

export function SelectionPopover({ selection, onSave, onTranslate, onGrammar, onDismiss }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  useEffect(() => {
    const popoverHeight = 44;
    const margin = 8;
    const rect = selection.rect;

    let top = rect.top - popoverHeight - margin;
    if (top < window.scrollY + margin) {
      top = rect.bottom + margin;
    }

    const left = Math.max(
      window.scrollX + margin,
      Math.min(
        rect.left + rect.width / 2 - 100,
        window.scrollX + window.innerWidth - 220,
      ),
    );

    setPosition({ top, left });
  }, [selection]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [onDismiss]);

  return (
    <div
      ref={ref}
      className="fixed z-50 flex gap-1 rounded-lg border border-zinc-700 bg-zinc-900 p-1 shadow-xl light:border-zinc-300 light:bg-white"
      style={{ top: `${position.top}px`, left: `${position.left}px` }}
    >
      <button
        onClick={() => onSave(selection)}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Guardar
      </button>
      <button
        onClick={() => onTranslate(selection)}
        className="rounded-md bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-600"
      >
        Traducir
      </button>
      <button
        onClick={() => onGrammar(selection)}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Gramática
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/SelectionPopover.tsx
git commit -m "feat: add SelectionPopover component with positioning logic"
```

---

## Task 10: ModelSelector combobox component

**Files:**
- Create: `src/components/ModelSelector.tsx`

No automated tests — presentational component with fetch logic. Verified manually in Task 14.

- [ ] **Step 1: Write the component**

Create `src/components/ModelSelector.tsx`:

```tsx
import { useState, useEffect, useRef } from 'react';

interface AvailableProvider {
  id: string;
  name: string;
}

interface ModelInfo {
  id: string;
  name?: string;
}

interface Props {
  activeProvider: string;
  activeModel: string;
  onSelect: (providerId: string, modelId: string) => void;
}

export function ModelSelector({ activeProvider, activeModel, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<AvailableProvider[]>([]);
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [manualModelId, setManualModelId] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/providers')
      .then((r) => r.json())
      .then((data) => setProviders(data.providers ?? []))
      .catch(() => setProviders([]));
  }, []);

  useEffect(() => {
    const providerIds = providers.map((p) => p.id);
    const unloaded = providerIds.filter((id) => !(id in models));
    if (unloaded.length === 0) return;

    setLoading(true);
    Promise.all(
      unloaded.map((id) =>
        fetch(`/api/providers/${id}/models`)
          .then((r) => r.json())
          .then((data) => [id, data.models ?? []] as [string, ModelInfo[]])
          .catch(() => [id, []] as [string, ModelInfo[]]),
      ),
    ).then((results) => {
      setModels((prev) => {
        const next = { ...prev };
        for (const [id, list] of results) {
          next[id] = list;
        }
        return next;
      });
      setLoading(false);
    });
  }, [providers]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredProviders = providers.filter((p) => {
    if (!search) return true;
    const providerMatch = p.name.toLowerCase().includes(search.toLowerCase());
    const modelMatch = (models[p.id] ?? []).some((m) =>
      m.id.toLowerCase().includes(search.toLowerCase()),
    );
    return providerMatch || modelMatch;
  });

  const handleManualSubmit = () => {
    if (manualModelId.trim()) {
      onSelect(activeProvider, manualModelId.trim());
      setManualMode(false);
      setManualModelId('');
      setOpen(false);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="w-full rounded-md border border-zinc-700 bg-zinc-800 px-3 py-2 text-left text-sm text-zinc-200 hover:border-zinc-600 light:border-zinc-300 light:bg-white light:text-zinc-800"
      >
        {activeModel || 'Seleccionar modelo...'}
      </button>

      {open && (
        <div className="absolute bottom-full mb-2 max-h-80 w-full overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl light:border-zinc-300 light:bg-white">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar modelo..."
            className="w-full border-b border-zinc-700 bg-transparent px-3 py-2 text-sm text-zinc-200 outline-none placeholder:text-zinc-500 light:border-zinc-300 light:text-zinc-800"
            autoFocus
          />
          <div className="max-h-64 overflow-y-auto">
            {loading && (
              <div className="px-3 py-4 text-center text-sm text-zinc-500">Cargando modelos...</div>
            )}
            {!loading && filteredProviders.length === 0 && (
              <div className="px-3 py-4 text-center text-sm text-zinc-500">
                No hay modelos disponibles.
              </div>
            )}
            {!loading &&
              filteredProviders.map((provider) => {
                const providerModels = (models[provider.id] ?? []).filter((m) =>
                  !search ? true : m.id.toLowerCase().includes(search.toLowerCase()),
                );
                if (search && providerModels.length === 0 && !provider.name.toLowerCase().includes(search.toLowerCase())) {
                  return null;
                }
                return (
                  <div key={provider.id}>
                    <div className="bg-zinc-800 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-indigo-400 light:bg-zinc-100">
                      {provider.name}
                    </div>
                    {(providerModels.length > 0 ? providerModels : models[provider.id] ?? []).map((model) => (
                      <button
                        key={model.id}
                        onClick={() => {
                          onSelect(provider.id, model.id);
                          setOpen(false);
                          setSearch('');
                        }}
                        className={`flex w-full items-center justify-between px-3 py-2 text-sm hover:bg-zinc-800 light:hover:bg-zinc-100 ${
                          provider.id === activeProvider && model.id === activeModel
                            ? 'bg-zinc-800 text-indigo-400 light:bg-zinc-100'
                            : 'text-zinc-300 light:text-zinc-700'
                        }`}
                      >
                        <span>{model.name ?? model.id}</span>
                        {provider.id === activeProvider && model.id === activeModel && (
                          <span className="text-indigo-400">✓</span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })}
          </div>
          <div className="border-t border-zinc-700 p-2 light:border-zinc-300">
            {manualMode ? (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualModelId}
                  onChange={(e) => setManualModelId(e.target.value)}
                  placeholder="model-id"
                  className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-sm text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-800"
                  onKeyDown={(e) => e.key === 'Enter' && handleManualSubmit()}
                />
                <button
                  onClick={handleManualSubmit}
                  className="rounded bg-indigo-500 px-3 py-1 text-sm text-white hover:bg-indigo-600"
                >
                  OK
                </button>
              </div>
            ) : (
              <button
                onClick={() => setManualMode(true)}
                className="text-xs text-zinc-500 hover:text-zinc-300 light:hover:text-zinc-700"
              >
                Escribir model ID manualmente
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/ModelSelector.tsx
git commit -m "feat: add ModelSelector searchable combobox component"
```

---

## Task 11: StudyDrawer component

**Files:**
- Create: `src/components/StudyDrawer.tsx`

No automated tests — complex React component with hooks and API integration. Verified manually in Task 14.

- [ ] **Step 1: Write the component**

Create `src/components/StudyDrawer.tsx`:

```tsx
import { useState, useEffect, useCallback } from 'react';
import { useChat } from '@ai-sdk/react';
import { ModelSelector } from './ModelSelector';

export interface DrawerSeed {
  text: string;
  mode: 'translate' | 'grammar';
  rect: DOMRect;
}

interface VocabWord {
  id: string;
  word: string;
  translation: string | null;
  context: string | null;
  ai_note: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  sessionDate: string;
  sessionTopic: string;
  seed: DrawerSeed | null;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
}

export function StudyDrawer({
  open,
  onClose,
  sessionDate,
  sessionTopic,
  seed,
  activeProvider,
  activeModel,
  onProviderModelChange,
}: Props) {
  const [tab, setTab] = useState<'chat' | 'vocab'>('chat');
  const [vocab, setVocab] = useState<VocabWord[]>([]);
  const [saveTarget, setSaveTarget] = useState<{ text: string; mode: string } | null>(null);

  const { messages, input, handleSubmit, handleInputChange, append } = useChat({
    api: '/api/chat',
    body: {
      providerId: activeProvider,
      modelId: activeModel,
      sessionDate,
      sessionTopic,
    },
  });

  const loadVocab = useCallback(async () => {
    const res = await fetch(`/api/vocabulary?date=${sessionDate}&topic=${sessionTopic}`);
    const data = await res.json();
    setVocab(data.words ?? []);
  }, [sessionDate, sessionTopic]);

  useEffect(() => {
    if (open && tab === 'vocab') loadVocab();
  }, [open, tab, loadVocab]);

  useEffect(() => {
    if (seed) {
      setTab('chat');
      const prompt =
        seed.mode === 'translate'
          ? `Traduce esta frase/palabra del alemán: "${seed.text}"`
          : `Explica la gramática de esta frase/palabra del alemán: "${seed.text}"`;
      setSaveTarget({ text: seed.text, mode: seed.mode });
      append({ role: 'user', content: prompt });
    }
  }, [seed, append]);

  const handleSaveFromChat = async (aiResponse: string) => {
    if (!saveTarget) return;
    await fetch('/api/vocabulary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        word: saveTarget.text,
        ai_note: aiResponse,
        session_date: sessionDate,
        session_topic: sessionTopic,
      }),
    });
    setSaveTarget(null);
    loadVocab();
  };

  const handleDeleteVocab = async (id: string) => {
    await fetch(`/api/vocabulary/${id}`, { method: 'DELETE' });
    loadVocab();
  };

  if (!open) return null;

  const lastAiMessage = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/30"
        onClick={onClose}
      />
      <aside className="fixed right-0 top-0 z-50 flex h-full w-[420px] max-w-full flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl light:border-zinc-200 light:bg-white">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3 light:border-zinc-200">
          <div className="flex gap-1">
            <button
              onClick={() => setTab('chat')}
              className={`rounded-md px-3 py-1.5 text-sm ${
                tab === 'chat'
                  ? 'bg-zinc-800 text-zinc-100 light:bg-zinc-100 light:text-zinc-900'
                  : 'text-zinc-500'
              }`}
            >
              Chat IA
            </button>
            <button
              onClick={() => setTab('vocab')}
              className={`rounded-md px-3 py-1.5 text-sm ${
                tab === 'vocab'
                  ? 'bg-zinc-800 text-zinc-100 light:bg-zinc-100 light:text-zinc-900'
                  : 'text-zinc-500'
              }`}
            >
              Palabras ({vocab.length})
            </button>
          </div>
          <button
            onClick={onClose}
            className="text-lg text-zinc-500 hover:text-zinc-300 light:hover:text-zinc-700"
          >
            ✕
          </button>
        </div>

        {tab === 'chat' && (
          <>
            <div className="border-b border-zinc-800 px-4 py-2 light:border-zinc-200">
              <ModelSelector
                activeProvider={activeProvider}
                activeModel={activeModel}
                onSelect={onProviderModelChange}
              />
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {messages.length === 0 && (
                <p className="text-sm text-zinc-500">
                  Selecciona texto en el lector y pulsa Traducir o Gramática, o escribe una pregunta.
                </p>
              )}
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`mb-4 ${m.role === 'user' ? 'text-zinc-400' : ''}`}
                >
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                    {m.role === 'user' ? 'Tú' : 'IA'}
                  </div>
                  {m.role === 'user' ? (
                    <div className="inline-block rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-200 light:bg-zinc-100 light:text-zinc-800">
                      {m.content}
                    </div>
                  ) : (
                    <div className="prose prose-invert max-w-none text-sm light:prose">
                      {m.content}
                    </div>
                  )}
                </div>
              ))}
              {saveTarget && lastAiMessage && lastAiMessage.content && (
                <button
                  onClick={() => handleSaveFromChat(lastAiMessage.content)}
                  className="mb-4 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700"
                >
                  Guardar palabra
                </button>
              )}
            </div>

            <form
              onSubmit={handleSubmit}
              className="flex gap-2 border-t border-zinc-800 px-5 py-3 light:border-zinc-200"
            >
              <input
                value={input}
                onChange={handleInputChange}
                placeholder="Pregunta algo sobre el texto..."
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 placeholder:text-zinc-600 light:border-zinc-300 light:bg-white light:text-zinc-800"
              />
              <button
                type="submit"
                className="rounded-lg bg-indigo-500 px-4 py-2 text-sm text-white hover:bg-indigo-600"
              >
                Enviar
              </button>
            </form>
          </>
        )}

        {tab === 'vocab' && (
          <div className="flex-1 overflow-y-auto px-5 py-4">
            {vocab.length === 0 ? (
              <p className="text-sm text-zinc-500">
                No hay palabras guardadas para esta sesión todavía.
              </p>
            ) : (
              vocab.map((w) => (
                <div
                  key={w.id}
                  className="flex items-start justify-between border-b border-zinc-900 py-3 light:border-zinc-100"
                >
                  <div className="flex-1">
                    <div className="font-semibold text-indigo-400">{w.word}</div>
                    {w.translation && (
                      <div className="text-sm text-zinc-400">{w.translation}</div>
                    )}
                    {w.context && (
                      <div className="mt-1 text-xs italic text-zinc-600">{w.context}</div>
                    )}
                  </div>
                  <button
                    onClick={() => handleDeleteVocab(w.id)}
                    className="ml-2 text-sm text-zinc-600 hover:text-red-400"
                  >
                    Eliminar
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </aside>
    </>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/StudyDrawer.tsx
git commit -m "feat: add StudyDrawer component with chat and vocabulary tabs"
```

---

## Task 12: StudySession parent component

**Files:**
- Create: `src/components/StudySession.tsx`

- [ ] **Step 1: Write the component**

Create `src/components/StudySession.tsx`:

```tsx
import { useState, useCallback, useEffect } from 'react';
import { BilingualReader } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';
import { StudyDrawer, type DrawerSeed } from './StudyDrawer';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function StudySession({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  const [selection, setSelection] = useState<SelectionData | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('');

  useEffect(() => {
    const saved = localStorage.getItem('germar-active-model');
    if (saved) {
      const colonIdx = saved.indexOf(':');
      if (colonIdx > 0) {
        setActiveProvider(saved.slice(0, colonIdx));
        setActiveModel(saved.slice(colonIdx + 1));
      }
    }
  }, []);

  const handleSelect = useCallback((sel: SelectionData | null) => {
    setSelection(sel);
  }, []);

  const handleSave = useCallback(async (sel: SelectionData) => {
    await fetch('/api/vocabulary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        word: sel.text,
        session_date: sessionDate,
        session_topic: sessionTopic,
      }),
    });
    setSelection(null);
  }, [sessionDate, sessionTopic]);

  const handleTranslate = useCallback((sel: SelectionData) => {
    setSeed({ text: sel.text, mode: 'translate', rect: sel.rect });
    setDrawerOpen(true);
    setSelection(null);
  }, []);

  const handleGrammar = useCallback((sel: SelectionData) => {
    setSeed({ text: sel.text, mode: 'grammar', rect: sel.rect });
    setDrawerOpen(true);
    setSelection(null);
  }, []);

  const handleProviderModelChange = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  return (
    <>
      <BilingualReader
        htmlEs={htmlEs}
        htmlDe={htmlDe}
        onSelect={handleSelect}
      />
      {selection && (
        <SelectionPopover
          selection={selection}
          onSave={handleSave}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
          onDismiss={() => setSelection(null)}
        />
      )}
      <StudyDrawer
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSeed(null);
        }}
        sessionDate={sessionDate}
        sessionTopic={sessionTopic}
        seed={seed}
        activeProvider={activeProvider}
        activeModel={activeModel}
        onProviderModelChange={handleProviderModelChange}
      />
    </>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/StudySession.tsx
git commit -m "feat: add StudySession parent component wiring all islands together"
```

---

## Task 13: Modify BilingualReader for selection detection

**Files:**
- Modify: `src/components/BilingualReader.tsx`

- [ ] **Step 1: Add onSelect prop and selection listeners**

Replace the contents of `src/components/BilingualReader.tsx` with:

```tsx
import { useState, useRef, useEffect } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  onSelect?: (selection: { text: string; rect: DOMRect; language: 'de' | 'es' } | null) => void;
}

type Mode = 'bilingual' | 'de' | 'es';

const MODES: { key: Mode; label: string }[] = [
  { key: 'bilingual', label: 'Bilingue' },
  { key: 'de', label: 'Solo aleman' },
  { key: 'es', label: 'Solo espanol' },
];

export function BilingualReader({ htmlEs, htmlDe, onSelect }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');
  const deRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleMouseUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.toString().trim().length === 0) {
        onSelect?.(null);
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        onSelect?.(null);
        return;
      }

      let language: 'de' | 'es' = 'de';
      if (esRef.current && esRef.current.contains(range.commonAncestorContainer)) {
        language = 'es';
      }

      const text = sel.toString().trim();
      if (text.length === 0) {
        onSelect?.(null);
        return;
      }

      onSelect?.({ text, rect, language });
    };

    const handleSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        onSelect?.(null);
      }
    };

    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [onSelect]);

  const renderHtml = (html: string) => (
    <div
      className="prose prose-invert max-w-none light:prose"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {MODES.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={`rounded-md px-3 py-1 text-sm ${
              mode === key
                ? 'bg-zinc-100 text-zinc-900 light:bg-zinc-900 light:text-white'
                : 'bg-zinc-800 text-zinc-300 light:bg-zinc-100 light:text-zinc-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className={`grid gap-6 ${
          mode === 'bilingual' ? 'lg:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {(mode === 'bilingual' || mode === 'de') && htmlDe && (
          <article
            ref={deRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Aleman
            </h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(mode === 'bilingual' || mode === 'es') && htmlEs && (
          <article
            ref={esRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Espanol
            </h3>
            {renderHtml(htmlEs)}
          </article>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/BilingualReader.tsx
git commit -m "feat: add text selection detection to BilingualReader"
```

---

## Task 14: Wire up session detail page

**Files:**
- Modify: `src/pages/session/[date]/[topic].astro`

- [ ] **Step 1: Replace BilingualReader with StudySession**

In `src/pages/session/[date]/[topic].astro`:

Change the import (line 3) from:
```
import { BilingualReader } from '../../../components/BilingualReader';
```
to:
```
import { StudySession } from '../../../components/StudySession';
```

Change the usage (line 57) from:
```astro
<BilingualReader htmlEs={htmlEs} htmlDe={htmlDe} client:load />
```
to:
```astro
<StudySession htmlEs={htmlEs} htmlDe={htmlDe} sessionDate={session.date} sessionTopic={session.topic} client:load />
```

- [ ] **Step 2: Run typecheck**

Run: `npx astro check`
Expected: No errors

- [ ] **Step 3: Run all tests**

Run: `npx vitest run`
Expected: ALL PASS

- [ ] **Step 4: Commit**

```bash
git add src/pages/session/[date]/[topic].astro
git commit -m "feat: wire up StudySession in session detail page"
```

---

## Task 15: End-to-end manual verification

**Files:** None (verification only)

- [ ] **Step 1: Set up environment**

Copy `.env.example` to `.env` and fill in at least one API key. Update the opencode-go `baseURL` in `providers.config.json` with the actual port.

- [ ] **Step 2: Start the dev server**

Run: `npm run dev`
Open: `http://localhost:4321`

- [ ] **Step 3: Navigate to a session**

Go to the home page, click on a session to open the detail page.

- [ ] **Step 4: Test text selection + popover**

Select a word or phrase in the German article. Verify the popover appears with "Guardar" (save), "Traducir" (translate), "Gramática" (grammar) buttons.

- [ ] **Step 5: Test instant save**

Click "Guardar" (save). Switch to the "Palabras" (words) tab in the drawer (open it if needed). Verify the word appears.

- [ ] **Step 6: Test translate flow**

Select another word. Click "Traducir" (translate). Verify the drawer opens, the chat tab is active, and the AI streams a translation. Click "Guardar palabra" (save word) below the response. Check the "Palabras" (words) tab shows the new entry.

- [ ] **Step 7: Test grammar flow**

Select a phrase. Click "Gramática" (grammar). Verify the AI streams a grammar explanation.

- [ ] **Step 8: Test free-form chat**

Type a question in the chat input. Verify the AI responds with context of the text.

- [ ] **Step 9: Test model selector**

Click the model selector. Verify it loads providers and models. Search for a model. Switch to a different model and send a message.

- [ ] **Step 10: Test delete vocabulary**

Go to the "Palabras" (words) tab. Click "Eliminar" (delete) on a word. Verify it disappears.

- [ ] **Step 11: Test light/dark mode**

Toggle the theme. Verify the popover, drawer, and model selector all render correctly in both modes.

- [ ] **Step 12: Run typecheck + tests one final time**

Run: `npx astro check && npx vitest run`
Expected: No errors, all tests pass
