import { describe, it, expect } from 'vitest';
import {
  MAX_TEXT_CHARS,
  buildSystemPrompt,
  truncateText,
} from '../../src/lib/chat';

/**
 * Tests for the tutor's pure library (no HTTP). The Spanish case is the historical one and
 * must stay byte for byte; English is the new base language.
 */
describe('buildSystemPrompt (library)', () => {
  const esContext = {
    contentDe: 'Die Katze schläft auf dem Sofa.',
    contentEs: 'El gato duerme en el sofá.',
  };

  it('keeps the historical Spanish prompt when baseLanguage is omitted', () => {
    const prompt = buildSystemPrompt(esContext);

    expect(prompt).toContain('Eres un tutor de alemán para hispanohablantes');
    expect(prompt).toContain('TEXTO EN ALEMÁN:');
    expect(prompt).toContain('TRADUCCIÓN AL ESPAÑOL:');
    expect(prompt).toContain('Responde siempre en español');
    expect(prompt).toContain('compuesta (Kompositum)');
  });

  it('is identical for baseLanguage es and for the omitted default', () => {
    expect(buildSystemPrompt({ ...esContext, baseLanguage: 'es' })).toBe(
      buildSystemPrompt(esContext),
    );
  });

  it('builds an English tutor prompt when baseLanguage is en', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Die Katze schläft auf dem Sofa.',
      contentEs: 'El gato duerme en el sofá.',
      contentEn: 'The cat sleeps on the sofa.',
      baseLanguage: 'en',
    });

    expect(prompt).toContain('You are a German tutor for English speakers');
    expect(prompt).toContain('GERMAN TEXT:');
    expect(prompt).toContain('ENGLISH TRANSLATION:');
    expect(prompt).toContain('Always answer in English');
    expect(prompt).toContain('compound noun (Kompositum)');
    expect(prompt).toContain('The cat sleeps on the sofa.');
    expect(prompt).not.toContain('El gato duerme');
  });

  it('falls back to the Spanish reference text when English content is missing', () => {
    const prompt = buildSystemPrompt({ ...esContext, baseLanguage: 'en' });
    expect(prompt).toContain('El gato duerme en el sofá.');
  });

  it('explains compound words in both languages', () => {
    expect(buildSystemPrompt(esContext).toLowerCase()).toContain('compuesta');
    expect(
      buildSystemPrompt({ ...esContext, baseLanguage: 'en' }).toLowerCase(),
    ).toContain('compound');
  });

  it('truncates long German text in the English prompt too', () => {
    const long = 'x'.repeat(MAX_TEXT_CHARS + 10);
    const prompt = buildSystemPrompt({
      contentDe: long,
      contentEn: 'Short English reference.',
      baseLanguage: 'en',
    });

    expect(prompt).not.toContain(long);
    expect(prompt).toContain('[...texto truncado por longitud...]');
    expect(prompt).toContain('Short English reference.');
  });
});

describe('truncateText', () => {
  it('returns a Spanish placeholder by default', () => {
    expect(truncateText(null)).toBe('(texto no disponible)');
    expect(truncateText(undefined)).toBe('(texto no disponible)');
  });

  it('accepts an English placeholder for the English prompt', () => {
    expect(truncateText(undefined, '(text not available)')).toBe('(text not available)');
  });

  it('keeps short texts untouched and truncates long ones with a marker', () => {
    expect(truncateText('corto')).toBe('corto');

    const long = 'a'.repeat(MAX_TEXT_CHARS + 1);
    const truncated = truncateText(long);
    expect(truncated.length).toBeGreaterThan(MAX_TEXT_CHARS);
    expect(truncated.endsWith('[...texto truncado por longitud...]')).toBe(true);
  });
});
