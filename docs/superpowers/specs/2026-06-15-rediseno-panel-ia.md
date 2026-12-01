# Spec: Redesign of the AI panel in the reading session

**Date:** 2026-06-15  
**Branch:** `feat/highlighting-and-ai-tutor`  
**Author:** opencode

## Context

The current bilingual reader includes an AI drawer (`StudyDrawer`) that renders as a fixed overlay on the right. This causes two visual problems:

1. The drawer covers part of the text and the audio player.
2. The model selector (`ModelSelector`) is inside the drawer and, because it opens upward (`bottom-full`), it is partly hidden behind the drawer's top edge.

## Goal

Move the assistant control to the global header, turn the drawer into a side panel that pushes the content aside, and fix how the model selector opens.

## Design decisions

### 1. Button and selector in the header

- The "Abrir asistente de estudio" (open study assistant) button and the model selector will move to the header of `Layout.astro`.
- The selector will show the active model (`provider:model`) and open downward, with enough available space.
- Both controls will be a single React island (`StudyHeaderControls`) to share the provider/model/drawer state.

### 2. Side panel instead of an overlay

- `StudyDrawer` will stop using `fixed` + a semi-transparent overlay.
- It will become a flexible side panel (`flex-shrink-0`) inside the main container of the session page.
- When open, the reader and the player will shift left and shrink in width.
- When closed, the reader takes the full available width.

### 3. Session container

- The `[date]/[topic].astro` page will wrap the reader and the drawer in a `div` with `display: flex`.
- The research panel (`ResearchPanel`) and the audio player will stay inside the main column.
- The audio stays fixed at the bottom, but it no longer competes with the drawer.

## Affected components

| File | Change |
|------|--------|
| `src/layouts/Layout.astro` | Will include `<StudyHeaderControls client:load />` before the `ThemeToggle`. |
| `src/components/StudyHeaderControls.tsx` | New island: assistant button + `ModelSelector` sharing state. |
| `src/components/StudySession.tsx` | Will stop rendering the manual button and the selector; will receive `drawerOpen` and the callbacks via props/context. |
| `src/components/StudyDrawer.tsx` | Will stop being `fixed`/an overlay; will use `h-full`, `w-[420px]`, `border-l`. |
| `src/pages/session/[date]/[topic].astro` | Will wrap `StudySession` + `StudyDrawer` in a flex layout. |
| `src/components/ModelSelector.tsx` | Adjust the dropdown position so it opens downward (`top-full mt-1`). |

## Expected behavior

- When the page loads, the chat is closed and the reader takes the full width.
- When the header button is pressed, the chat opens on the right and the content shrinks smoothly.
- Selecting text and pressing "Traducir" / "Gramática" (translate / grammar) automatically opens the chat and sends the message.
- The model selector expands fully downward from the header, without being cut off.
- The audio player stays visible and accessible at all times.

## Technical notes

- `useState` cannot be used in `[topic].astro` (Astro server), so a React parent component (`SessionLayout`) will be created to contain `StudyHeaderControls`, `StudySession` and `StudyDrawer`.
- `SessionLayout` centralizes `drawerOpen`, `activeProvider` and `activeModel`, and passes them to its children as props.
- Alternative: use `nanostores` or custom events. A React parent component is preferred to keep things simple.

## Pending validation

- [ ] Check that the selector is not cut off on small screens.
- [ ] Confirm that the audio player does not end up behind the side panel.
- [ ] Review the smooth width transition of the reader.

## Related

- `AGENTS.md` — project conventions.
- `handoff.md` — previous context for the highlighting + AI tutor feature.
