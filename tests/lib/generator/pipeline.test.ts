import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getModel, getProviderApiKey } from '../../../src/lib/providers';
import { researchTopic } from '../../../src/lib/generator/research';
import { DEFAULT_USER_ID } from '../../../src/lib/auth/user';
import { MAX_TTS_PARTS, regenerateSessionAudio, runGeneration, speechPartsOf } from '../../../src/lib/generator/pipeline';
import { markdownToSpeechText, splitIntoParts } from '../../../src/lib/generator/speech';
import { synthesizePart } from '../../../src/lib/generator/tts';
import {
  translateToGerman,
  writeReferenceArticle,
  writeSpanish,
  type GrammarItem,
} from '../../../src/lib/generator/writer';
import { buildLastSession } from '../../../src/lib/generator/feedFiles';
import { loadAudioCues, scanSessions } from '../../../src/lib/sessions';
import {
  DEFAULT_GENERATION_SETTINGS,
  type GenerationTopic,
  type RegenerateAudioInput,
  type RunGenerationInput,
} from '../../../src/types/generation';

vi.mock('../../../src/lib/providers', () => ({
  getModel: vi.fn(() => ({ provider: 'fake' })),
  getProviderApiKey: vi.fn(() => 'sk-or-test-key'),
}));
vi.mock('../../../src/lib/generator/research', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/lib/generator/research')>()),
  researchTopic: vi.fn(),
}));
vi.mock('../../../src/lib/generator/writer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/lib/generator/writer')>()),
  writeSpanish: vi.fn(),
  writeReferenceArticle: vi.fn(),
  translateToGerman: vi.fn(),
}));
vi.mock('../../../src/lib/generator/tts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/lib/generator/tts')>()),
  synthesizePart: vi.fn(),
}));

const SESSION_DATE = '2026-11-27';
const BASE = `${SESSION_DATE}-llm-hardware`;

const topic: GenerationTopic = {
  id: 'topic-1',
  name: 'LLM Hardware',
  slug: 'llm-hardware',
  instructions: '',
  days: [5],
  enabled: true,
  created_at: 0,
  updated_at: 0,
};

const research = {
  notes: '- Inkling 2 Mini salió el 20 de noviembre (https://www.example.com/a).',
  sources: [
    {
      title: 'Inkling 2 Mini llega a los portátiles',
      outlet: 'Example Medio',
      publishedAt: '2026-11-26T08:00:00.000Z',
      url: 'https://www.example.com/a',
    },
  ],
  queries: ['LLM hardware'],
};

/** Valid English Markdown (2 sections) for the base language 'en'. */
function englishMd(): string {
  const sentence = 'The company presented concrete figures about the model in Berlin and Madrid.';
  const section = (n: number) =>
    `### Story ${n}\n\n${Array.from({ length: 30 }, () => sentence).join(' ')}`;
  return `# Local hardware and models\n## A week of progress\n\n${section(1)}\n\n${section(2)}\n`;
}

/** Valid Spanish Markdown (2 sections, more than 500 words). */
function spanishMd(): string {
  const sentence = 'La compañía presentó cifras concretas sobre el modelo en Berlín y en Madrid durante la semana.';
  const section = (n: number) =>
    `### Noticia ${n}\n\n${Array.from({ length: 30 }, () => sentence).join(' ')}`;
  return `# Hardware y modelos locales\n## Una semana de avances\n\n${section(1)}\n\n${section(2)}\n`;
}

/** German sentences. The speech splitter turns them into parts of about 2,000 to 2,500 characters. */
function germanSentences(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `Satz ${i + 1}: Die Regierung meldet am Montag neue Zahlen aus Berlin für das Jahr 2026.`,
  );
}

const GERMAN_SENTENCES = germanSentences(120);

const grammar: GrammarItem[] = [
  { example: GERMAN_SENTENCES[0], explanation: 'Oración con dos puntos.' },
  { example: GERMAN_SENTENCES[1], explanation: 'Sujeto y verbo en posición normal.' },
  { example: GERMAN_SENTENCES[2], explanation: 'Preposición con acusativo.' },
];

