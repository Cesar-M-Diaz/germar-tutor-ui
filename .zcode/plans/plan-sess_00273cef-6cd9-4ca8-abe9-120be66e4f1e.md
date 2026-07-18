## Shadowing con sincronización automática — fase Hermes

Hermes produce audio con `edge-tts` (`de-DE-KatjaNeural`). Esa librería emite eventos `SentenceBoundary` con timestamps precisos (unidades de 100ns). Aprovechando eso, generamos un sidecar `.cues.json` por cada parte de audio con la alineación oración→tiempo. Esto habilita la UI de shadowing tipo karaoke en germar-tutor-ui (fase posterior).

Granularidad: **por oración** (no por palabra — la versión 7.2.7 de edge-tts recortó los WordBoundary). Es la granularidad correcta para shadowing clásico.

### Validación ya hecha
- `edge_tts.Communicate(text, voice).stream()` emite `SentenceBoundary` con `offset`/`duration`/`text`.
- Divisor correcto: **10,000,000** (ticks de 100ns → segundos). Verificado contra `ffprobe`.
- Venv de hermes: `~/.hermes/hermes-agent/venv/bin/python`.

---

### 1. Script nuevo — `~/.hermes/scripts/generate_german_audio_cued.py`

Reemplaza funcionalmente a `generate_german_audio.py` (que queda intacto por compatibilidad). Recibe:
```
python generate_german_audio_cued.py "<texto alemán>" /ruta/salida.ogg [/ruta/salida.cues.json]
```
- Hace streaming de `edge-tts`, captura chunks de audio + eventos `SentenceBoundary`.
- Escribe el `.ogg` (igual que antes).
- Escribe el `.cues.json` (si se pasó path, o lo infiere cambiando `.ogg`→`.cues.json`).

**Formato del `.cues.json`:**
```json
{
  "voice": "de-DE-KatjaNeural",
  "text": "Texto alemán completo que se sintetizó...",
  "cues": [
    { "offset": 0.10, "duration": 3.40, "text": "Die beschleunigte Rechenleistung ist wichtig." },
    { "offset": 3.45, "duration": 2.06, "text": "Das ist ein Beispiel." }
  ]
}
```
- `offset`/`duration` en **segundos** (ya convertidos).
- `text` = el texto fuente completo que se pasó (para que la UI lo renderice sin re-leer el `.md` y sepa exactamente qué se sintetizó).

### 2. Script de regeneración — `~/.hermes/scripts/regenerate_audio_cues.py`

Regenera los audios antiguos a partir de los `.md` existentes. Uso:
```
python regenerate_audio_cues.py [--feed-dir DIR] [--session YYYY-MM-DD-tema] [--dry-run]
```
- Por defecto procesa todo `$FEED_OUTPUT_DIR` (o `~/.hermes/cron/output/german-news-feed`).
- `--session` limita a una sesión concreta.
- Para cada sesión:
  1. Lee `<date>-<topic>-de.md`, le quita la cabecera markdown (`#`), deja texto plano.
  2. Trocea en **N partes balanceadas** (~2000-2500 chars cada una, cortando en límite de oración — reutiliza la misma heurística que mi `splitSentences` de germar-tutor-ui, reimplementada en Python porque es otro repo).
  3. Para cada parte `i`: genera `part{i}.ogg` + `part{i}.cues.json` llamando a la lógica del script #1.
  4. **Backup de los `.ogg` viejos** a `.ogg.bak` antes de sobreescribir (reversible).
  5. Si ya existe `part{i}.cues.json`, lo salta (idempotente) salvo `--force`.
- `--dry-run` lista qué haría sin tocar nada.

### 3. Actualización del prompt del cron — `~/.hermes/scripts/german-news-feed-prompt.md`

Modificar el **Paso 5** para que el agente use el script cued en vez del CLI `edge-tts` directo, y genere los `.cues.json` junto a cada parte. Como el agente ya trocea el texto en partes multipart, el cambio es: por cada parte, llamar a `generate_german_audio_cued.py "<texto de la parte>" "<...partN.ogg>" "<...partN.cues.json>"`.

(Edición pequeña y clara del prompt — lo presento en la implementación.)

### 4. Validación real antes de considerar hecho
- Regenerar **una sesión real** (la más reciente, `2026-07-17-llm-hardware`) con `--session`.
- Verificar con `ffprobe` que la duración de cada `.ogg` cuadra con el último `offset+duration` de su `.cues.json`.
- Spot-check: reproducir y confirmar que la oración marcada en X segundos coincide.
- Confirmar que `germar-tutor-ui` podría leer el `.cues.json` (lo consumirá en la fase UI posterior — no en este plan).

### 5. Qué NO incluye este plan
- **No toca germar-tutor-ui.** La UI de shadowing es la fase siguiente, después de validar que los cues son precisos.
- No borra `generate_german_audio.py` (compatibilidad).
- No cambia el formato de los `.md` ni del `.last-session.json`.

### Archivos
- **Nuevos:** `~/.hermes/scripts/generate_german_audio_cued.py`, `~/.hermes/scripts/regenerate_audio_cues.py`
- **Modificados:** `~/.hermes/scripts/german-news-feed-prompt.md` (Paso 5)
- **Generados (datos):** `<feed>/YYYY-MM-DD-tema-partN.cues.json` + `.ogg` regenerados (con `.bak` de los viejos)