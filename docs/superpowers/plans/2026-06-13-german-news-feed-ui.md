# German News Feed UI — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local Astro + React web app that reads the existing `german-news-feed` cronjob output and lets the user browse, read, and listen to bilingual German/Spanish news feeds.

**Architecture:** Astro runs in SSR/server mode with the Node adapter. Server endpoints read the filesystem from `~/.hermes/cron/output/german-news-feed/`, parse sessions, and serve audio streams. React islands handle the audio player and theme toggle. No database is used.

**Tech Stack:** Astro 5, React 19, Tailwind CSS 4, `@astrojs/node`, Vitest, TypeScript.

---

## Project File Structure

```
/home/cesardiaz/DevLearning/germar-tutor-ui/
├── astro.config.mjs
├── package.json
├── tailwind.config.mjs
├── tsconfig.json
├── vitest.config.ts
├── README.md
├── src/
│   ├── components/
│   │   ├── AudioPlayer.tsx
│   │   ├── BilingualReader.tsx
│   │   ├── ResearchPanel.astro
│   │   ├── SessionCard.tsx
│   │   ├── SessionList.tsx
│   │   └── ThemeToggle.tsx
│   ├── layouts/
│   │   └── Layout.astro
│   ├── lib/
│   │   ├── config.ts
│   │   └── sessions.ts
│   ├── pages/
│   │   ├── index.astro
│   │   ├── session/
│   │   │   └── [date]/
│   │   │       └── [topic].astro
│   │   └── api/
│   │       ├── sessions.ts
│   │       ├── session/
│   │       │   └── [date]/
│   │       │       └── [topic].ts
│   │       └── audio/
│   │           └── [date]/
│   │               └── [topic]/
│   │                   └── [part].ts
│   ├── styles/
│   │   └── global.css
│   └── types/
│       └── session.ts
├── .gitignore
└── tests/
    ├── fixtures/
    │   └── output/
    │       ├── 2026-06-12-llm-hardware-es.md
    │       ├── 2026-06-12-llm-hardware-de.md
    │       ├── 2026-06-12-llm-hardware-research.md
    │       ├── 2026-06-12-llm-hardware-part1.ogg
    │       ├── 2026-06-12-llm-hardware-part2.ogg
    │       ├── .last-session.json
    │       ├── 2026-06-09-politik-es.md
    │       ├── 2026-06-09-politik-de.md
    │       ├── 2026-06-09-politik-part1.ogg
    │       ├── 2026-06-09-politics-es.md
    │       └── 2026-05-26-politik-a1.ogg
    └── lib/
        └── sessions.test.ts
```

---

## Task 1: Initialize Astro project with React and Tailwind

**Files:**
- Create: `astro.config.mjs`, `package.json`, `tsconfig.json`, `tailwind.config.mjs`, `src/pages/index.astro`, `.gitignore`

- [ ] **Step 1: Initialize git repository**

Run:
```bash
cd /home/cesardiaz/DevLearning/germar-tutor-ui
git init
```
Expected output: `Initialized empty Git repository`.

- [ ] **Step 2: Initialize Astro**

Run:
```bash
npm create astro@latest . -- --template minimal --no-git
```
When prompted, choose:
- Install dependencies? **Yes**
- Initialize a new git repository? **No** (already done)

Expected output: project scaffolded, `node_modules/` created.

- [ ] **Step 3: Add React integration**

Run:
```bash
npx astro add react -y
```
Expected output: React integration installed and configured.

- [ ] **Step 4: Add Tailwind integration**

Run:
```bash
npx astro add tailwind -y
```
Expected output: Tailwind integration installed and configured.

- [ ] **Step 5: Create .gitignore**

Create `.gitignore`:
```
node_modules/
dist/
.env
.DS_Store
```

- [ ] **Step 6: Verify dev server starts**

Run:
```bash
npm run dev
```
Expected output: server starts on `http://localhost:4321/` and shows the default Astro page.
Stop the server with `Ctrl+C`.

- [ ] **Step 7: Commit**

```bash
git add .
git commit -m "chore: initialize astro with react and tailwind"
```

---

## Task 2: Configure Astro for SSR with Node adapter

**Files:**
- Modify: `astro.config.mjs`
- Create: `.env.example`

- [ ] **Step 1: Install Node adapter**

Run:
```bash
npm install @astrojs/node
```
Expected output: package installed.

- [ ] **Step 2: Update Astro config**

Replace `astro.config.mjs` with:

```js
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwind from '@astrojs/tailwind';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'standalone',
  }),
  integrations: [react(), tailwind()],
});
```

- [ ] **Step 3: Create environment example**

Create `.env.example`:
```
# Path to the german-news-feed output directory
FEED_OUTPUT_DIR=/home/cesardiaz/.hermes/cron/output/german-news-feed
```

- [ ] **Step 4: Verify build works**

Run:
```bash
npm run build
```
Expected output: build succeeds and creates `dist/`.

- [ ] **Step 5: Commit**

