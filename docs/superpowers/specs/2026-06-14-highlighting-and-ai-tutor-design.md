# Design: Text Highlighting + AI Tutor (Phase 1)

**Date:** 2026-06-14
**Status:** Approved (pending spec review)
**Phasing:** Phase 1 of 3

## Overview

Add interactive vocabulary building and an AI tutor to the germar-tutor-ui bilingual reader. Users select text in the reader, see a popover with quick actions (save, translate, explain grammar), and interact with an AI chatbot that has context of the text being read.

This spec covers **Phase 1 only**. Phases 2 (vocabulary page) and 3 (flashcards with SRS) are future work.

## Scope

### Phase 1 (this spec) — IN SCOPE

- Text selection detection in the BilingualReader
- Selection popover with three actions: "Guardar" (save), "Traducir" (translate), "Gramática" (grammar)
- SQLite vocabulary storage with CRUD API endpoints
- AI chatbot drawer with streaming responses (Vercel AI SDK)
- Dynamic model selection: providers configured server-side, models fetched from provider APIs
- Vocabulary list in the drawer (per-session view)
- Dual save flow: instant save (no AI) or save-from-chat (with translation)

### Phase 2 (future spec) — OUT OF SCOPE

- Dedicated `/vocabulario` page with cross-session search and filters

### Phase 3 (future spec) — OUT OF SCOPE

- Flashcards with spaced repetition (SRS) review system

### Explicitly out of scope (Phase 1)

- Persistent chat history (chat is ephemeral — in-browser memory per page load)
- Persistent visual highlighting of saved words in the rendered text (complex with `dangerouslySetInnerHTML`)
- Authentication / multi-user support
- Server-side persistence of AI explanations separate from the chat

## Architecture

### Three layers

**Browser (React Islands):**

A new parent component `StudySession.tsx` wraps the existing `BilingualReader` (modified for selection detection), a new `SelectionPopover`, and a new `StudyDrawer`. Housing them in a single React tree enables shared state (selected text, drawer open, active model) without cross-island communication.

The session detail page (`src/pages/session/[date]/[topic].astro`) replaces the standalone `<BilingualReader client:load />` with `<StudySession client:load />`. The `ResearchPanel` and `AudioPlayer` remain unchanged.

**Server (Astro API Routes):**

Three new API endpoints alongside the existing session/audio endpoints:

- `GET/POST/DELETE /api/vocabulary` — CRUD for saved words (reads/writes SQLite)
- `POST /api/chat` — streaming chat via Vercel AI SDK
- `GET /api/providers` — lists configured providers (only those with API keys set)
- `GET /api/providers/:providerId/models` — proxies provider's `/v1/models` endpoint with server-side cache (5 min)

**Backend:**

- SQLite via `better-sqlite3` (synchronous, simple, fast — ideal for Node SSR). Database file at `$DATA_DIR/vocab.db` (default `$HOME/.germar-tutor/data/`).
- Provider configuration via `providers.config.json` (committed, contains no secrets — references env var names).
- API keys in `.env` (never sent to client).

### Data flow (primary)

1. User selects text in the German article
2. SelectionPopover appears at the selection position
3a. Click "Guardar" (save) → `POST /api/vocabulary` → word saved (instant, no AI)
3b. Click "Traducir" (translate) or "Gramática" (grammar) → drawer opens, `POST /api/chat` (stream) with the selected phrase + context
4. Drawer shows the streaming AI response; a "Guardar palabra" (save word) button below the message saves word + context + ai_note (the full AI response)

### Dual save flow

**Save-from-chat (with AI note):** Select text → "Traducir" (translate) or "Gramática" (grammar) → AI responds in chat → click "Guardar palabra" (save word) → saves `word + context + ai_note` (the full AI response text stored for later reference).

**Instant save (no AI):** Select text → "Guardar" (save) → immediate save of `word + context` (`ai_note` = null).

## Data Model