/** German article with the given sentences in one section, then the grammar section. */
function germanMarkdown(sentences: readonly string[]): string {
  return [
    '# Lokale Modelle und Hardware',
    '## Eine Woche im Überblick',
    '',
    '### Erster Abschnitt',
    '',
    ...sentences.flatMap((sentence) => [sentence, '']),
    '## 📐 GRAMMATIK DEUTSCH',
    '',
    ...grammar.map((item, i) => `${i + 1}. "${item.example}"\n   → ${item.explanation}\n`),
  ].join('\n');
}

const germanMd = germanMarkdown(GERMAN_SENTENCES);

/** Writes the files that synthesizePart writes for one part. */
function fakeSynthesis({ audioPath, cuesPath, text }: { audioPath: string; cuesPath: string; text: string }): void {
  fs.writeFileSync(audioPath, Buffer.from('ID3-fake-mp3'));
  fs.writeFileSync(
    cuesPath,
    JSON.stringify({
      voice: `${DEFAULT_GENERATION_SETTINGS.ttsModel}:${DEFAULT_GENERATION_SETTINGS.ttsVoice}`,
      text,
      cues: [{ offset: 0.1, duration: 2.5, text: text.slice(0, 30) }],
    }),
  );
}

let feedDir: string;

function makeInput(overrides: Partial<RunGenerationInput> = {}) {
  const steps: string[] = [];
  const logs: string[] = [];
  const input: RunGenerationInput = {
    runId: 'run-abc-123',
    topic,
    settings: { ...DEFAULT_GENERATION_SETTINGS },
    sessionDate: SESSION_DATE,
    onStep: (step) => steps.push(step),
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { input, steps, logs };
}

function feedNames(): string[] {
  return fs.readdirSync(feedDir).sort();
}

beforeEach(() => {
  feedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-test-'));
  process.env.FEED_OUTPUT_DIR = feedDir;
  vi.clearAllMocks();
  vi.mocked(researchTopic).mockResolvedValue(research);
  vi.mocked(writeSpanish).mockResolvedValue(spanishMd());
  vi.mocked(writeReferenceArticle).mockResolvedValue(englishMd());
  vi.mocked(translateToGerman).mockResolvedValue({ markdown: germanMd, grammar });
  vi.mocked(synthesizePart).mockImplementation(async (options) => fakeSynthesis(options));
});

afterEach(() => {
  delete process.env.FEED_OUTPUT_DIR;
  fs.rmSync(feedDir, { recursive: true, force: true });
});

describe('runGeneration', () => {
  it('writes the full session with the contract names, no temporary files, and reports each step', async () => {
    const { input, steps, logs } = makeInput();
    const result = await runGeneration(input);

    expect(result.sessionDate).toBe(SESSION_DATE);
    expect(result.sessionTopic).toBe('llm-hardware');
    const parts = result.files.filter((file) => /-part\d+\.ogg$/.test(file));
    expect(parts.length).toBeGreaterThanOrEqual(2);

    const names = feedNames();
    expect(names.some((name) => name.startsWith('.tmp-'))).toBe(false);
    expect(names).toEqual(
      expect.arrayContaining([
        `${BASE}-es.md`,
        `${BASE}-de.md`,
        `${BASE}-research.md`,
        '.last-session.json',
        ...parts,
        ...parts.map((file) => file.replace(/\.ogg$/, '.cues.json')),
      ]),
    );
    for (const file of result.files) expect(names).toContain(file);

    expect(steps).toEqual(['research', 'write', 'translate', 'files', 'audio', 'done']);
    const voice = DEFAULT_GENERATION_SETTINGS.ttsVoice;
    expect(logs).toContain(`Audio: parte 1/${parts.length} (Gemini, ${voice})`);
    expect(logs).toContain(`Audio: parte ${parts.length}/${parts.length} (Gemini, ${voice})`);
    expect(getModel).toHaveBeenCalledWith(DEFAULT_GENERATION_SETTINGS.providerId, DEFAULT_GENERATION_SETTINGS.modelId, {
      sessionId: 'run-abc-123',
    });
  });

  it('scanSessions finds the session with its parts in order and loadAudioCues reads the alignment', async () => {
    const { input } = makeInput();
    const result = await runGeneration(input);
    const partCount = result.files.filter((file) => /-part\d+\.ogg$/.test(file)).length;

    const sessions = scanSessions(feedDir);
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    expect(session.date).toBe(SESSION_DATE);
    expect(session.topic).toBe('llm-hardware');
    expect(session.textFiles).toEqual({ es: `${BASE}-es.md`, en: null, de: `${BASE}-de.md` });
    expect(session.researchFile).toBe(`${BASE}-research.md`);
    expect(session.audioFiles).toEqual(
      Array.from({ length: partCount }, (_, i) => `${BASE}-part${i + 1}.ogg`),
    );
    expect(session.titleEs).toBe('Hardware y modelos locales');
    expect(session.titleDe).toBe('Lokale Modelle und Hardware');
    expect(session.difficultyLevel).toBe(DEFAULT_GENERATION_SETTINGS.level);
    expect(session.wordCount).toBeGreaterThan(500);

    const cues = loadAudioCues(feedDir, SESSION_DATE, 'llm-hardware', 'part1');
    expect(cues).not.toBeNull();
    expect(cues!.cues).toHaveLength(1);
    expect(cues!.cues[0].offset).toBeCloseTo(0.1);
  });

  it('.last-session.json has the same keys as the hermes one and consistent data', async () => {
    const { input } = makeInput();
    const result = await runGeneration(input);
    const last = JSON.parse(fs.readFileSync(path.join(feedDir, '.last-session.json'), 'utf-8'));

    expect(Object.keys(last).sort()).toEqual([
      'actual_topic',
      'audio_files',
      'date',
      'day_of_week',
      'difficulty_level',
      'grammar_structures',
      'output_dir',
      'research_file',
      'scheduled_topic',
      'text_files',
      'title_de',
      'title_es',
      'word_count',
    ]);
    expect(last.date).toBe(SESSION_DATE);
    expect(last.day_of_week).toBe('viernes');
    expect(last.scheduled_topic).toBe('LLM Hardware');
    expect(last.grammar_structures[0]).toEqual({
      example: grammar[0].example,
      full_line: `1. "${grammar[0].example}"`,
    });
    expect(last.text_files).toEqual({ es: `${BASE}-es.md`, de: `${BASE}-de.md` });
    expect(last.research_file).toBe(`${BASE}-research.md`);
    expect(last.audio_files).toEqual(result.files.filter((file) => /-part\d+\.ogg$/.test(file)));
    expect(last.output_dir).toBe(path.resolve(feedDir));
  });

  it('the concatenated audio parts reproduce the German text without the grammar section', async () => {
    const { input } = makeInput();
    await runGeneration(input);
    const texts = vi.mocked(synthesizePart).mock.calls.map((call) => call[0].text);
    expect(texts.join(' ')).toBe(markdownToSpeechText(germanMd));
    expect(texts.join(' ')).not.toContain('Struktur');
    expect(texts.every((text) => text.length > 0)).toBe(true);
  });

  it('the research log includes queries and sources', async () => {
    const { input } = makeInput();
    await runGeneration(input);
    const log = fs.readFileSync(path.join(feedDir, `${BASE}-research.md`), 'utf-8');
    expect(log).toContain('1. "LLM hardware"');
    expect(log).toContain('https://www.example.com/a');
  });

  it('if the slug already exists it uses -2 and does not touch the previous session', async () => {
    fs.writeFileSync(path.join(feedDir, `${BASE}-de.md`), '# Otra sesión\n');
    const { input } = makeInput();
    const result = await runGeneration(input);

    expect(result.sessionTopic).toBe('llm-hardware-2');
    expect(result.files).toContain(`${SESSION_DATE}-llm-hardware-2-es.md`);
    expect(fs.existsSync(path.join(feedDir, `${SESSION_DATE}-llm-hardware-2-de.md`))).toBe(true);
    expect(fs.readFileSync(path.join(feedDir, `${BASE}-de.md`), 'utf-8')).toBe('# Otra sesión\n');
    const last = JSON.parse(fs.readFileSync(path.join(feedDir, '.last-session.json'), 'utf-8'));
    expect(last.text_files.es).toBe(`${SESSION_DATE}-llm-hardware-2-es.md`);
  });

  it('an orphan audio from a previous run also forces the -2 suffix', async () => {
    fs.writeFileSync(path.join(feedDir, `${BASE}-part3.ogg`), 'viejo');
    const { input } = makeInput();
    const result = await runGeneration(input);
    expect(result.sessionTopic).toBe('llm-hardware-2');
    expect(fs.readFileSync(path.join(feedDir, `${BASE}-part3.ogg`), 'utf-8')).toBe('viejo');
  });

  it('a failure in the audio leaves no partial session or temporary files', async () => {
    let call = 0;
    vi.mocked(synthesizePart).mockImplementation(async (options) => {
      call += 1;
      if (call === 2) throw new Error('OpenRouter no responde (HTTP 503).');
      fakeSynthesis(options);
    });
    const { input, steps, logs } = makeInput();

    await expect(runGeneration(input)).rejects.toThrow(
      'Generación fallida (audio): OpenRouter no responde (HTTP 503).',
    );
    expect(feedNames()).toEqual([]);
    expect(steps.at(-1)).toBe('audio');
    expect(logs.some((line) => line.startsWith('Generación fallida (audio)'))).toBe(true);
  });

  it('a failure before the audio keeps the existing .last-session.json', async () => {
    fs.writeFileSync(path.join(feedDir, '.last-session.json'), '{"old":true}');
    vi.mocked(synthesizePart).mockRejectedValue(new Error('sin red'));
    const { input } = makeInput();

    await expect(runGeneration(input)).rejects.toThrow(/Generación fallida \(audio\)/);
    expect(feedNames()).toEqual(['.last-session.json']);
    expect(fs.readFileSync(path.join(feedDir, '.last-session.json'), 'utf-8')).toBe('{"old":true}');
  });

  it('if a rename fails when confirming, it undoes what was already moved and restores .last-session.json', async () => {
    fs.writeFileSync(path.join(feedDir, '.last-session.json'), '{"old":true}');
    const realRename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('-research.md')) throw new Error('disco lleno');
      realRename(from, to);
    });
    try {
      const { input } = makeInput();
      await expect(runGeneration(input)).rejects.toThrow('disco lleno');
      expect(feedNames()).toEqual(['.last-session.json']);
      expect(fs.readFileSync(path.join(feedDir, '.last-session.json'), 'utf-8')).toBe('{"old":true}');
    } finally {
      spy.mockRestore();
    }
  });

  it('a translation failure reports the step and leaves no temporary files', async () => {
    vi.mocked(translateToGerman).mockRejectedValue(new Error('no devolvió un texto válido'));
    const { input } = makeInput();
    await expect(runGeneration(input)).rejects.toThrow('Generación fallida (traducción): no devolvió un texto válido');
    expect(feedNames()).toEqual([]);
  });

  it('fails before any audio request when the German text needs more than MAX_TTS_PARTS parts', async () => {
    vi.mocked(translateToGerman).mockResolvedValue({ markdown: germanMarkdown(germanSentences(260)), grammar });
    const { input, steps } = makeInput();

    const failure = await runGeneration(input).catch((err: unknown) => err);
    const found = /el texto alemán es demasiado largo para el audio \((\d+) partes, máximo 8\)$/.exec(
      failure instanceof Error ? failure.message : '',
    );
    expect(found).not.toBeNull();
    expect(Number(found?.[1])).toBeGreaterThan(MAX_TTS_PARTS);
    expect(MAX_TTS_PARTS).toBe(8);
    expect(synthesizePart).not.toHaveBeenCalled();
    expect(feedNames()).toEqual([]);
    expect(steps).toEqual(['research', 'write', 'translate', 'files']);
  });

  it('accepts a German text that needs exactly MAX_TTS_PARTS parts', async () => {
    // Finds a sentence count whose speech splits into exactly MAX_TTS_PARTS parts (the splitter's bounds are the pipeline's).
    let count = 0;
    for (let n = 150; n < 400 && count === 0; n += 1) {
      const parts = splitIntoParts(markdownToSpeechText(germanMarkdown(germanSentences(n))), { min: 2000, max: 2500 });
      if (parts.length === MAX_TTS_PARTS) count = n;
    }
    expect(count).toBeGreaterThan(0);
    vi.mocked(translateToGerman).mockResolvedValue({ markdown: germanMarkdown(germanSentences(count)), grammar });
    const { input } = makeInput();

    const result = await runGeneration(input);

    expect(result.files.filter((file) => /-part\d+\.ogg$/.test(file))).toHaveLength(MAX_TTS_PARTS);
    expect(synthesizePart).toHaveBeenCalledTimes(MAX_TTS_PARTS);
  });

  it('a cancellation before starting does nothing to the feed', async () => {
    const controller = new AbortController();
    controller.abort();
    const { input } = makeInput({ signal: controller.signal });
    await expect(runGeneration(input)).rejects.toThrow('Generación cancelada');
    expect(researchTopic).not.toHaveBeenCalled();
    expect(feedNames()).toEqual([]);
  });

  it('a cancellation during research does not reach the writing step', async () => {
    const controller = new AbortController();
    vi.mocked(researchTopic).mockImplementation(async () => {
      controller.abort();
      return research;
    });
    const { input } = makeInput({ signal: controller.signal });
    await expect(runGeneration(input)).rejects.toThrow('Generación cancelada');
    expect(writeSpanish).not.toHaveBeenCalled();
    expect(feedNames()).toEqual([]);
  });

  it('rejects a slug that does not match the charset before touching the feed', async () => {
    const { input } = makeInput({ topic: { ...topic, slug: '../escape' } });
    await expect(runGeneration(input)).rejects.toThrow(/Slug no válido/);
    expect(researchTopic).not.toHaveBeenCalled();
  });

  it('rejects a malformed session date', async () => {
    const { input } = makeInput({ sessionDate: '27/11/2026' });
    await expect(runGeneration(input)).rejects.toThrow(/Fecha de sesión no válida/);
  });

  it('passes the model and voice from the settings to each part, with the part log', async () => {
    const settings = { ...DEFAULT_GENERATION_SETTINGS, ttsModel: 'google/gemini-3.8-flash-tts' as const, ttsVoice: 'Puck' };
    const { input } = makeInput({ settings });
    await runGeneration(input);

    const calls = vi.mocked(synthesizePart).mock.calls.map((call) => call[0]);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      expect(call.model).toBe('google/gemini-3.8-flash-tts');
      expect(call.voice).toBe('Puck');
      expect(call.log).toEqual(expect.any(Function));
    }
  });

  it('without an OpenRouter key it fails before researching, writing or synthesizing', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce(null);
    const { input, logs } = makeInput();

    await expect(runGeneration(input)).rejects.toThrow(
      'Falta la API key de OpenRouter (configúrala en /settings)',
    );
    expect(getProviderApiKey).toHaveBeenCalledWith('openrouter');
    expect(researchTopic).not.toHaveBeenCalled();
    expect(writeSpanish).not.toHaveBeenCalled();
    expect(synthesizePart).not.toHaveBeenCalled();
    expect(feedNames()).toEqual([]);
    expect(logs).toEqual(['Falta la API key de OpenRouter (configúrala en /settings)']);
  });

  it('with ttsProvider and researchProvider set to google it uses Google AI directly and validates the Google key before starting', async () => {
    const settings = {
      ...DEFAULT_GENERATION_SETTINGS,
      providerId: 'google',
      modelId: 'gemini-3.8-flash',
      researchProvider: 'google' as const,
      ttsProvider: 'google' as const,
    };
    const { input, logs } = makeInput({ settings });

    await runGeneration(input);

    expect(getProviderApiKey).toHaveBeenCalledWith('google');
    expect(researchTopic).toHaveBeenCalledWith(
      expect.objectContaining({
        researchProvider: 'google',
        googleModelId: 'gemini-3.8-flash',
      }),
    );
    const calls = vi.mocked(synthesizePart).mock.calls.map((call) => call[0]);
    expect(calls.every((call) => call.provider === 'google')).toBe(true);
    expect(logs).toContain(`Audio: parte 1/${calls.length} (Gemini directo, ${settings.ttsVoice})`);
  });

  it('with ttsProvider=google and no Google AI key it fails before researching', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce(null);
    const settings = { ...DEFAULT_GENERATION_SETTINGS, ttsProvider: 'google' as const };
    const { input } = makeInput({ settings });

    await expect(runGeneration(input)).rejects.toThrow(
      'Falta la API key de Google AI (configúrala en /settings)',
    );
    expect(getProviderApiKey).toHaveBeenCalledWith('google');
    expect(researchTopic).not.toHaveBeenCalled();
  });
});


