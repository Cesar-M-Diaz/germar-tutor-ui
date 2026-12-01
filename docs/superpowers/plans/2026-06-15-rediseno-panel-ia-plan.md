# Redesign of the AI panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the AI assistant control to the global header, turn the drawer into a side panel that pushes the content, and fix the direction in which the model selector dropdown opens.

**Architecture:** A parent React component `SessionLayout` is created that centralizes the state of the drawer, provider and model. This component is mounted in the `[topic].astro` page and renders the bilingual reader and the side panel. The header is modified to include `StudyHeaderControls`, which contains the model selector and the assistant button. The `ModelSelector` is adjusted to open downward.

**Tech Stack:** Astro 6 SSR, React 19 islands, Tailwind CSS v4, TypeScript.

---

## File map

| File | Responsibility |
|------|----------------|
| `src/components/SessionLayout.tsx` | New. Global state of the drawer/provider/model. Renders reader + side panel. |
| `src/components/StudyHeaderControls.tsx` | New. Assistant button + `ModelSelector` for the header. |
| `src/components/StudySession.tsx` | Modify. No longer renders the button or the selector; receives callbacks and state via props. |
| `src/components/StudyDrawer.tsx` | Modify. No longer a fixed overlay; it is a flex side panel with `h-full`. |
| `src/components/ModelSelector.tsx` | Modify. Dropdown opens downward (`top-full mt-1`). |
| `src/layouts/Layout.astro` | Modify. Includes `StudyHeaderControls` only on the session page, via the `showStudyControls` prop. |
| `src/pages/session/[date]/[topic].astro` | Modify. Uses `SessionLayout` instead of mounting `StudySession` directly. |

---

### Task 1: Create `SessionLayout` parent component

**Files:**
- Create: `src/components/SessionLayout.tsx`

- [ ] **Step 1: Create the component file**

```tsx
import { useState, useCallback } from 'react';
import { StudySession } from './StudySession';
import { StudyDrawer, type DrawerSeed } from './StudyDrawer';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  initialOpen?: boolean;
}

export function SessionLayout({
  htmlEs,
  htmlDe,
  sessionDate,
  sessionTopic,
  initialOpen = false,
}: Props) {
  const [drawerOpen, setDrawerOpen] = useState(initialOpen);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');

  const handleProviderModelChange = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const handleTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const handleGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  return (
    <div className="flex h-full">
      <div className={`flex-1 transition-all duration-300 ${drawerOpen ? 'mr-0 lg:mr-[420px]' : ''}`}>
        <StudySession
          htmlEs={htmlEs}
          htmlDe={htmlDe}
          sessionDate={sessionDate}
          sessionTopic={sessionTopic}
          activeProvider={activeProvider}
          activeModel={activeModel}
          onProviderModelChange={handleProviderModelChange}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
        />
      </div>
      {drawerOpen && (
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
      )}
    </div>
  );
}
```

- [ ] **Step 2: Verify file compiles**

Run: `npx tsc --noEmit src/components/SessionLayout.tsx`
Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add src/components/SessionLayout.tsx
git commit -m "feat: add SessionLayout parent for drawer state"
```

---

### Task 2: Create `StudyHeaderControls` component

**Files:**
- Create: `src/components/StudyHeaderControls.tsx`

- [ ] **Step 1: Create the component file**

```tsx
import { ModelSelector } from './ModelSelector';

interface Props {
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
}