### SQLite: `vocabulary` table

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `id` | TEXT | PRIMARY KEY | UUID (generated via `uuid` package) |
| `word` | TEXT | NOT NULL | The highlighted word/phrase (e.g., "beschleunigte Rechenleistung") |
| `translation` | TEXT | nullable | Translation (populated via save-from-chat; null on instant save) |
| `context` | TEXT | nullable | The sentence where the word appeared |
| `ai_note` | TEXT | nullable | AI explanation/translation captured when saving from chat (full AI response text) |
| `session_date` | TEXT | NOT NULL | Origin session date (e.g., "2026-06-12") |
| `session_topic` | TEXT | NOT NULL | Origin session topic (e.g., "llm-hardware") |
| `language` | TEXT | NOT NULL DEFAULT 'de' | Language of the term (almost always 'de') |
| `created_at` | INTEGER | NOT NULL | Unix timestamp (ms) |

**Indexes:**

- `idx_vocabulary_session` ON `(session_date, session_topic)` — for listing words by session
- `idx_vocabulary_created` ON `created_at DESC` — for chronological ordering

**Initialization:** Schema created on startup via `CREATE TABLE IF NOT EXISTS`. The database file and directory are created lazily on first write.

### No chat persistence (Phase 1)

Chat messages live in the browser's React state during the session. Navigating away discards the conversation. This is acceptable for Phase 1 and keeps scope focused. A `chat_messages` table can be added in a future phase.

## AI Provider Configuration

### Provider config file: `providers.config.json`

Minimal — contains only connection details, no model lists and no secrets:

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

### Environment variables (`.env`)

API keys are stored in `.env` and referenced by the `apiKeyEnv` field in the config. Only providers whose env var exists and is non-empty are considered "available":

```
OPENCODE_GO_API_KEY=...
KIMI_API_KEY=...
OPENROUTER_API_KEY=...
DEEPSEEK_API_KEY=...
GLM_API_KEY=...
LMSTUDIO_API_KEY=lm-studio
```

### Dynamic model discovery

Models are **not hardcoded**. They are fetched from each provider's OpenAI-compatible `GET /v1/models` endpoint:

1. `GET /api/providers/:providerId/models` proxies the provider's `/v1/models` endpoint server-side
2. Results are cached in-memory for 5 minutes to avoid repeated API calls
3. The UI combobox fetches models the first time the user opens the model selector (lazy load). Results are cached client-side for the page session so subsequent opens are instant.
4. A text filter searches across model names and provider names in real time

**Default model selection:** The last-used model is stored in `localStorage`. If none, the first model from the provider's list is used.

**Fallback:** If `/v1/models` fails (some providers may not support it), a manual text input allows the user to type a model ID directly.

### AI SDK usage

All providers use `@ai-sdk/openai-compatible`'s `createOpenAI` with a custom `baseURL`:

```typescript
import { createOpenAI } from '@ai-sdk/openai-compatible';

function getModel(providerId: string, modelId: string) {
  const config = loadProvidersConfig();
  const providerConfig = config.providers.find(p => p.id === providerId);
  const apiKey = process.env[providerConfig.apiKeyEnv];
  const provider = createOpenAI({
    baseURL: providerConfig.baseURL,
    apiKey,
    name: providerConfig.name,
  });
  return provider(modelId);
}
```

### System prompt

The chat system prompt includes:
- The German text of the current session
- The Spanish translation of the current session
- Instructions to act as a German language tutor for a Spanish speaker
- When a phrase was highlighted, the selected text is passed as additional context
- Instructions to respond in Spanish, decompose compound words, and explain grammar when asked

## Components

### `StudySession.tsx` (new)

Parent React island. Holds shared state:

- `selectedText: { text: string; rect: DOMRect; language: 'de' | 'es' } | null`
- `drawerOpen: boolean`
- `drawerTab: 'chat' | 'vocab'`
- `activeProvider: string`
- `activeModel: string`
- `chatSeedMessage: { text: string; mode: 'translate' | 'grammar' } | null` — passed to drawer when user clicks "Traducir" (translate) or "Gramática" (grammar)