describe('buildLastSession', () => {
  const base = {
    sessionDate: SESSION_DATE,
    topicName: 'LLM Hardware',
    titleEs: 'Hardware local',
    titleDe: 'Lokale Hardware',
    grammar,
    wordCount: 700,
    level: 'B1-B2',
    textEs: `${BASE}-es.md`,
    textDe: `${BASE}-de.md`,
    researchFile: `${BASE}-research.md`,
    audioFiles: [`${BASE}-part1.ogg`],
    outputDir: '/tmp/feed',
  };

  it("keep the legacy shape exactly for baseLanguage 'es' (no title_en/text_files.en)", () => {
    const last = buildLastSession(base);
    expect(last).not.toHaveProperty('title_en');
    expect(last.text_files).toEqual({ es: `${BASE}-es.md`, de: `${BASE}-de.md` });
    expect(last.title_es).toBe('Hardware local');
  });

  it("declares title_en and text_files.en for baseLanguage 'en'", () => {
    const last = buildLastSession({
      ...base,
      baseLanguage: 'en',
      titleEs: 'Local hardware',
      textEs: `${BASE}-en.md`,
    });

    expect(last.title_es).toBe('Local hardware');
    expect(last.title_en).toBe('Local hardware');
    expect(last.text_files).toEqual({ es: `${BASE}-en.md`, en: `${BASE}-en.md`, de: `${BASE}-de.md` });
  });

  it('uses explicit titleEn/textEn when provided', () => {
    const last = buildLastSession({
      ...base,
      baseLanguage: 'en',
      titleEn: 'Explicit title',
      textEn: `${BASE}-en.md`,
    });

    expect(last.title_en).toBe('Explicit title');
    expect(last.text_files.en).toBe(`${BASE}-en.md`);
  });
});