```bash
git add astro.config.mjs .env.example package.json package-lock.json
git commit -m "chore: configure astro ssr with node adapter"
```

---

## Task 3: Create types and configuration

**Files:**
- Create: `src/types/session.ts`
- Create: `src/lib/config.ts`

- [ ] **Step 1: Define session types**

Create `src/types/session.ts`:

```ts
export interface Session {
  date: string;
  topic: string;
  titleEs: string;
  titleDe: string;
  wordCount?: number;
  difficultyLevel?: string;
  textFiles: {
    es: string | null;
    de: string | null;
  };
  researchFile: string | null;
  audioFiles: string[];
  outputDir: string;
}

export interface LastSessionJson {
  date: string;
  day_of_week: string;
  scheduled_topic: string;
  actual_topic: string;
  title_es: string;
  title_de: string;
  grammar_structures: unknown[];
  word_count: number;
  difficulty_level: string;
  text_files: {
    es: string;
    de: string;
  };
  research_file: string;
  audio_files: string[];
  output_dir: string;
}
```

- [ ] **Step 2: Create config module**

Create `src/lib/config.ts`:

```ts
import path from 'node:path';

const DEFAULT_OUTPUT_DIR = '/home/cesardiaz/.hermes/cron/output/german-news-feed';

export function getOutputDir(): string {
  return process.env.FEED_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR;
}

export function getAllowedAudioDir(): string {
  return path.resolve(getOutputDir());
}
```

- [ ] **Step 3: Commit**

```bash
git add src/types/session.ts src/lib/config.ts
git commit -m "feat: add session types and config module"
```

---

## Task 4: Implement session indexing with TDD

**Files:**
- Create: `src/lib/sessions.ts`
- Create: `tests/lib/sessions.test.ts`
- Create: `tests/fixtures/output/*`

- [ ] **Step 1: Install Vitest**

Run:
```bash
npm install --save-dev vitest
```
Expected output: Vitest installed.

- [ ] **Step 2: Configure Vitest**

Create `vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
  },
});
```

- [ ] **Step 3: Add test script**

Modify `package.json` to add:
```json
"scripts": {
  "test": "vitest run",
  "test:watch": "vitest"
}
```

- [ ] **Step 4: Create test fixtures**

Create the following fixture files under `tests/fixtures/output/`:

`2026-06-12-llm-hardware-es.md`:
```markdown
# La Revolución del Hardware Local para LLM

Resumen en español.
```

`2026-06-12-llm-hardware-de.md`:
```markdown
# Die Revolution der lokalen Hardware für KI-Modelle

Zusammenfassung auf Deutsch.
```

`2026-06-12-llm-hardware-research.md`:
```markdown
# 🔍 Research Log — 2026-06-12

## Tema: LLM Hardware

### web_search — Query 1: "llm hardware local 2026"
**Resultados:**
1. Example — https://example.com/1
   Snippet text.
```

`2026-06-12-llm-hardware-part1.ogg`:
```
fake audio part 1
```

`2026-06-12-llm-hardware-part2.ogg`:
```
fake audio part 2
```

`.last-session.json`:
```json
{
  "date": "2026-06-12",
  "day_of_week": "Friday",
  "scheduled_topic": "LLM Hardware & Modelos Locales",
  "actual_topic": "LLM Hardware & Modelos Locales",
  "title_es": "La Revolución del Hardware Local para LLM",
  "title_de": "Die Revolution der lokalen Hardware für KI-Modelle",
  "grammar_structures": [],
  "word_count": 1095,
  "difficulty_level": "B1-B2",
  "text_files": {
    "es": "2026-06-12-llm-hardware-es.md",
    "de": "2026-06-12-llm-hardware-de.md"
  },
  "research_file": "2026-06-12-llm-hardware-research.md",
  "audio_files": [
    "2026-06-12-llm-hardware-part1.ogg",
    "2026-06-12-llm-hardware-part2.ogg"
  ],
  "output_dir": "/home/cesardiaz/.hermes/cron/output/german-news-feed"
}
```

`2026-06-09-politik-es.md`:
```markdown
# Política Alemana

Texto en español.
```

`2026-06-09-politik-de.md`:
```markdown
# Deutsche Politik

Text auf Deutsch.
```

`2026-06-09-politik-part1.ogg`:
```
fake audio
```

`2026-06-09-politics-es.md`:
```markdown
# Politics

Text in Spanish.
```

`2026-05-26-politik-a1.ogg`:
```
legacy audio
```

- [ ] **Step 5: Write failing tests**