Renders `<BilingualReader>`, `<SelectionPopover>` (conditionally), and `<StudyDrawer>`.

### `BilingualReader.tsx` (modified)

Changes:
- Accepts `onSelect` callback prop: `(selection: { text: string; rect: DOMRect; language: 'de' | 'es' } | null) => void`
- Adds `mouseup` and `selectionchange` event listeners on the article containers
- On selection, extracts the plain text (stripped of HTML), the bounding rect, and identifies which language column was selected
- Emits selection to parent. Clears popover when selection collapses.
- No changes to HTML rendering (still uses `dangerouslySetInnerHTML`)

### `SelectionPopover.tsx` (new)

Floating menu positioned at the selection's bounding rect. Contains three buttons:

- **💾 "Guardar" (save)** → calls `onSave(selection)` → parent triggers instant save
- **🌐 "Traducir" (translate)** → calls `onTranslate(selection)` → parent opens drawer with translate seed message
- **📖 "Gramática" (grammar)** → calls `onGrammar(selection)` → parent opens drawer with grammar seed message

Positioning logic:
- Appears above the selection by default; flips below if not enough space above
- Dismissed on: click outside, Escape key, selection collapse, or action click

### `StudyDrawer.tsx` (new)

Right-side overlay drawer (420px wide, full height). Two tabs:

**"Chat IA" (AI chat) tab:**
- Message list (user + AI bubbles) with streaming display
- Uses `useChat` from `@ai-sdk/react` for streaming state management
- Provider + model combobox selector (searchable, grouped by provider)
- Text input at the bottom for free-form questions
- When opened via "Traducir" (translate) or "Gramática" (grammar), auto-seeds the first message
- "Guardar palabra" (save word) button appears below the AI response that was seeded from a highlight ("Traducir" or "Gramática"). The button is attached to the specific AI message that has a known `selectedText` in context. Clicking it saves `word = selectedText`, `context = surrounding sentence`, `ai_note = full AI response text`. Free-form chat messages do not show this button (no known word to save).

**"Palabras" (words) tab:**
- Lists vocabulary for the current session (fetched from `GET /api/vocabulary?date=...&topic=...`)
- Each item shows: word (German), translation (if available), context sentence
- Delete button per item → `DELETE /api/vocabulary/:id`
- Count badge in the tab label

## API Endpoints

### `GET /api/vocabulary`

Query params: `date` (optional), `topic` (optional). If both provided, filters by session. If omitted, returns all.

Response: `{ words: Vocabulary[] }`

### `POST /api/vocabulary`

Body: `{ word: string; translation?: string; context?: string; ai_note?: string; sessionDate: string; sessionTopic: string; language?: string }`

Generates UUID and timestamp, inserts into SQLite. Returns the created word object.

Response: `Vocabulary` (201)

### `DELETE /api/vocabulary/:id`

Deletes by ID. Returns 204 or 404.

### `GET /api/providers`

Returns providers where the configured `apiKeyEnv` exists and is non-empty. Does NOT expose API keys or base URLs.

Response: `{ providers: { id: string; name: string }[] }`

### `GET /api/providers/:providerId/models`

Proxies the provider's `GET /v1/models` endpoint. Caches result in-memory for 5 minutes.

Response: `{ models: { id: string; name?: string }[] }`

Returns 404 if provider not found or API key missing. Returns 502 with fallback note if the provider's endpoint fails.

### `POST /api/chat`

Body: `{ messages: Message[]; providerId: string; modelId: string; sessionDate: string; sessionTopic: string }`

Loads the session's German + Spanish text as context, builds the system prompt, creates the model via AI SDK, and streams the response.