describe('runGeneration with English base language', () => {
  it('writes <base>-en.md (no Spanish) and declares title_en/text_files.en', async () => {
    const { input } = makeInput({ baseLanguage: 'en' });
    const result = await runGeneration(input);

    expect(result.files).toContain(`${BASE}-en.md`);
    expect(result.files).not.toContain(`${BASE}-es.md`);
    expect(fs.existsSync(path.join(feedDir, `${BASE}-en.md`))).toBe(true);
    expect(fs.existsSync(path.join(feedDir, `${BASE}-es.md`))).toBe(false);
    expect(writeSpanish).not.toHaveBeenCalled();
    expect(writeReferenceArticle).toHaveBeenCalledWith(
      expect.objectContaining({ baseLanguage: 'en' }),
    );
    expect(translateToGerman).toHaveBeenCalledWith(
      expect.objectContaining({ referenceMd: englishMd(), baseLanguage: 'en' }),
    );

    const session = scanSessions(feedDir)[0];
    expect(session.textFiles).toEqual({ es: null, en: `${BASE}-en.md`, de: `${BASE}-de.md` });
    expect(session.availableBaseLanguages).toEqual(['en']);
    expect(session.titleEn).toBe('Local hardware and models');
    expect(session.titleEs).toBe('Local hardware and models');

    const last = JSON.parse(fs.readFileSync(path.join(feedDir, '.last-session.json'), 'utf-8'));
    expect(last.title_en).toBe('Local hardware and models');
    expect(last.text_files).toMatchObject({ en: `${BASE}-en.md`, de: `${BASE}-de.md` });
    expect(feedNames().some((name) => name.startsWith('.tmp-'))).toBe(false);
  });

  it("without baseLanguage it still writes the session in Spanish (backwards compatibility)", async () => {
    const { input } = makeInput();
    const result = await runGeneration(input);

    expect(result.files).toContain(`${BASE}-es.md`);
    expect(writeReferenceArticle).not.toHaveBeenCalled();
  });
});