Create `tests/lib/sessions.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSessions, loadSession } from '../../src/lib/sessions';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

describe('scanSessions', () => {
  it('returns sessions sorted by date descending', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].date).toBe('2026-06-12');
    expect(sessions[0].topic).toBe('llm-hardware');
    expect(sessions[1].date).toBe('2026-06-09');
    expect(sessions[1].topic).toBe('politik');
  });

  it('ignores legacy audio files', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const legacySession = sessions.find((s) => s.date === '2026-05-26');
    expect(legacySession).toBeUndefined();
  });

  it('loads metadata from last-session.json', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const session = sessions.find((s) => s.date === '2026-06-12');
    expect(session?.titleEs).toBe('La Revolución del Hardware Local para LLM');
    expect(session?.titleDe).toBe('Die Revolution der lokalen Hardware für KI-Modelle');
    expect(session?.wordCount).toBe(1095);
    expect(session?.audioFiles).toHaveLength(2);
  });

  it('keeps distinct topics as separate sessions', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const jun9 = sessions.filter((s) => s.date === '2026-06-09');
    expect(jun9).toHaveLength(2);
  });
});

describe('loadSession', () => {
  it('returns null for missing session', () => {
    const session = loadSession(FIXTURE_DIR, '2026-01-01', 'missing');
    expect(session).toBeNull();
  });

  it('loads content for existing session', () => {
    const session = loadSession(FIXTURE_DIR, '2026-06-12', 'llm-hardware');
    expect(session).not.toBeNull();
    expect(session?.contentEs).toContain('La Revolución del Hardware Local para LLM');
    expect(session?.contentDe).toContain('Die Revolution der lokalen Hardware für KI-Modelle');
    expect(session?.contentResearch).toContain('Research Log');
  });
});
```

Run:
```bash
npm test
```
Expected output: tests fail with `loadSession` and `scanSessions` not defined.

- [ ] **Step 6: Implement session module**

Create `src/lib/sessions.ts`:

```ts
import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson, Session } from '../types/session';

const SESSION_REGEX = /^(\d{4}-\d{2}-\d{2})-(.+?)(?:-(es|de|research|part\d+))?(?:\.ogg|\.md)$/;
const LEGACY_AUDIO_REGEX = /-a\d+\.ogg$/;

interface FileGroup {
  date: string;
  topic: string;
  es: string | null;
  de: string | null;
  research: string | null;
  audio: string[];
}

export function scanSessions(outputDir: string): Session[] {
  if (!fs.existsSync(outputDir)) return [];

  const files = fs.readdirSync(outputDir);
  const groups = new Map<string, FileGroup>();
  const lastSession = loadLastSession(outputDir);

  for (const file of files) {
    if (file === '.last-session.json') continue;
    if (LEGACY_AUDIO_REGEX.test(file)) continue;

    const match = file.match(SESSION_REGEX);
    if (!match) continue;

    const [, date, topic, suffix] = match;
    const key = `${date}-${topic}`;

    if (!groups.has(key)) {
      groups.set(key, { date, topic, es: null, de: null, research: null, audio: [] });
    }

    const group = groups.get(key)!;

    if (suffix === 'es' && file.endsWith('.md')) {
      group.es = file;
    } else if (suffix === 'de' && file.endsWith('.md')) {
      group.de = file;
    } else if (suffix === 'research' && file.endsWith('.md')) {
      group.research = file;
    } else if (suffix?.startsWith('part') && file.endsWith('.ogg')) {
      group.audio.push(file);
    }
  }

  const sessions: Session[] = [];

  for (const group of groups.values()) {
    group.audio.sort();
    sessions.push(buildSession(group, lastSession, outputDir));
  }

  return sessions.sort((a, b) => b.date.localeCompare(a.date));
}

function loadLastSession(outputDir: string): LastSessionJson | null {
  const filePath = path.join(outputDir, '.last-session.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data) as LastSessionJson;
  } catch {
    return null;
  }
}

function buildSession(group: FileGroup, lastSession: LastSessionJson | null, outputDir: string): Session {
  const isLast = lastSession?.date === group.date && lastSession?.text_files.es?.startsWith(`${group.date}-${group.topic}`);

  return {
    date: group.date,
    topic: group.topic,
    titleEs: isLast ? lastSession!.title_es : group.es?.replace(/\.md$/, '') ?? `${group.date}-${group.topic}`,
    titleDe: isLast ? lastSession!.title_de : group.de?.replace(/\.md$/, '') ?? `${group.date}-${group.topic}`,
    wordCount: isLast ? lastSession!.word_count : undefined,
    difficultyLevel: isLast ? lastSession!.difficulty_level : undefined,
    textFiles: { es: group.es, de: group.de },
    researchFile: group.research,
    audioFiles: group.audio,
    outputDir,
  };
}

export interface SessionContent extends Session {
  contentEs: string | null;
  contentDe: string | null;
  contentResearch: string | null;
}

export function loadSession(outputDir: string, date: string, topic: string): SessionContent | null {
  const sessions = scanSessions(outputDir);
  const session = sessions.find((s) => s.date === date && s.topic === topic);
  if (!session) return null;

  const read = (file: string | null) => {
    if (!file) return null;
    const filePath = path.join(outputDir, file);
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf-8');
  };

  return {
    ...session,
    contentEs: read(session.textFiles.es),
    contentDe: read(session.textFiles.de),
    contentResearch: read(session.researchFile),
  };
}
```

