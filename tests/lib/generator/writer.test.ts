import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateText } from 'ai';
import {
  analyzeMarkdown,
  countWords,
  MIN_REFERENCE_WORDS,
  translateGermanToReference,
  translateToGerman,
  writeReferenceArticle,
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

/** Markdown inglés con `sections` secciones y al menos `words` palabras. */
function englishReferenceMd(sections = 2, words = 520): string {
  const sentence = 'The company presented concrete figures about the model in Berlin and in Madrid.';
  const perSection = Math.ceil(words / sections / 14);
  const body = Array.from({ length: sections }, (_, i) =>
    `### Story ${i + 1}\n\n${Array.from({ length: perSection }, () => sentence).join(' ')}`,
  ).join('\n\n');
  return `# Local hardware and models\n## An informative subtitle\n\n${body}\n`;
}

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

describe('writeReferenceArticle (idioma base inglés)', () => {
  it('escribe el resumen con el prompt inglés y las etiquetas en inglés', async () => {
    const english = englishReferenceMd(2);
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: english }) as never);

    const logs: string[] = [];
    const md = await writeReferenceArticle({
      model: {} as never,
      topic,
      research,
      baseLanguage: 'en',
      log: (line) => logs.push(line),
    });

    expect(md).toBe(english.trim());
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('English-language news daily');
    expect(call.system).toContain('Minimum 500 words');
    expect(call.messages[0].content).toContain('<notes>');
    expect(call.messages[0].content).toContain(research.notes);
    expect(call.messages[0].content).toContain('Write the summary in English');
    expect(logs).toContain('Redactando el texto en inglés');
    expect(logs.some((line) => line.startsWith('Texto en inglés:'))).toBe(true);
  });

  it("por defecto escribe en español (writeSpanish comparte implementación)", async () => {
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: spanishMd(2) }) as never);

    const md = await writeReferenceArticle({ model: {} as never, topic, research, log: () => {} });

    expect(md).toContain('# Hardware y modelos locales');
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('Usa SOLO hechos');
    expect(call.messages[0].content).toContain('<notas>');
    expect(call.messages[0].content).toContain('Escribe el resumen en español');
  });

  it('reintenta una vez si el texto inglés es demasiado corto', async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce(reply({ markdown: '# Short\n## Sub\n### A\n\nTiny.\n### B\n\nAlso tiny.' }) as never)
      .mockResolvedValueOnce(reply({ markdown: englishReferenceMd(2) }) as never);

    const md = await writeReferenceArticle({
      model: {} as never,
      topic,
      research,
      baseLanguage: 'en',
      log: () => {},
    });

    expect(md).toContain('# Local hardware and models');
    expect(generateText).toHaveBeenCalledTimes(2);
    const retry = vi.mocked(generateText).mock.calls[1][0] as any;
    expect(retry.messages[2].content).toMatch(new RegExp(`palabras; el mínimo es ${MIN_REFERENCE_WORDS}`));
  });

  it('falla con un mensaje en español si el inglés no cumple la estructura', async () => {
    vi.mocked(generateText).mockResolvedValue(reply({ markdown: '# Sin secciones' }) as never);

    await expect(
      writeReferenceArticle({ model: {} as never, topic, research, baseLanguage: 'en', log: () => {} }),
    ).rejects.toThrow(/El modelo no devolvió un texto en inglés válido/);
  });
});

describe('translateToGerman desde inglés', () => {
  const english = englishReferenceMd(2);

  it('usa el prompt inglés→alemán, la etiqueta <texto_en> y pide la gramática en inglés', async () => {
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: GERMAN_MD, grammar: GRAMMAR_3 }) as never);

    const result = await translateToGerman({
      model: {} as never,
      referenceMd: english,
      baseLanguage: 'en',
      level: 'B1-B2',
      log: () => {},
    });

    expect(result.markdown.startsWith('# Lokale Modelle')).toBe(true);
    expect(result.grammar).toHaveLength(2);
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('from English to German');
    expect(call.system).toContain('Milliarde');
    expect(call.system).toContain('explanation IN ENGLISH');
    expect(call.system).toContain('Level of German: B1-B2');
    expect(call.messages[0].content).toContain('<texto_en>');
    expect(call.messages[0].content).toContain(english.trim());
  });

  it('sigue aceptando spanishMd (API heredada)', async () => {
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: GERMAN_MD, grammar: GRAMMAR_3 }) as never);

    const result = await translateToGerman({
      model: {} as never,
      spanishMd: spanishMd(2),
      level: 'B1-B2',
      log: () => {},
    });

    expect(result.grammar.length).toBeGreaterThan(0);
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.messages[0].content).toContain('<texto_es>');
  });

  it('falla si no recibe ni spanishMd ni referenceMd', async () => {
    await expect(
      translateToGerman({ model: {} as never, level: 'B1-B2', log: () => {} }),
    ).rejects.toThrow(/spanishMd o referenceMd/);
    expect(generateText).not.toHaveBeenCalled();
  });
});

