## Administrador de vocabulario — página `/vocab`

Una página nueva `/vocab` (junto a `/practice` y `/comprehension`) para ver **todas** las palabras guardadas, distinguir las que ya están aprendidas, y borrarlas.

### Sin cambios de API ni de DB
Reuso lo que ya existe — **no toco endpoints ni schema**:
- `GET /api/vocabulary` (sin params) → lista global (ya devuelve `Vocabulary[]` con todos los campos SRS).
- `DELETE /api/vocabulary/[id]` → ya existe, devuelve 204.

El criterio de **"aprendida" se deriva del intervalo SM-2** (no hay campo de status, y añadirlo requeriría migración sin beneficio real):
- **Aprendida**: `interval_days >= 21` (convención Anki "mature"; con `good`/ease 2.5 se alcanza al 4º repaso → 38 días).
- **Aprendiendo**: todo lo demás (nunca repasada o intervalo < 21).

> Si prefieres otro umbral (p. ej. `repetitions >= 3`, o `>= 14` días), dímelo en la aprobación — es un número en un helper.

### Archivos

**1. `src/lib/vocabulary.ts`** (modificado) — añado un helper puro:
```ts
export const LEARNED_INTERVAL_DAYS = 21;
export function isLearned(v: Vocabulary): boolean {
  return v.interval_days >= LEARNED_INTERVAL_DAYS;
}
```
Sin consultas nuevas; el filtrado va en el cliente (la lista es personal, decenas/centenas de tarjetas — cliente-side es simple y suficiente).

**2. `src/components/VocabManager.tsx`** (nuevo island) — recibe `initialWords: Vocabulary[]` (pre-renderizado del server, como `PracticeDeck`). Estructura:
- **Header de conteos**: total · aprendiendo · aprendidas (calculados de la lista).
- **Buscador** (filtra por palabra/traducción) + **pestañas**: Todas / Aprendiendo / Aprendidas.
- **Lista de tarjetas**, cada una:
  - Palabra (de) + traducción (es) + contexto (si hay).
  - Badge de sesión (`fecha · topic`) y badge de estado: `✓ Aprendida` (verde, si `isLearned`) o `Aprendiendo`.
  - Info SRS compacta: `intervalo Xd · reps N · próxima: <fecha relativa>` (o "sin repasar" si `due_at` es null).
  - **Botón Eliminar** con confirmación inline de dos pasos (click "Eliminar" → cambia a "¿Seguro?" → segundo click borra). Evita modal y previene borrados accidentales.
- **Delete optimista**: `DELETE /api/vocabulary/${id}` → quito la tarjeta del estado local; si falla, la reintegro y muestro error.
- Orden: por `created_at DESC` (más recientes arriba).

**3. `src/pages/vocab.astro`** (nueva) — SSR, patrón idéntico a `practice.astro`:
```astro
const words = getAllWords(getDb());
---
<Layout title="Vocabulario — German Learning Feed">
  <a href="/">← Volver al inicio</a>
  <h1>Vocabulario</h1>
  <VocabManager initialWords={words} client:load />
</Layout>
```

**4. `src/pages/index.astro`** (modificada) — añado botón de nav **"Vocabulario"** (con badge del total) entre Comprensión y Practicar, siguiendo el mismo estilo.

**5. `tests/lib/vocabulary.test.ts`** (nuevo) — tests del helper `isLearned`: interval 0 → false, 20 → false, 21 → true, 38 → true; y que `getAllWords`/`deleteWord` siguen funcionando (cubren la integración del admin).

### Decisiones de diseño
- **Sin campo "aprendida" persistente** — se deriva. Si la convención cambia, se edita una constante. Evita migración y datos inconsistentes.
- **Sin paginación** por ahora (la lista personal es pequeña); si crece, reuso el patrón de `SessionList`.
- **Confirmación inline** de borrado en vez de `window.confirm` (mejor UX, consistente con el estilo táctil).
- **Pre-render server-side** de la lista para render instantáneo (sin flash de carga), igual que `/practice`.
- **StatsPanel no se toca** (ya muestra totalWords/totalReviews); el admin muestra su propio desglose aprendidas/aprendiendo.

### Verificación
- `npx astro check` → 0 errors/warnings/hints.
- `npm test` → verde (incluye los tests nuevos de `isLearned`).
- Playwright contra dev server: `/vocab` carga, las pestañas filtran, el badge "Aprendida" aparece solo en palabras con `interval_days >= 21`, y borrar quita la tarjeta (verifico que el conteo y la lista se actualizan).