Response: Streaming response (SSE via `result.toDataStreamResponse()`)

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Empty text selection | Popover does not appear |
| Selection spans multiple HTML elements | Plain text extracted, HTML stripped. Popover appears if text is non-empty. |
| Provider down / timeout | Chat stream surfaces the error message. User can switch model and retry. |
| SQLite not initialized | File + schema created automatically on first access (`CREATE TABLE IF NOT EXISTS`). |
| No API keys configured | `GET /api/providers` returns empty list. Drawer shows "Configura un proveedor en `.env`" (Set up a provider in `.env`). |
| `/v1/models` endpoint fails | Fallback to manual model ID text input in the combobox. |
| Provider rate limit (429) | Error propagated through the stream with a clear message. |
| Database directory missing | Created lazily (`mkdirSync` with `{ recursive: true }`) before first write. |

## Dependencies

### New npm dependencies

| Package | Purpose |
|---------|---------|
| `better-sqlite3` | Synchronous SQLite driver for Node |
| `ai` | Vercel AI SDK core (`streamText`) |
| `@ai-sdk/openai-compatible` | Generic OpenAI-compatible provider |
| `@ai-sdk/react` | `useChat` hook for streaming chat UI |
| `uuid` | UUID generation for vocabulary IDs |

### New environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `DATA_DIR` | `$HOME/.germar-tutor/data` | Location of `vocab.db` |
| `OPENCODE_GO_API_KEY` | — | opencode-go API key |
| `KIMI_API_KEY` | — | Kimi (Moonshot) API key |
| `OPENROUTER_API_KEY` | — | OpenRouter API key |
| `DEEPSEEK_API_KEY` | — | DeepSeek API key |
| `GLM_API_KEY` | — | GLM (Zhipu) API key |
| `LMSTUDIO_API_KEY` | `lm-studio` | LM Studio key (often unused locally) |

## Testing

Following existing project conventions (Vitest, `globals: true`, `environment: 'node'`):

### Vocabulary API tests (`tests/api/vocabulary.test.ts`)

- Set `process.env.DATA_DIR` to a temp directory per test; clean up after.
- Test POST creates a word with correct fields and generated ID/timestamp.
- Test GET filters by session (date + topic).
- Test DELETE removes the word; returns 404 for unknown ID.
- Test GET without filters returns all words.

### Providers API tests (`tests/api/providers.test.ts`)

- Mock or set/unset env vars to test provider filtering (only available providers returned).
- Test models endpoint with a mocked fetch to the provider's `/v1/models`.
- Test caching behavior (second call within 5 min doesn't re-fetch).
- Test fallback when `/v1/models` fails.

### Chat API tests (`tests/api/chat.test.ts`)

- Mock the AI SDK's `streamText` to return a controlled stream.
- Test that system prompt includes session context.
- Test that the provider/model selection is respected.
- Test error handling when provider is unavailable.

### SQLite library tests (`tests/lib/vocabulary.test.ts`)

- Test schema initialization (creates table if not exists).
- Test insert, query by session, delete.
- Use in-memory SQLite (`:memory:`) for fast, isolated tests.

## File Inventory (new/modified)

### New files

```
src/components/StudySession.tsx
src/components/SelectionPopover.tsx
src/components/StudyDrawer.tsx
src/lib/database.ts          (SQLite connection + schema init)
src/lib/vocabulary.ts        (CRUD functions for vocabulary table)
src/lib/providers.ts         (load config, filter available, fetch models, get AI model)
src/lib/chat.ts              (system prompt builder, chat handler logic)
src/pages/api/vocabulary/index.ts        (GET, POST)
src/pages/api/vocabulary/[id].ts          (DELETE)
src/pages/api/providers/index.ts          (GET)
src/pages/api/providers/[providerId]/models.ts  (GET)
src/pages/api/chat.ts                      (POST, streaming)
providers.config.json
tests/api/vocabulary.test.ts
tests/api/providers.test.ts
tests/api/chat.test.ts
tests/lib/vocabulary.test.ts
```

### Modified files

```
src/pages/session/[date]/[topic].astro   (replace BilingualReader with StudySession, pass session data)
src/components/BilingualReader.tsx        (add onSelect callback, selection listeners)
src/lib/config.ts                         (add getDataDir helper)
.gitignore                                (already updated for .superpowers/)
```