describe('regenerateSessionAudio', () => {
  const REGEN_TOPIC = 'llm-hardware';

  /** A finished session: its texts, its metadata, and an audio that the new run has to replace. */
  function writeFinishedSession(): void {
    fs.writeFileSync(path.join(feedDir, `${BASE}-de.md`), germanMd);
    fs.writeFileSync(path.join(feedDir, `${BASE}-es.md`), '# Texto en español\n');
    fs.writeFileSync(path.join(feedDir, '.last-session.json'), '{"keep":true}\n');
    fs.writeFileSync(path.join(feedDir, `${BASE}-part1.ogg`), 'OLD');
    fs.writeFileSync(path.join(feedDir, `${BASE}-part1.cues.json`), 'OLD');
    fs.writeFileSync(path.join(feedDir, `${BASE}-part9.ogg`), 'STALE');
    fs.writeFileSync(path.join(feedDir, `${BASE}-part9.cues.json`), 'STALE');
  }

  function regenInput(runId: string, overrides: Partial<RegenerateAudioInput> = {}): RegenerateAudioInput {
    return {
      runId,
      userId: DEFAULT_USER_ID,
      sessionDate: SESSION_DATE,
      sessionTopic: REGEN_TOPIC,
      settings: { ...DEFAULT_GENERATION_SETTINGS },
      onStep: () => {},
      log: () => {},
      ...overrides,
    };
  }

  const read = (name: string): string => fs.readFileSync(path.join(feedDir, name), 'utf-8');
  const tempFiles = (): string[] => feedNames().filter((name) => name.startsWith('.tmp-'));

  it('replaces the parts, deletes the parts beyond the new count, and leaves the texts and metadata alone', async () => {
    writeFinishedSession();
    const count = speechPartsOf(germanMd).length;

    const result = await regenerateSessionAudio(regenInput('regen-ok'));

    expect(result).toEqual({ sessionDate: SESSION_DATE, sessionTopic: REGEN_TOPIC, parts: count });
    expect(synthesizePart).toHaveBeenCalledTimes(count);
    expect(vi.mocked(synthesizePart).mock.calls[0][0].audioPath).toContain('.tmp-regen-ok-');
    expect(read(`${BASE}-part1.ogg`)).toBe('ID3-fake-mp3');
    expect(fs.existsSync(path.join(feedDir, `${BASE}-part9.ogg`))).toBe(false);
    expect(fs.existsSync(path.join(feedDir, `${BASE}-part9.cues.json`))).toBe(false);
    expect(read(`${BASE}-de.md`)).toBe(germanMd);
    expect(read(`${BASE}-es.md`)).toBe('# Texto en español\n');
    expect(read('.last-session.json')).toBe('{"keep":true}\n');
    expect(tempFiles()).toEqual([]);
  });

  it('keeps the existing audio and leaves no temporary files when a part fails', async () => {
    writeFinishedSession();
    let requests = 0;
    vi.mocked(synthesizePart).mockImplementation(async (options) => {
      requests += 1;
      if (requests === 2) throw new Error('sin red');
      fakeSynthesis(options);
    });

    await expect(regenerateSessionAudio(regenInput('regen-fail'))).rejects.toThrow(
      'Regeneración del audio fallida: sin red',
    );
    expect(read(`${BASE}-part1.ogg`)).toBe('OLD');
    expect(read(`${BASE}-part9.ogg`)).toBe('STALE');
    expect(tempFiles()).toEqual([]);
  });

  it('commits nothing when the run is cancelled between parts', async () => {
    writeFinishedSession();
    const controller = new AbortController();
    vi.mocked(synthesizePart).mockImplementation(async (options) => {
      fakeSynthesis(options);
      controller.abort();
    });

    await expect(
      regenerateSessionAudio(regenInput('regen-cancel', { signal: controller.signal })),
    ).rejects.toThrow('Generación cancelada');
    expect(read(`${BASE}-part1.ogg`)).toBe('OLD');
    expect(tempFiles()).toEqual([]);
  });

  it('fails before any request when the session has no German text', async () => {
    fs.writeFileSync(path.join(feedDir, `${BASE}-part1.ogg`), 'OLD');

    await expect(regenerateSessionAudio(regenInput('regen-none'))).rejects.toThrow(
      'la sesión no tiene texto en alemán',
    );
    expect(synthesizePart).not.toHaveBeenCalled();
    expect(read(`${BASE}-part1.ogg`)).toBe('OLD');
  });

  it('speechPartsOf refuses a text with nothing to read and one that needs more than MAX_TTS_PARTS parts', () => {
    expect(() => speechPartsOf('## 📐 GRAMMATIK DEUTSCH\n\n1. "x"\n')).toThrow('no tiene contenido que leer');
    expect(() => speechPartsOf(germanMarkdown(germanSentences(MAX_TTS_PARTS * 120)))).toThrow(
      /demasiado largo para el audio/,
    );
  });
});