- [ ] **Step 7: Run tests**

Run:
```bash
npm test
```
Expected output: all tests pass.

- [ ] **Step 8: Commit**

```bash
git add src/lib/sessions.ts tests/ vitest.config.ts package.json package-lock.json
git commit -m "feat: implement session indexing with tests"
```

---

## Task 5: Build API endpoints

**Files:**
- Create: `src/pages/api/sessions.ts`
- Create: `src/pages/api/session/[date]/[topic].ts`
- Create: `src/pages/api/audio/[date]/[topic]/[part].ts`

- [ ] **Step 1: Create sessions list endpoint**

Create `src/pages/api/sessions.ts`:

```ts
import type { APIRoute } from 'astro';
import { scanSessions } from '../../../lib/sessions';
import { getOutputDir } from '../../../lib/config';

export const GET: APIRoute = async () => {
  const sessions = scanSessions(getOutputDir());
  return new Response(JSON.stringify(sessions), {
    headers: { 'Content-Type': 'application/json' },
  });
};
```

- [ ] **Step 2: Create single session endpoint**

Create `src/pages/api/session/[date]/[topic].ts`:

```ts
import type { APIRoute } from 'astro';
import { loadSession } from '../../../../lib/sessions';
import { getOutputDir } from '../../../../lib/config';

export const GET: APIRoute = async ({ params }) => {
  const { date, topic } = params;
  if (!date || !topic) {
    return new Response(JSON.stringify({ error: 'Missing params' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = loadSession(getOutputDir(), date, topic);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(session), {
    headers: { 'Content-Type': 'application/json' },
  });
};
```

- [ ] **Step 3: Create audio stream endpoint**

Create `src/pages/api/audio/[date]/[topic]/[part].ts`:

```ts
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { getOutputDir, getAllowedAudioDir } from '../../../../../lib/config';

export const GET: APIRoute = async ({ params }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response('Missing params', { status: 400 });
  }

  const fileName = `${date}-${topic}-${part}.ogg`;
  const filePath = path.resolve(getOutputDir(), fileName);
  const allowedDir = getAllowedAudioDir();

  if (!filePath.startsWith(allowedDir + path.sep) && filePath !== allowedDir) {
    return new Response('Forbidden', { status: 403 });
  }

  if (!fs.existsSync(filePath)) {
    return new Response('Not found', { status: 404 });
  }

  const fileBuffer = fs.readFileSync(filePath);
  return new Response(fileBuffer, {
    headers: {
      'Content-Type': 'audio/ogg',
      'Content-Length': String(fileBuffer.length),
    },
  });
};
```

- [ ] **Step 4: Verify endpoints manually**

Run:
```bash
npm run dev
```
In another terminal:
```bash
curl http://localhost:4321/api/sessions | head -c 500
```
Expected output: JSON array with sessions.

Test audio:
```bash
curl -I http://localhost:4321/api/audio/2026-06-12/llm-hardware/part1
```
Expected output: `Content-Type: audio/ogg`.

Stop dev server.

- [ ] **Step 5: Commit**

```bash
git add src/pages/api/
git commit -m "feat: add api endpoints for sessions and audio"
```

---

## Task 6: Layout, global styles, and theme toggle

**Files:**
- Create: `src/layouts/Layout.astro`
- Create: `src/components/ThemeToggle.tsx`
- Create: `src/styles/global.css`
- Modify: `src/pages/index.astro`

- [ ] **Step 1: Install Tailwind Typography plugin**

Run:
```bash
npm install @tailwindcss/typography
```
Expected output: package installed.

- [ ] **Step 2: Create global styles**

Create `src/styles/global.css`:

```css
@import "tailwindcss";
@plugin "@tailwindcss/typography";

:root {
  color-scheme: dark;
}

html.dark {
  color-scheme: dark;
}

html.light {
  color-scheme: light;
}

body {
  background-color: #09090b;
  color: #f4f4f5;
}

html.light body {
  background-color: #fafafa;
  color: #18181b;
}
```

- [ ] **Step 3: Create theme toggle component**

Create `src/components/ThemeToggle.tsx`:

```tsx
import { useEffect, useState } from 'react';

export function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    const saved = localStorage.getItem('theme') as 'dark' | 'light' | null;
    const initial = saved ?? 'dark';
    setTheme(initial);
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.classList.add(initial);
  }, []);

  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    localStorage.setItem('theme', next);
    document.documentElement.classList.remove('dark', 'light');
    document.documentElement.classList.add(next);
  };

  return (
    <button
      onClick={toggle}
      className="rounded-md border border-zinc-700 px-3 py-1 text-sm hover:bg-zinc-800"
      aria-label="Toggle theme"
    >
      {theme === 'dark' ? 'Oscuro' : 'Claro'}
    </button>
  );
}
```

- [ ] **Step 4: Create layout**

Create `src/layouts/Layout.astro`:

```astro
---
import '../styles/global.css';
import { ThemeToggle } from '../components/ThemeToggle';

interface Props {
  title?: string;
}

const { title = 'German Learning Feed' } = Astro.props;
---

<!doctype html>
<html lang="es" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{title}</title>
  </head>
  <body class="min-h-screen">
    <header class="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 backdrop-blur">
      <div class="mx-auto flex max-w-6xl items-center justify-between">
        <a href="/" class="text-xl font-bold">German Learning Feed</a>
        <ThemeToggle client:load />
      </div>
    </header>
    <main class="mx-auto max-w-6xl px-6 py-8 pb-32">
      <slot />
    </main>
  </body>
</html>
```

- [ ] **Step 5: Update home page**

Replace `src/pages/index.astro` with:

```astro
---
import Layout from '../layouts/Layout.astro';
---

<Layout>
  <h1 class="mb-6 text-3xl font-bold">Feeds de aprendizaje</h1>
  <p>La lista de sesiones se cargará aquí.</p>
</Layout>
```

- [ ] **Step 6: Verify**

Run:
```bash
npm run dev
```
Open `http://localhost:4321/` and confirm dark mode + toggle works.
Stop server.

- [ ] **Step 7: Commit**

```bash
git add src/layouts/Layout.astro src/components/ThemeToggle.tsx src/styles/global.css src/pages/index.astro package.json package-lock.json
git commit -m "feat: add layout, dark mode, and theme toggle"
```

---

## Task 7: Build home page with session list

**Files:**
- Modify: `src/pages/index.astro`
- Create: `src/components/SessionList.tsx`
- Create: `src/components/SessionCard.tsx`

- [ ] **Step 1: Create SessionCard component**

Create `src/components/SessionCard.tsx`:

```tsx
import type { Session } from '../types/session';

interface Props {
  session: Session;
}

export function SessionCard({ session }: Props) {
  const weekday = new Date(session.date).toLocaleDateString('es-ES', { weekday: 'long' });

  return (
    <a
      href={`/session/${session.date}/${session.topic}/`}
      className="block rounded-lg border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium text-zinc-400 capitalize">{weekday}, {session.date}</span>
        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">{session.topic}</span>
      </div>
      <h2 className="mb-1 text-lg font-semibold">{session.titleEs}</h2>
      <p className="mb-3 text-zinc-400">{session.titleDe}</p>
      <div className="flex items-center gap-4 text-sm text-zinc-500">
        <span>{session.audioFiles.length} parte(s) de audio</span>
        {session.wordCount ? <span>{session.wordCount} palabras</span> : null}
      </div>
    </a>
  );
}
```

- [ ] **Step 2: Create SessionList component**

Create `src/components/SessionList.tsx`:

```tsx
import { useMemo, useState } from 'react';
import type { Session } from '../types/session';
import { SessionCard } from './SessionCard';

interface Props {
  sessions: Session[];
}

const TOPICS = ['ia', 'politik', 'china', 'colombia', 'llm-hardware'];

export function SessionList({ sessions }: Props) {
  const [query, setQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);

  const filtered = useMemo(() => {
    return sessions.filter((s) => {
      const matchesTopic = selectedTopic ? s.topic === selectedTopic : true;
      const matchesQuery = query
        ? `${s.titleEs} ${s.titleDe}`.toLowerCase().includes(query.toLowerCase())
        : true;
      return matchesTopic && matchesQuery;
    });
  }, [sessions, query, selectedTopic]);

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por titulo..."
          className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-zinc-100 placeholder-zinc-500 sm:w-72"
        />
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSelectedTopic(null)}
            className={`rounded-full px-3 py-1 text-sm ${selectedTopic === null ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800 text-zinc-300'}`}
          >
            Todos
          </button>
          {TOPICS.map((topic) => (
            <button
              key={topic}
              onClick={() => setSelectedTopic(topic)}
              className={`rounded-full px-3 py-1 text-sm ${selectedTopic === topic ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800 text-zinc-300'}`}
            >
              {topic}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-zinc-500">No se encontraron sesiones.</p>
      ) : (
        <div className="grid gap-4">
          {filtered.map((session) => (
            <SessionCard key={`${session.date}-${session.topic}`} session={session} />
          ))}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Update home page to load sessions**

Replace `src/pages/index.astro` with:

```astro
---
import Layout from '../layouts/Layout.astro';
import { SessionList } from '../components/SessionList';
import { scanSessions } from '../lib/sessions';
import { getOutputDir } from '../lib/config';

const sessions = scanSessions(getOutputDir());
---

<Layout>
  <h1 class="mb-6 text-3xl font-bold">Feeds de aprendizaje</h1>
  <SessionList sessions={sessions} client:load />
</Layout>
```

- [ ] **Step 4: Verify**

Run:
```bash
npm run dev
```
Open `http://localhost:4321/`. Confirm sessions list, filters, and search work.
Stop server.

- [ ] **Step 5: Commit**

```bash
git add src/components/SessionCard.tsx src/components/SessionList.tsx src/pages/index.astro
git commit -m "feat: add session list with filters and search"
```

---

## Task 8: Build detail page with bilingual reader

**Files:**
- Create: `src/pages/session/[date]/[topic].astro`
- Create: `src/components/BilingualReader.tsx`
- Create: `src/components/ResearchPanel.astro`

- [ ] **Step 1: Install markdown rendering libraries**

Run:
```bash
npm install remark remark-html
```
Expected output: packages installed.

- [ ] **Step 2: Create BilingualReader component**

Create `src/components/BilingualReader.tsx`:

```tsx
import { useState } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
}

type Mode = 'bilingual' | 'de' | 'es';

export function BilingualReader({ htmlEs, htmlDe }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');

  const renderHtml = (html: string) => {
    return (
      <div
        className="prose prose-invert max-w-none"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  };

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {(['bilingual', 'de', 'es'] as Mode[]).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`rounded-md px-3 py-1 text-sm ${mode === m ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800 text-zinc-300'}`}
          >
            {m === 'bilingual' ? 'Bilingue' : m === 'de' ? 'Solo aleman' : 'Solo espanol'}
          </button>
        ))}
      </div>

      <div
        className={`grid gap-6 ${mode === 'bilingual' ? 'lg:grid-cols-2' : 'grid-cols-1'}`}
      >
        {(mode === 'bilingual' || mode === 'de') && htmlDe && (
          <article className="rounded-lg border border-zinc-800 bg-zinc-900 p-6">
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500">Aleman</h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(mode === 'bilingual' || mode === 'es') && htmlEs && (
          <article className="rounded-lg border border-zinc-800 bg-zinc-900 p-6">
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500">Espanol</h3>
            {renderHtml(htmlEs)}
          </article>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Create ResearchPanel component**

Create `src/components/ResearchPanel.astro`:

```astro
---
interface Props {
  html: string | null;
}

const { html } = Astro.props;
---

{html && (
  <details class="mt-8 rounded-lg border border-zinc-800 bg-zinc-900">
    <summary class="cursor-pointer p-4 font-semibold">Ver research log</summary>
    <div class="prose prose-invert max-w-none border-t border-zinc-800 p-4" set:html={html} />
  </details>
)}
```

- [ ] **Step 4: Create detail page**

Create `src/pages/session/[date]/[topic].astro`:

```astro
---
import Layout from '../../../layouts/Layout.astro';
import { BilingualReader } from '../../../components/BilingualReader';
import { ResearchPanel } from '../../../components/ResearchPanel.astro';
import { loadSession } from '../../../lib/sessions';
import { getOutputDir } from '../../../lib/config';
import { remark } from 'remark';
import html from 'remark-html';

const { date, topic } = Astro.params;

if (!date || !topic) {
  return Astro.redirect('/404');
}

const session = loadSession(getOutputDir(), date, topic);

if (!session) {
  return Astro.redirect('/404');
}

async function mdToHtml(md: string | null): Promise<string | null> {
  if (!md) return null;
  const result = await remark().use(html).process(md);
  return String(result);
}

const htmlEs = await mdToHtml(session.contentEs);
const htmlDe = await mdToHtml(session.contentDe);
const htmlResearch = await mdToHtml(session.contentResearch);
---

<Layout title={`${session.titleEs} — German Learning Feed`}>
  <div class="mb-6">
    <a href="/" class="text-sm text-zinc-400 hover:text-zinc-200">Volver al inicio</a>
  </div>

  <header class="mb-8">
    <div class="mb-2 text-sm text-zinc-400">{session.date} · {session.topic}</div>
    <h1 class="mb-2 text-3xl font-bold">{session.titleEs}</h1>
    <p class="text-xl text-zinc-400">{session.titleDe}</p>
  </header>

  <BilingualReader htmlEs={htmlEs} htmlDe={htmlDe} client:load />
  <ResearchPanel html={htmlResearch} />
</Layout>
```

- [ ] **Step 5: Verify**

Run:
```bash
npm run dev
```
Navigate to a session detail page. Confirm bilingual view renders, research panel works.
Stop server.

- [ ] **Step 6: Commit**

```bash
git add src/pages/session/ src/components/BilingualReader.tsx src/components/ResearchPanel.astro
git commit -m "feat: add bilingual detail page with research panel"
```

---

## Task 9: Build fixed bottom audio player

**Files:**
- Create: `src/components/AudioPlayer.tsx`
- Modify: `src/pages/session/[date]/[topic].astro`

- [ ] **Step 1: Create AudioPlayer component**

Create `src/components/AudioPlayer.tsx`:

```tsx
import { useEffect, useRef, useState } from 'react';

interface Props {
  urls: string[];
}

export function AudioPlayer({ urls }: Props) {
  if (urls.length === 0) return null;

  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const currentUrl = urls[currentIndex];

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
  }, [rate, currentUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isPlaying) return;
    audio.play().catch((e) => setError(e.message));
  }, [currentUrl, isPlaying]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
    } else {
      audio.play().catch((e) => setError(e.message));
    }
  };

  const playNext = () => {
    if (currentIndex < urls.length - 1) {
      setCurrentIndex((i) => i + 1);
      setIsPlaying(true);
    }
  };

  const playPrev = () => {
    if (currentIndex > 0) {
      setCurrentIndex((i) => i - 1);
      setIsPlaying(true);
    }
  };

  const formatTime = (seconds: number) => {
    if (!isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-zinc-700 bg-zinc-900 px-6 py-4 shadow-lg">
      <div className="mx-auto flex max-w-6xl flex-col gap-2">
        {error && (
          <div className="text-sm text-red-400">
            Error: {error}{' '}
            <a href={currentUrl} download className="underline">
              Descargar audio
            </a>
          </div>
        )}

        <div className="flex items-center gap-4">
          <button onClick={playPrev} disabled={currentIndex === 0} className="text-zinc-300 disabled:opacity-30">
            Anterior
          </button>
          <button onClick={togglePlay} className="rounded-full bg-zinc-100 px-4 py-2 font-semibold text-zinc-900">
            {isPlaying ? 'Pausa' : 'Reproducir'}
          </button>
          <button onClick={playNext} disabled={currentIndex === urls.length - 1} className="text-zinc-300 disabled:opacity-30">
            Siguiente
          </button>

          <div className="flex-1">
            <div className="mb-1 flex justify-between text-xs text-zinc-400">
              <span>Parte {currentIndex + 1} de {urls.length}</span>
              <span>{formatTime(progress * duration)} / {formatTime(duration)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={duration ? progress : 0}
              onChange={(e) => {
                const audio = audioRef.current;
                if (audio && duration) {
                  audio.currentTime = Number(e.target.value) * duration;
                }
              }}
              className="w-full accent-zinc-100"
            />
          </div>

          <select
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
            className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-sm"
          >
            <option value={0.75}>0.75x</option>
            <option value={1}>1x</option>
            <option value={1.25}>1.25x</option>
            <option value={1.5}>1.5x</option>
          </select>
        </div>
      </div>

      <audio
        ref={audioRef}
        src={currentUrl}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={playNext}
        onTimeUpdate={(e) => setProgress(e.currentTarget.currentTime / (e.currentTarget.duration || 1))}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onError={() => setError('No se pudo cargar el audio')}
        preload="metadata"
      />
    </div>
  );
}
```

- [ ] **Step 2: Add AudioPlayer to detail page**

Modify `src/pages/session/[date]/[topic].astro` to add the audio URLs and render the player.

Add after the imports:
```astro
import { AudioPlayer } from '../../../components/AudioPlayer';
```

Add before the frontmatter closing `---`:
```ts
const audioUrls = session.audioFiles.map((file) => {
  const part = file.replace(/^.*-part(\d+)\.ogg$/, '$1');
  return `/api/audio/${session.date}/${session.topic}/${part}`;
});
```

Add before the closing `</Layout>`:
```astro
<AudioPlayer urls={audioUrls} client:load />
```

The full page should look like:

```astro
---
import Layout from '../../../layouts/Layout.astro';
import { BilingualReader } from '../../../components/BilingualReader';
import { ResearchPanel } from '../../../components/ResearchPanel.astro';
import { AudioPlayer } from '../../../components/AudioPlayer';
import { loadSession } from '../../../lib/sessions';
import { getOutputDir } from '../../../lib/config';
import { remark } from 'remark';
import html from 'remark-html';

const { date, topic } = Astro.params;

if (!date || !topic) {
  return Astro.redirect('/404');
}

const session = loadSession(getOutputDir(), date, topic);

if (!session) {
  return Astro.redirect('/404');
}

async function mdToHtml(md: string | null): Promise<string | null> {
  if (!md) return null;
  const result = await remark().use(html).process(md);
  return String(result);
}

const htmlEs = await mdToHtml(session.contentEs);
const htmlDe = await mdToHtml(session.contentDe);
const htmlResearch = await mdToHtml(session.contentResearch);

const audioUrls = session.audioFiles.map((file) => {
  const part = file.replace(/^.*-part(\d+)\.ogg$/, '$1');
  return `/api/audio/${session.date}/${session.topic}/${part}`;
});
---

<Layout title={`${session.titleEs} — German Learning Feed`}>
  <div class="mb-6">
    <a href="/" class="text-sm text-zinc-400 hover:text-zinc-200">Volver al inicio</a>
  </div>

  <header class="mb-8">
    <div class="mb-2 text-sm text-zinc-400">{session.date} · {session.topic}</div>
    <h1 class="mb-2 text-3xl font-bold">{session.titleEs}</h1>
    <p class="text-xl text-zinc-400">{session.titleDe}</p>
  </header>

  <BilingualReader htmlEs={htmlEs} htmlDe={htmlDe} client:load />
  <ResearchPanel html={htmlResearch} />
  <AudioPlayer urls={audioUrls} client:load />
</Layout>
```

- [ ] **Step 3: Verify**

Run:
```bash
npm run dev
```
Open a session with audio. Confirm player is fixed at bottom, play/pause, next/prev, speed, and sequential playback work.
Stop server.

- [ ] **Step 4: Commit**

```bash
git add src/components/AudioPlayer.tsx src/pages/session/[date]/[topic].astro
git commit -m "feat: add fixed bottom audio player"
```

---

## Task 10: Add 404 page

**Files:**
- Create: `src/pages/404.astro`

- [ ] **Step 1: Create 404 page**

Create `src/pages/404.astro`:

```astro
---
import Layout from '../layouts/Layout.astro';
---

<Layout title="No encontrado">
  <div class="py-20 text-center">
    <h1 class="mb-4 text-4xl font-bold">404</h1>
    <p class="mb-6 text-zinc-400">No se encontró la sesión solicitada.</p>
    <a href="/" class="rounded-md bg-zinc-100 px-4 py-2 font-semibold text-zinc-900">
      Volver al inicio
    </a>
  </div>
</Layout>
```

- [ ] **Step 2: Commit**

```bash
git add src/pages/404.astro
git commit -m "feat: add 404 page"
```

---

## Task 11: Smoke tests and manual validation

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Run full test suite**

Run:
```bash
npm test
```
Expected output: all tests pass.

- [ ] **Step 2: Run build**

Run:
```bash
npm run build
```
Expected output: build succeeds with no errors.

- [ ] **Step 3: Start production server**

Run:
```bash
node dist/server/entry.mjs
```
In another terminal:
```bash
curl -s http://localhost:4321/api/sessions | head -c 300
curl -s http://localhost:4321/ | head -c 300
```
Expected output: valid HTML/JSON.

Stop server.

- [ ] **Step 4: Update README**

Create/update `README.md`:

```markdown
# German News Feed UI

Local web interface to read and listen to the bilingual feeds generated by the `german-news-feed` cronjob.

## Development

```bash
npm install
npm run dev
```

Open http://localhost:4321/

## Environment variables

```bash
FEED_OUTPUT_DIR=/home/cesardiaz/.hermes/cron/output/german-news-feed
```

## Production

```bash
npm run build
node dist/server/entry.mjs
```

## Tests

```bash
npm test
```
```

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: add readme with run and build instructions"
```

---

## Self-Review

### Spec coverage

| Spec section | Task(s) |
|--------------|---------|
| Astro + React + Tailwind SSR | 1, 2 |
| Read filesystem output | 3, 4, 5 |
| Session indexing with metadata | 4 |
| Ignore legacy audio | 4 (regex), tested |
| Home with list, filters, search | 7 |
| Detail with bilingual reader | 8 |
| Fixed bottom audio player | 9 |
| Research panel | 8 |
| Dark mode by default + toggle | 6 |
| 404 page | 10 |
| Tests / smoke tests | 4, 11 |

### Placeholder scan

- No TBD/TODO.
- No vague "add error handling" steps.
- Each code step includes actual code.
- Commands include expected output.

### Type consistency

- `Session` and `LastSessionJson` types defined in Task 3 and used consistently.
- `loadSession` returns `SessionContent | null` in Task 4 and used in Task 8.
- `scanSessions` returns `Session[]` in Task 4 and used in Tasks 5, 7.
- Audio URL pattern `/api/audio/:date/:topic/:part` matches endpoint file structure.
- `BilingualReader` and detail page both use `htmlEs`/`htmlDe` consistently.

### Known trade-offs / future polish

- Light mode: content cards keep a dark background in MVP for simplicity; full light-mode polish deferred.
- Audio-text sync: intentionally out of scope per spec.
- Client-side search only: full-text index deferred.

No blockers found. Plan is ready for execution.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-06-13-german-news-feed-ui.md`.

This project overrides the built-in subagent models via `.opencode/opencode.json`:

- **`general` subagent** → `opencode-go/mimo-v2.5` for cheap implementation work.
- **`explore` subagent** → `kimi-for-coding/k2p7` for spec/code review (read-only).

Execution follows the `superpowers:subagent-driven-development` skill:

1. Controller reads the plan and creates a TodoWrite with all 11 tasks.
2. For each task:
   - Dispatch `general` subagent (mimo-v2.5) with the full task text to implement.
   - If the implementer reports DONE or DONE_WITH_CONCERNS, dispatch `explore` subagent (kimi-k2p7) for spec compliance review.
   - If spec review passes, dispatch `explore` subagent again for code quality review.
   - Implementer fixes any issues found; reviews repeat until approved.
   - Controller marks the task complete in TodoWrite.
3. After all tasks, dispatch a final `explore` review for the entire implementation.
4. Use `superpowers:finishing-a-development-branch` to wrap up.

Two execution options:

1. **Subagent-Driven (recommended)** — Execute the plan now using the configured subagent models, with two-stage review after each task.
2. **Inline Execution** — Execute tasks in this session using `executing-plans`, batch execution with checkpoints.

Which approach do you prefer?