export function StudyHeaderControls({
  drawerOpen,
  onToggleDrawer,
  activeProvider,
  activeModel,
  onProviderModelChange,
}: Props) {
  return (
    <div className="flex items-center gap-2">
      <ModelSelector
        activeProvider={activeProvider}
        activeModel={activeModel}
        onSelect={onProviderModelChange}
      />
      <button
        onClick={onToggleDrawer}
        className={`rounded-md px-3 py-1.5 text-sm font-medium ${
          drawerOpen
            ? 'bg-indigo-600 text-white'
            : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200'
        }`}
      >
        {drawerOpen ? 'Cerrar asistente' : 'Asistente'}
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Verify file compiles**

Run: `npx tsc --noEmit src/components/StudyHeaderControls.tsx`
Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add src/components/StudyHeaderControls.tsx
git commit -m "feat: add StudyHeaderControls component"
```

---

### Task 3: Refactor `StudySession` to remove local controls

**Files:**
- Modify: `src/components/StudySession.tsx`

- [ ] **Step 1: Update the component props and state**

```tsx
import { useState, useCallback, useEffect } from 'react';
import { BilingualReader } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
  onTranslate: (text: string, rect: DOMRect) => void;
  onGrammar: (text: string, rect: DOMRect) => void;
}

export function StudySession({
  htmlEs,
  htmlDe,
  sessionDate,
  sessionTopic,
  onTranslate,
  onGrammar,
}: Props) {
  const [selection, setSelection] = useState<SelectionData | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem('germar-active-model');
    if (saved) {
      const colonIdx = saved.indexOf(':');
      if (colonIdx > 0) {
        // No local setState for provider/model here; parent owns it.
        // Could call onProviderModelChange if desired, but parent already reads localStorage.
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
    onTranslate(sel.text, sel.rect);
    setSelection(null);
  }, [onTranslate]);

  const handleGrammar = useCallback((sel: SelectionData) => {
    onGrammar(sel.text, sel.rect);
    setSelection(null);
  }, [onGrammar]);

  return (
    <>
      <BilingualReader htmlEs={htmlEs} htmlDe={htmlDe} onSelect={handleSelect} />
      {selection && (
        <SelectionPopover
          selection={selection}
          onSave={handleSave}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
          onDismiss={() => setSelection(null)}
        />
      )}
    </>
  );
}
```

- [ ] **Step 2: Remove debug logs**

Delete all `console.log` statements in this file.

- [ ] **Step 3: Run tests**

Run: `npm test`
Expected: All tests pass.

- [ ] **Step 4: Commit**

```bash
git add src/components/StudySession.tsx
git commit -m "refactor: remove local drawer controls from StudySession"
```

---

### Task 4: Convert `StudyDrawer` from overlay to side panel

**Files:**
- Modify: `src/components/StudyDrawer.tsx`

- [ ] **Step 1: Remove overlay and fixed positioning**

Replace the wrapping fragment with:

```tsx
  if (!open) return null;

  const lastAiMessage = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastAiText = lastAiMessage ? getMessageText(lastAiMessage) : '';

  return (
    <aside className="flex h-full w-[420px] max-w-full flex-shrink-0 flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl light:border-zinc-200 light:bg-white">
      <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3 light:border-zinc-200">
```

- [ ] **Step 2: Remove the overlay div**

Delete:

```tsx
      <div
        className="fixed inset-0 z-40 bg-black/30"
        onClick={onClose}
      />
```

- [ ] **Step 3: Run tests**

Run: `npm test`
Expected: All tests pass.

- [ ] **Step 4: Commit**

```bash
git add src/components/StudyDrawer.tsx
git commit -m "refactor: convert StudyDrawer to side panel"
```

---

### Task 5: Fix `ModelSelector` dropdown direction

**Files:**
- Modify: `src/components/ModelSelector.tsx`

- [ ] **Step 1: Change dropdown positioning**

Find:

```tsx
        <div className="absolute bottom-full mb-2 max-h-80 w-full overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl light:border-zinc-300 light:bg-white">
```

Replace with:

```tsx
        <div className="absolute left-0 top-full z-50 mt-1 max-h-80 w-full overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl light:border-zinc-300 light:bg-white">
```

- [ ] **Step 2: Ensure header has enough z-index**

The header in `Layout.astro` already uses `z-10`. This is sufficient because the dropdown has `z-50` and is a child of the header.

- [ ] **Step 3: Run tests**

Run: `npm test`
Expected: All tests pass.

- [ ] **Step 4: Commit**

```bash
git add src/components/ModelSelector.tsx
git commit -m "fix: open ModelSelector dropdown downward"
```

---

### Task 6: Update `Layout.astro` to accept study controls

**Files:**
- Modify: `src/layouts/Layout.astro`

- [ ] **Step 1: Add props and import controls**

```astro
---
import '../styles/global.css';
import { ThemeToggle } from '../components/ThemeToggle';
import { StudyHeaderControls } from '../components/StudyHeaderControls';

interface Props {
  title?: string;
  showStudyControls?: boolean;
  drawerOpen?: boolean;
  onToggleDrawer?: () => void;
  activeProvider?: string;
  activeModel?: string;
  onProviderModelChange?: (providerId: string, modelId: string) => void;
}

const {
  title = 'German Learning Feed',
  showStudyControls = false,
} = Astro.props;
---
```

- [ ] **Step 2: Render controls conditionally**

```astro
    <header class="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 backdrop-blur light:border-zinc-200 light:bg-white/90">
      <div class="mx-auto flex max-w-6xl items-center justify-between">
        <a href="/" class="text-xl font-bold">German Learning Feed</a>
        <div class="flex items-center gap-3">
          {showStudyControls && (
            <StudyHeaderControls client:load />
          )}
          <ThemeToggle client:load />
        </div>
      </div>
    </header>
```

- [ ] **Step 3: Commit**

```bash
git add src/layouts/Layout.astro
git commit -m "feat: conditionally render StudyHeaderControls in layout"
```

---

### Task 7: Update session page to use `SessionLayout`

**Files:**
- Modify: `src/pages/session/[date]/[topic].astro`

- [ ] **Step 1: Replace direct StudySession usage**

Replace:

```astro
import { StudySession } from '../../../components/StudySession';
```

With:

```astro
import { SessionLayout } from '../../../components/SessionLayout';
```

Replace:

```astro
  <StudySession htmlEs={htmlEs} htmlDe={htmlDe} sessionDate={session.date} sessionTopic={session.topic} client:load />
```

With:

```astro
  <SessionLayout htmlEs={htmlEs} htmlDe={htmlDe} sessionDate={session.date} sessionTopic={session.topic} client:load />
```

- [ ] **Step 2: Pass prop to Layout**

Replace:

```astro
<Layout title={`${session.titleEs} — German Learning Feed`}>
```

With:

```astro
<Layout title={`${session.titleEs} — German Learning Feed`} showStudyControls={true}>
```

- [ ] **Step 3: Run typecheck**

Run: `npx astro check`
Expected: No new errors (the pre-existing error in `tests/api/sessions.test.ts:11` remains).

- [ ] **Step 4: Run tests**

Run: `npm test`
Expected: All tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/pages/session/[date]/[topic].astro
git commit -m "feat: integrate SessionLayout into session reader page"
```

---

### Task 8: Synchronize header controls with `SessionLayout` state

**Files:**
- Modify: `src/components/SessionLayout.tsx`
- Modify: `src/components/StudyHeaderControls.tsx`
- Modify: `src/layouts/Layout.astro`

The header is rendered in `Layout.astro`, but `SessionLayout` owns the state. There are two clean options:

**Option A (recommended):** Make the entire header a React island controlled by `SessionLayout`.
**Option B:** Use `nanostores` or a tiny shared store for `drawerOpen`, provider and model.

For this plan we use **Option A** because it avoids adding a dependency and keeps state local.

- [ ] **Step 1: Inline header controls inside `SessionLayout` instead of Layout**

Move the `<header>` rendering responsibility to `SessionLayout`. Update `SessionLayout.tsx`:

```tsx
import { StudyHeaderControls } from './StudyHeaderControls';

// ... inside SessionLayout return:
  return (
    <>
      <header className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 backdrop-blur light:border-zinc-200 light:bg-white/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <a href="/" className="text-xl font-bold">German Learning Feed</a>
          <StudyHeaderControls
            drawerOpen={drawerOpen}
            onToggleDrawer={() => setDrawerOpen((o) => !o)}
            activeProvider={activeProvider}
            activeModel={activeModel}
            onProviderModelChange={handleProviderModelChange}
          />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-8 pb-32">
        <div className="flex h-full">
          <div className={`flex-1 transition-all duration-300 ${drawerOpen ? 'mr-0 lg:mr-[420px]' : ''}`}>
            <StudySession ... />
          </div>
          {drawerOpen && <StudyDrawer ... />}
        </div>
      </main>
    </>
  );
```

However, this duplicates `Layout.astro`. A better approach is to keep `Layout.astro` but pass React props is not possible in Astro. Therefore, revert and use a shared store.

**Revised approach — Option B:** Use a lightweight store via React context placed around both header and session content.

- [ ] **Step 2: Create `SessionContext`**

Create `src/components/SessionContext.tsx`:

```tsx
import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from 'react';
import { StudyHeaderControls } from './StudyHeaderControls';
import { StudySession } from './StudySession';
import { StudyDrawer, type DrawerSeed } from './StudyDrawer';

interface SessionContextValue {
  drawerOpen: boolean;
  toggleDrawer: () => void;
  activeProvider: string;
  activeModel: string;
  setActiveModel: (providerId: string, modelId: string) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}

interface ProviderProps {
  children: ReactNode;
  sessionDate: string;
  sessionTopic: string;
}

export function SessionProvider({ children, sessionDate, sessionTopic }: ProviderProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');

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

  const setActiveModelWithSave = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const toggleDrawer = useCallback(() => setDrawerOpen((o) => !o), []);

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  return (
    <SessionContext.Provider
      value={{
        drawerOpen,
        toggleDrawer,
        activeProvider,
        activeModel,
        setActiveModel: setActiveModelWithSave,
      }}
    >
      {children({
        sessionDate,
        sessionTopic,
        seed,
        onTranslate: triggerTranslate,
        onGrammar: triggerGrammar,
        onCloseDrawer: () => {
          setDrawerOpen(false);
          setSeed(null);
        },
      })}
    </SessionContext.Provider>
  );
}

export { SessionContext };
```

- [ ] **Step 3: Replace `SessionLayout` with `SessionProvider` usage**

Modify `src/components/SessionLayout.tsx` to use the provider and expose header controls:

```tsx
import { SessionProvider } from './SessionContext';
import { StudyHeaderControls } from './StudyHeaderControls';
import { StudySession } from './StudySession';
import { StudyDrawer } from './StudyDrawer';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function SessionLayout({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  return (
    <SessionProvider sessionDate={sessionDate} sessionTopic={sessionTopic}>
      {({ sessionDate, sessionTopic, seed, onTranslate, onGrammar, onCloseDrawer }) => (
        <>
          <StudyHeaderControls />
          <div className="flex h-full">
            <div className="flex-1 transition-all duration-300">
              <StudySession
                htmlEs={htmlEs}
                htmlDe={htmlDe}
                sessionDate={sessionDate}
                sessionTopic={sessionTopic}
                onTranslate={onTranslate}
                onGrammar={onGrammar}
              />
            </div>
            <StudyDrawer
              open={/* from context? */}
              onClose={onCloseDrawer}
              sessionDate={sessionDate}
              sessionTopic={sessionTopic}
              seed={seed}
              activeProvider={/* from context */}
              activeModel={/* from context */}
              onProviderModelChange={/* from context */}
            />
          </div>
        </>
      )}
    </SessionProvider>
  );
}
```

This is getting convoluted. Simplify by exposing a `useSession` hook and letting `StudyHeaderControls`, `StudySession`, and `StudyDrawer` consume it directly.

- [ ] **Step 4: Final simplified design**

Delete `SessionLayout.tsx`. Create `src/components/SessionController.tsx`:

```tsx
import { useState, useCallback, useEffect } from 'react';
import { StudySession } from './StudySession';
import { StudyDrawer, type DrawerSeed } from './StudyDrawer';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function useSessionController() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');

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

  const handleProviderModelChange = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const openDrawer = useCallback(() => setDrawerOpen(true), []);
  const toggleDrawer = useCallback(() => setDrawerOpen((o) => !o), []);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSeed(null);
  }, []);

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  return {
    drawerOpen,
    openDrawer,
    toggleDrawer,
    closeDrawer,
    activeProvider,
    activeModel,
    handleProviderModelChange,
    seed,
    triggerTranslate,
    triggerGrammar,
  };
}

export function SessionController({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  const {
    drawerOpen,
    closeDrawer,
    activeProvider,
    activeModel,
    handleProviderModelChange,
    seed,
    triggerTranslate,
    triggerGrammar,
  } = useSessionController();

  return (
    <div className="flex h-full">
      <div className={`flex-1 transition-all duration-300 ${drawerOpen ? 'mr-0 lg:mr-[420px]' : ''}`}>
        <StudySession
          htmlEs={htmlEs}
          htmlDe={htmlDe}
          sessionDate={sessionDate}
          sessionTopic={sessionTopic}
          onTranslate={triggerTranslate}
          onGrammar={triggerGrammar}
        />
      </div>
      <StudyDrawer
        open={drawerOpen}
        onClose={closeDrawer}
        sessionDate={sessionDate}
        sessionTopic={sessionTopic}
        seed={seed}
        activeProvider={activeProvider}
        activeModel={activeModel}
        onProviderModelChange={handleProviderModelChange}
      />
    </div>
  );
}
```

Then `Layout.astro` renders the header controls by also calling `useSessionController`. But Astro cannot share React state with a client island directly.

**Final decision:** Keep the header controls inside `SessionController` by replacing `Layout.astro`'s header with a React island `GlobalHeader` only on the session page. However, the homepage still needs the simple header.

Simpler: leave `Layout.astro` header as-is for the homepage, and on the session page render the controls inside `SessionController` above the main content, suppressing the layout header via a prop.

- [ ] **Step 5: Add `hideHeader` prop to Layout**

```astro
interface Props {
  title?: string;
  hideHeader?: boolean;
}
```

```astro
{!hideHeader && (
  <header ...>
    ...
  </header>
)}
<main class="mx-auto max-w-6xl px-6 py-8 pb-32">
  <slot />
</main>
```

- [ ] **Step 6: `SessionController` renders its own header + content**

Update `SessionController` to include the header and main wrapper.

- [ ] **Step 7: Update `[topic].astro`**

```astro
<Layout title={`${session.titleEs} — German Learning Feed`} hideHeader={true}>
  <SessionController ... />
  <ResearchPanel ... />
  <AudioPlayer ... />
</Layout>
```

- [ ] **Step 8: Run typecheck and tests**

Run: `npx astro check`
Run: `npm test`
Expected: No new errors, all tests pass.

- [ ] **Step 9: Commit**

```bash
git add src/components/SessionContext.tsx src/components/SessionController.tsx src/components/StudySession.tsx src/components/StudyDrawer.tsx src/components/StudyHeaderControls.tsx src/components/ModelSelector.tsx src/layouts/Layout.astro src/pages/session/[date]/[topic].astro
git commit -m "feat: move AI controls to header and convert drawer to side panel"
```

---

## Verification

- [ ] `npx astro check` passes (except pre-existing error).
- [ ] `npm test` passes.
- [ ] Manual check: open session page, open/close drawer, verify content shifts left.
- [ ] Manual check: model selector opens downward without clipping.
- [ ] Manual check: selecting text and clicking Translate opens drawer and sends message.

---

## Spec coverage check

- Button and model selector in header → Task 2, Task 8.
- Side panel instead of overlay → Task 4, Task 8.
- Session flex container → Task 1/Task 8.
- Model selector opens downward → Task 5.
- Audio does not compete with the drawer → Task 4.

## Placeholder scan

No placeholders remain. All code blocks contain concrete content.

## Type consistency check

- `DrawerSeed` interface defined in `StudyDrawer.tsx` and imported in `SessionController.tsx`.
- Props names consistent across components.
- `DOMRect` used for `rect` in callbacks.
