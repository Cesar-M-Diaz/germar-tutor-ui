#!/usr/bin/env python3
"""Sintetiza texto alemán con edge-tts y escribe el audio y su sidecar de alineación.

Uso (el texto va por stdin, nunca por argumentos):
    echo "Texto en alemán." | python tts_edge.py <salida.ogg> <salida.cues.json>

- Audio: los bytes que devuelve edge-tts (MP3; el contrato del feed lo guarda como .ogg).
- Sidecar: {"voice", "text", "cues": [{"offset", "duration", "text"}]} con offset y
  duration en segundos, a partir de los eventos SentenceBoundary de edge-tts.
- Voz: TTS_VOICE (por defecto de-DE-KatjaNeural).

Códigos de salida: 0 correcto; 1 fallo de síntesis o de escritura; 2 uso incorrecto o
texto vacío; 3 edge-tts no instalado. Los errores se escriben en stderr.
"""
import asyncio
import json
import os
import sys
from pathlib import Path

DEFAULT_VOICE = "de-DE-KatjaNeural"
# edge-tts expresa offset y duration en ticks de 100 ns (10^7 por segundo).
TICKS_PER_SECOND = 10_000_000


def fail(message, code=1):
    print(f"tts_edge: {message}", file=sys.stderr)
    sys.exit(code)


async def synthesize(text, voice):
    """Devuelve (bytes de audio, lista de cues) para el texto dado."""
    import edge_tts  # noqa: PLC0415 (import diferido: un ImportError se informa con un mensaje claro)

    communicate = edge_tts.Communicate(text, voice)
    audio = bytearray()
    cues = []
    async for chunk in communicate.stream():
        kind = chunk.get("type")
        if kind == "audio":
            audio.extend(chunk["data"])
        elif kind == "SentenceBoundary":
            cues.append(
                {
                    "offset": round(chunk["offset"] / TICKS_PER_SECOND, 3),
                    "duration": round(chunk["duration"] / TICKS_PER_SECOND, 3),
                    "text": chunk["text"],
                }
            )
    return bytes(audio), cues


def main(argv):
    if len(argv) != 3:
        fail("uso: tts_edge.py <salida.ogg> <salida.cues.json> (texto por stdin)", code=2)
    audio_path = Path(argv[1])
    cues_path = Path(argv[2])

    text = sys.stdin.buffer.read().decode("utf-8")
    if not text.strip():
        fail("el texto de entrada (stdin) está vacío", code=2)
    voice = os.environ.get("TTS_VOICE", "").strip() or DEFAULT_VOICE

    try:
        audio, cues = asyncio.run(synthesize(text, voice))
    except ImportError as exc:
        fail(f"edge-tts no está instalado en este intérprete ({exc}); pip install edge-tts", code=3)
    except Exception as exc:  # noqa: BLE001 (cualquier fallo de red o del servicio)
        fail(f"la síntesis falló: {type(exc).__name__}: {exc}")

    if not audio:
        fail("edge-tts no devolvió audio")
    if not cues:
        fail("edge-tts no devolvió eventos SentenceBoundary (sin alineación)")

    payload = {"voice": voice, "text": text, "cues": cues}
    try:
        audio_path.parent.mkdir(parents=True, exist_ok=True)
        cues_path.parent.mkdir(parents=True, exist_ok=True)
        audio_path.write_bytes(audio)
        cues_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError as exc:
        fail(f"no se pudo escribir la salida: {exc}")

    total = cues[-1]["offset"] + cues[-1]["duration"]
    print(f"audio={audio_path} bytes={len(audio)} cues={len(cues)} cubierto={total:.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
