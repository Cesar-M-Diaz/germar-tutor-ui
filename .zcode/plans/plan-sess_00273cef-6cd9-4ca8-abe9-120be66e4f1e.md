## Cloze Deletion — frases con hueco desde el texto que lees

Añade un modo de tarjeta cloze a `/practice`: cuando guardas una palabra que tiene una oración completa alrededor, la práctica te muestra la oración con la palabra huequeada y debes recordarla desde el contexto (no desde el aislamiento). Las palabras sin oración siguen siendo flashcards simples.

### Decisiones (de tus respuestas)
- **Origen del cloze:** extraer del texto al guardar (del `Range` DOM). Sin IA.
- **Modelo:** columna `cloze_sentence` opcional. Con oración → cloze; sin oración → flashcard simple.

---

### 1. Extracción de la oración — `src/lib/cloze.ts` (nuevo)
Función **pura y testeable** que toma el texto completo del bloque contenedor + la palabra seleccionada y devuelve `{ sentence, marked }` o `null`:
```ts
export function buildCloze(blockText: string, word: string): { cloze_sentence: string } | null
```
- Trocea `blockText` por terminadores de oración (`. ! ?` seguidos de espacio/salto, respetando abreviaturas comunes alemanas mínimas).
- Selecciona la oración que contiene la **primera ocurrencia** (case-insensitive) de `word`.
- Devuelve la oración con la palabra marcada en formato Anki: `Die beschleunigte {{Rechenleistung}} ist wichtig.`
- Si no encuentra la palabra en ninguna oración válida (longitud mínima), devuelve `null` → el caller no guarda cloze_sentence.

El helper de DOM que obtiene el `blockText` desde el `Range` vive en el componente (no es testeable sin DOM): subir desde `range.startContainer` hasta el elemento de bloque (`<p>`, `<li>`, `<td>`, o `display:block`), leer `textContent`.

### 2. Captura al guardar — `StudySession.tsx`
`handleSave` actualmente envía `{ word, session_date, session_topic }`. Cambia a:
- Extraer `blockText` del `sel.range` (helper DOM local).
- Llamar `buildCloze(blockText, sel.text)`.
- Enviar `cloze_sentence` en el body del POST si `buildCloze` devuelve valor.

### 3. Migración BD — `src/lib/database.ts`
- `SCHEMA_SQL`: añade `cloze_sentence TEXT` a la tabla (BDs nuevas).
- Migración `user_version` v2: `ALTER TABLE vocabulary ADD COLUMN cloze_sentence TEXT` (con check de existencia, igual que v1).

### 4. Tipos — `src/types/vocabulary.ts`
- `Vocabulary`: añade `cloze_sentence: string | null`.
- `NewVocabulary`: añade `cloze_sentence?: string`.

### 5. Lib vocabulary — `src/lib/vocabulary.ts`
- `insertWord`: persistir `input.cloze_sentence ?? null` y devolverlo en el objeto retornado.

### 6. API — `src/pages/api/vocabulary/index.ts`
Sin cambios de código: ya pasa `body` entero a `insertWord`, así que `cloze_sentence` fluye solo al añadirlo a `NewVocabulary`.

### 7. UI — `PracticeDeck.tsx`
Detecta `current.cloze_sentence`:
- **Si existe → modo cloze:** front muestra la oración con `_____` en lugar de `{{word}}`; back revela la palabra + traducción + nota (igual que ahora).
- **Si no → flashcard simple:** comportamiento actual (palabra → revelar).
Renderiza el hueco reemplazando `{{...}}` por un `<span>` subrayado vacío (front) o la palabra (back).

### 8. Tests
- **`tests/lib/cloze.test.ts`** (nuevo): casos puros — oración simple con la palabra → marca correcto; palabra no presente → null; múltiples oraciones → selecciona la correcta; abreviatura como "Dr." no parte la oración mal.
- **`tests/lib/database.test.ts`**: `cloze_sentence` en `table_info`; migración v2 sobre BD legacy.
- **`tests/lib/vocabulary.test.ts`**: `insertWord` con `cloze_sentence` lo persiste y devuelve.
- **`tests/api/vocabulary.test.ts`**: POST con `cloze_sentence` → 201 y el campo vuelve.

### 9. Verificación
- `npx astro check` → 0 errors/warnings/hints.
- `npm test` → verde (67 existentes + nuevos).
- Commit único: `feat: cloze-deletion cards from in-text context`.

### Archivos
- **Nuevos:** `src/lib/cloze.ts`, `tests/lib/cloze.test.ts`
- **Modificados:** `src/lib/database.ts`, `src/lib/vocabulary.ts`, `src/types/vocabulary.ts`, `src/components/StudySession.tsx`, `src/components/PracticeDeck.tsx`, `tests/lib/database.test.ts`, `tests/lib/vocabulary.test.ts`, `tests/api/vocabulary.test.ts`