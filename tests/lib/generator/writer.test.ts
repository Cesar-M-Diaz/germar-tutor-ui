import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateText } from 'ai';
import {
  analyzeMarkdown,
  countWords,
  translateToGerman,
  writeSpanish,
} from '../../../src/lib/generator/writer';
import type { ResearchResult } from '../../../src/lib/generator/research';
import type { GenerationTopic } from '../../../src/types/generation';

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, generateText: vi.fn() };
});

const topic: GenerationTopic = {
  id: 't1',
  name: 'LLM Hardware',
  slug: 'llm-hardware',
  instructions: '',
  days: [5],
  enabled: true,
  created_at: 0,
  updated_at: 0,
};

const research: ResearchResult = {
  notes: '- Inkling 2 Mini salió el 20 de noviembre (https://www.example.com/a).',
  sources: [
    { title: 'Inkling 2 Mini', outlet: 'Example Medio', publishedAt: '2026-11-20T00:00:00.000Z', url: 'https://www.example.com/a' },
  ],
  queries: ['Inkling'],
};

/** Markdown español con `sections` secciones y al menos `words` palabras. */
function spanishMd(sections = 2, words = 520): string {
  const sentence = 'La compañía presentó cifras concretas sobre el modelo en Berlín y en Madrid.';
  const perSection = Math.ceil(words / sections / 12);
  const body = Array.from({ length: sections }, (_, i) =>
    `### Noticia ${i + 1}\n\n${Array.from({ length: perSection }, () => sentence).join(' ')}`,
  ).join('\n\n');
  return `# Hardware y modelos locales\n## Subtítulo informativo\n\n${body}\n`;
}

const GERMAN_MD = [
  '# Lokale Modelle',
  '## Untertitel der Woche',
  '',
  '### Erster Abschnitt',
  '',
  'Die Firma zeigte neue Zahlen. Obwohl die Lage ernst ist, bleibt die Wirtschaft stabil.',
  '',
  '### Zweiter Abschnitt',
  '',
  'Der Minister sagte, dass die Preise steigen werden.',
].join('\n');

const GRAMMAR_3 = [
  { example: 'Obwohl die Lage ernst ist, bleibt die Wirtschaft stabil.', explanation: 'Obwohl = aunque; verbo al final.' },
  { example: 'Der Minister sagte, dass die Preise steigen werden.', explanation: 'Subordinada con dass.' },
  { example: 'Diese Frase no existe en el texto.', explanation: 'Debe descartarse.' },
];

function reply(payload: unknown): { text: string } {
  return { text: typeof payload === 'string' ? payload : JSON.stringify(payload) };
}

beforeEach(() => {
  vi.mocked(generateText).mockReset();
});

describe('countWords and analyzeMarkdown', () => {
  it('cuenta palabras sin marcas de Markdown', () => {
    expect(countWords('# Título\n\n### Sección\n\nUno dos tres → cuatro.')).toBe(6);
  });

  it('detecta título, subtítulo y secciones', () => {
    expect(analyzeMarkdown(spanishMd(2)).problem).toBeNull();
    expect(analyzeMarkdown('# Solo título\n\n### A\n\nx\n### B\n\ny').problem).toMatch(/subtítulo/);
    expect(analyzeMarkdown('## Sin título\n### A\n### B').problem).toMatch(/título/);
    expect(analyzeMarkdown('# T\n## S\n### A\n').problem).toMatch(/al menos 2 secciones/);
    expect(analyzeMarkdown('# T\n### A\n## S\n### B\n').problem).toMatch(/antes de las secciones/);
  });
});