describe('translateGermanToReference', () => {
  const germanWithGrammar = `${GERMAN_MD}\n\n## 📐 GRAMMATIK DEUTSCH\n\n1. "Die Firma zeigte neue Zahlen."\n   → Explicación.`;

  const englishTranslation = [
    '# Local models',
    '## An informative subtitle',
    '',
    '### First section',
    '',
    'The company showed new figures. Although the situation is serious, the economy remains stable.',
    '',
    '### Second section',
    '',
    'The minister said that prices will rise.',
  ].join('\n');

  it('traduce el alemán al inglés sin la sección de gramática y conserva la estructura', async () => {
    vi.mocked(generateText).mockResolvedValueOnce(
      reply({ markdown: englishTranslation }) as never,
    );

    const logs: string[] = [];
    const md = await translateGermanToReference({
      model: {} as never,
      germanMd: germanWithGrammar,
      targetLanguage: 'en',
      log: (line) => logs.push(line),
    });

    expect(md).toBe(englishTranslation);
    expect(md.startsWith('# ')).toBe(true);
    expect(md.match(/^### /gm)).toHaveLength(2);
    expect(md).not.toContain('GRAMMATIK DEUTSCH');

    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('from German to English');
    expect(call.system).toContain('"# "');
    expect(call.messages[0].content).toContain('<texto_de>');
    expect(call.messages[0].content).toContain('Die Firma zeigte neue Zahlen.');
    expect(call.messages[0].content).not.toContain('GRAMMATIK DEUTSCH');
    expect(logs).toContain('Traduciendo la sesión al inglés');
    expect(logs.some((line) => line.startsWith('Traducción al inglés:'))).toBe(true);
  });

  it('reintenta una vez si el modelo rompe el número de secciones', async () => {
    const broken = '# Local models\n## Sub\n\n### A\n\nx\n\n### B\n\ny\n\n### C\n\nz';
    vi.mocked(generateText)
      .mockResolvedValueOnce(reply({ markdown: broken }) as never)
      .mockResolvedValueOnce(reply({ markdown: englishTranslation }) as never);

    const md = await translateGermanToReference({
      model: {} as never,
      germanMd: germanWithGrammar,
      targetLanguage: 'en',
      log: () => {},
    });

    expect(md).toBe(englishTranslation);
    expect(generateText).toHaveBeenCalledTimes(2);
    const retry = vi.mocked(generateText).mock.calls[1][0] as any;
    expect(retry.messages[2].content).toMatch(/tiene 3 secciones "### "; el alemán tiene 2/);
  });

  it('falla si la segunda respuesta tampoco respeta la estructura', async () => {
    vi.mocked(generateText).mockResolvedValue(reply({ markdown: '# Solo título' }) as never);

    await expect(
      translateGermanToReference({
        model: {} as never,
        germanMd: germanWithGrammar,
        targetLanguage: 'en',
        log: () => {},
      }),
    ).rejects.toThrow(/El modelo no devolvió un texto en inglés válido/);
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('traduce al español cuando se le pide', async () => {
    const spanishTranslation = '# Modelos locales\n## Un subtítulo\n\n### Primera\n\nx\n\n### Segunda\n\ny';
    vi.mocked(generateText).mockResolvedValueOnce(reply({ markdown: spanishTranslation }) as never);

    const md = await translateGermanToReference({
      model: {} as never,
      germanMd: germanWithGrammar,
      targetLanguage: 'es',
      log: () => {},
    });

    expect(md).toBe(spanishTranslation);
    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(call.system).toContain('from German to Spanish');
  });
});

