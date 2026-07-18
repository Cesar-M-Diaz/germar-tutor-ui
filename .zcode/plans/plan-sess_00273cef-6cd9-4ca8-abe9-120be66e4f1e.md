## Comprensión auditiva — página /comprehension con 3 modos

Una página `/comprehension` aparte (como `/practice`) con selección de sesión y parte de audio, y **tres modos seleccionables** por el usuario:

1. **Preguntas abiertas** — la IA genera 3-4 preguntas en español sobre el contenido; el usuario responde por escrito; la IA evalúa y corrige cada respuesta.
2. **Multiple-choice / Vero-Falso** — la IA genera afirmaciones estructuradas (JSON) basadas en el audio; autoevaluación objetiva.
3. **Dictado por frases** — la IA reproduce una frase del audio, el usuario la escribe, el sistema compara token-a-token (sin IA, usa los cues directamente).

### Fuente de datos clave
El campo `text` del `.cues.json` (texto alemán completo de cada parte) alimenta los tres modos. Reutilizo `loadAudioCues` (ya existe) para obtenerlo server-side.

---

### 1. Endpoints nuevos (`src/pages/api/comprehension/`)

**`generate-questions.ts`** — POST no-streaming con `generateText` (Vercel AI SDK). Body: `{ date, topic, part, mode, providerId, modelId }`. Server-side:
- `loadAudioCues(outputDir, date, topic, 'partN')` → texto alemán de esa parte.
- Prompt modo-dependiente:
  - `mode: 'open'` → "Genera 3 preguntas de comprensión en español sobre este texto. Devuelve JSON `{ questions: string[] }`".
  - `mode: 'mc'` → "Genera 4 afirmaciones de verdadero/falso basadas en el texto. Devuelve JSON `{ items: [{ statement, answer: true|false, explanation }] }`".
- Devuelve el JSON parseado como Response (status 200) o error 400/502. Uso `generateText` (no `streamText`) porque quiero JSON estructurado, no un stream.

**`evaluate-answer.ts`** — POST para el modo abierto. Body: `{ question, userAnswer, germanText, providerId, modelId }`. Devuelve `{ correct: boolean, feedback: string }`. Un round-trip por pregunta (la IA evalúa la respuesta del usuario contra el texto fuente).

No hay endpoint nuevo para dictado: el cliente compara token-a-token contra `cue.text` localmente.

### 2. Cliente de IA — `src/lib/comprehension.ts` (nuevo)
Helpers de cliente para `fetch` a los endpoints anteriores con tipado. Sin lógica de negocio, solo I/O.

### 3. UI — `src/components/ComprehensionView.tsx` (nuevo island)

**Layout superior (siempre visible):**
- Selector de sesión (dropdown con las sesiones que tienen audio).
- Selector de parte (part1/part2/...).
- Selector de modo (3 botones: Preguntas / V-F / Dictado).
- Botón "Generar ejercicio" (para modos IA) o arranque directo (dictado).
- Reproductor mínimo (play/pausa + seek + velocidad 0.75×) — reutilizo el patrón del AudioPlayer pero simplificado, SIN transcripción visible (el punto es escuchar).

**Modo Preguntas abiertas:**
- Tras "Generar": lista de preguntas, cada una con un `<textarea>` para responder.
- Botón "Evaluar" por pregunta → llama a `/evaluate-answer` → muestra feedback (correcto/incorrecto + corrección).
- Estado de carga por pregunta.

**Modo Multiple-choice / V-F:**
- Tras "Generar": lista de afirmaciones, cada una con botones Verdadero / Falso.
- El usuario responde todas, luego "Comprobar" → revela respuestas correctas + explicación por ítem.
- Score al final (X de N).

**Modo Dictado por frases:**
- Sin IA. Toma `cues` (oraciones) de la parte seleccionada, baraja.
- Muestra el botón "▶ Reproducir oración" (seek al offset de la cue + play) y un `<input>`.
- Al "Comprobar": comparación token-a-token (normaliza: minúsculas, quita puntuación, divide por espacios). Muestra la frase correcta con las palabras acertadas en verde y las erróneas en rojo.
- Botón "Siguiente oración" → pasa a otra.
- Score acumulado.

### 4. Página — `src/pages/comprehension.astro` (nuevo)
SSR: lista las sesiones con audio y las pasa como prop al island. Lee el modelo activo de `localStorage` ya no es posible server-side, así que el island lo lee client-side al montar (mismo patrón que SessionContext).

### 5. Link en la home
Añado un botón "Comprensión" junto a "Practicar" en `index.astro`.

### 6. Tipos — `src/types/comprehension.ts` (nuevo)
```ts
type ComprehensionMode = 'open' | 'mc' | 'dictation';
interface OpenQuestion { id: string; question: string; }
interface MCItem { id: string; statement: string; answer: boolean; explanation: string; }
interface DictationResult { tokens: { word: string; correct: boolean }[]; accuracy: number; }
```

### 7. Tests
- **`tests/api/comprehension.test.ts`** — mock del modelo (patrón del chat.test existente) para `generate-questions` (open y mc) y `evaluate-answer`. Verifica que el JSON parseado tiene la forma esperada y que los errores 400/502 se manejan.
- **`tests/lib/comprehension.test.ts`** (si extraigo comparación token de dictado) — función pura `compareTokens(userInput, expected)` → `DictationResult`. Casos: igualdad exacta, mayúsculas, puntuación, palabra faltante, palabra extra.
- DB/feed: sin cambios.

### 8. Verificación
- `npx astro check` → 0 errors/warnings/hints.
- `npm test` → verde.
- Validación Playwright contra dev server: la página carga, selector de sesión funciona, el modo dictado (que no requiere API key) funciona end-to-end.

### Decisiones de diseño
- **No reutilizo `/api/chat`** — su `buildSystemPrompt` inyecta la sesión entera y es tutor-focused. Un endpoint dedicado con `generateText` (no streaming) es más limpio para JSON estructurado.
- **Dictado sin IA** — más rápido, sin latencia ni coste, y la mecánica es ortografía + listening (la comparación token-a-token es determinista).
- **Modo dentro de la sesión descartado** — pediste página aparte, así no compite con el lector.
- El reproductor de `/comprehension` es **mínimo y sin transcripción** — el ejercicio es escuchar, no leer.

### Archivos
- **Nuevos:** `src/pages/api/comprehension/generate-questions.ts`, `src/pages/api/comprehension/evaluate-answer.ts`, `src/pages/comprehension.astro`, `src/components/ComprehensionView.tsx`, `src/lib/comprehension.ts`, `src/types/comprehension.ts`, tests asociados.
- **Modificados:** `src/pages/index.astro` (link).