describe('writeSpanish', () => {
  it('devuelve el Markdown validado en el primer intento', async () => {
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: spanishMd(2) }) as never);
    const logs: string[] = [];
    const md = await writeSpanish({ model: {} as never, topic, research, log: (l) => logs.push(l) });

    expect(md).toBe(spanishMd(2).trim());
    expect(generateText).toHaveBeenCalledTimes(1);
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('Usa SOLO hechos');
    expect(call.messages[0].content).toContain('<notas>');
    expect(call.messages[0].content).toContain(research.notes);
    expect(logs.some((line) => line.startsWith('Texto en español:'))).toBe(true);
  });

  it('reintenta una vez con el motivo cuando el texto es demasiado corto', async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce(reply({ markdown: '# Corto\n## Sub\n### A\n\nMuy poco texto.\n### B\n\nOtro.' }) as never)
      .mockResolvedValueOnce(reply({ markdown: spanishMd(2) }) as never);

    const md = await writeSpanish({ model: {} as never, topic, research, log: () => {} });
    expect(md).toContain('# Hardware y modelos locales');
    expect(generateText).toHaveBeenCalledTimes(2);

    const retry = vi.mocked(generateText).mock.calls[1][0] as any;
    expect(retry.messages).toHaveLength(3);
    expect(retry.messages[1].role).toBe('assistant');
    expect(retry.messages[2].content).toMatch(/palabras; el mínimo es 500/);
  });

  it('reintenta si la respuesta no es JSON', async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: 'Aquí tienes el texto, sin JSON.' } as never)
      .mockResolvedValueOnce(reply({ markdown: spanishMd(2) }) as never);
    await expect(writeSpanish({ model: {} as never, topic, research, log: () => {} })).resolves.toContain('# ');
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('falla con un mensaje en español si el segundo intento también es inválido', async () => {
    vi.mocked(generateText).mockResolvedValue(reply({ markdown: '# Sin secciones' }) as never);
    await expect(writeSpanish({ model: {} as never, topic, research, log: () => {} })).rejects.toThrow(
      /El modelo no devolvió un texto en español válido/,
    );
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('acepta el JSON envuelto en un bloque de código', async () => {
    const wrapped = '```json\n' + JSON.stringify({ markdown: spanishMd(2) }) + '\n```';
    vi.mocked(generateText).mockResolvedValueOnce({ text: wrapped } as never);
    await expect(writeSpanish({ model: {} as never, topic, research, log: () => {} })).resolves.toBeTypeOf('string');
  });
});

describe('translateToGerman', () => {
  const es = '# Titel\n## Untertitel\n\n### A\n\nx\n\n### B\n\ny\n';
  const esTwoSections = spanishMd(2);

  it('filtra ejemplos que no aparecen literalmente, añade la sección de gramática y la marca', async () => {
    vi.mocked(generateText).mockResolvedValueOnce(
      reply({ markdown: GERMAN_MD, grammar: GRAMMAR_3 }) as never,
    );
    const result = await translateToGerman({
      model: {} as never,
      spanishMd: esTwoSections,
      level: 'B1-B2',
      log: () => {},
    });

    expect(result.grammar.map((g) => g.example)).toEqual([GRAMMAR_3[0].example, GRAMMAR_3[1].example]);
    expect(result.markdown.startsWith('# Lokale Modelle\n## Untertitel der Woche')).toBe(true);
    expect(result.markdown).toContain('## 📐 GRAMMATIK DEUTSCH');
    expect(result.markdown).toContain(`1. "${GRAMMAR_3[0].example}"\n   → ${GRAMMAR_3[0].explanation}`);
    expect(result.markdown).toContain(`2. "${GRAMMAR_3[1].example}"`);
    expect(result.markdown.endsWith('\n')).toBe(true);
    expect(result.markdown.match(/GRAMMATIK DEUTSCH/g)).toHaveLength(1);

    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('Nivel del alemán: B1-B2');
  });

  it('quita una sección de gramática que el modelo haya puesto dentro de markdown', async () => {
    const withGrammar = `${GERMAN_MD}\n\n## 📐 GRAMMATIK DEUTSCH\n\n1. "basura"`;
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: withGrammar, grammar: GRAMMAR_3 }) as never);
    const result = await translateToGerman({ model: {} as never, spanishMd: esTwoSections, level: 'B1-B2', log: () => {} });
    expect(result.markdown).not.toContain('basura');
    expect(result.markdown.match(/GRAMMATIK DEUTSCH/g)).toHaveLength(1);
  });

  it('reintenta si el número de secciones no coincide con el español', async () => {
    const threeSections = '# Titel\n## Untertitel\n\n### A\n\nText eins.\n\n### B\n\nText zwei.\n\n### C\n\nText drei.';
    vi.mocked(generateText)
      .mockResolvedValueOnce(reply({ markdown: threeSections, grammar: GRAMMAR_3 }) as never)
      .mockResolvedValueOnce(reply({ markdown: GERMAN_MD, grammar: GRAMMAR_3 }) as never);
    const result = await translateToGerman({ model: {} as never, spanishMd: esTwoSections, level: 'B1-B2', log: () => {} });
    expect(result.grammar.length).toBeGreaterThan(0);
    const retry = vi.mocked(generateText).mock.calls[1][0] as any;
    expect(retry.messages[2].content).toMatch(/tiene 3 secciones "### "; el español tiene 2/);
  });

  it('falla si ningún ejemplo gramatical aparece literalmente tras el reintento', async () => {
    const bad = reply({ markdown: GERMAN_MD, grammar: [{ example: 'Nada que ver.', explanation: 'x' }] });
    vi.mocked(generateText).mockResolvedValue(bad as never);
    await expect(
      translateToGerman({ model: {} as never, spanishMd: esTwoSections, level: 'B1-B2', log: () => {} }),
    ).rejects.toThrow(/ningún ejemplo de "grammar" aparece literalmente/);
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('usa el texto español para contar secciones de referencia', () => {
    expect(analyzeMarkdown(es).sections).toBe(2);
  });
});
