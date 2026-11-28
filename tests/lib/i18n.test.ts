import { describe, it, expect } from 'vitest';
import {
  formatShortWeekday,
  formatWeekday,
  languageLabel,
  t,
  translations,
} from '../../src/lib/i18n';
import { BASE_LANGUAGES } from '../../src/lib/preferences';

describe('translations', () => {
  it('has exactly the same keys in Spanish and English', () => {
    const esKeys = Object.keys(translations.es).sort();
    const enKeys = Object.keys(translations.en).sort();
    expect(enKeys).toEqual(esKeys);
    expect(esKeys.length).toBeGreaterThan(100);
  });

  it('has no empty or placeholder strings', () => {
    for (const lang of BASE_LANGUAGES) {
      for (const [key, value] of Object.entries(translations[lang])) {
        expect(typeof value, `${lang}.${key}`).toBe('string');
        expect(value.trim().length, `${lang}.${key}`).toBeGreaterThan(0);
        expect(value, `${lang}.${key}`).not.toBe(key);
      }
    }
  });

  it('covers every page and component area', () => {
    const prefixes = [
      'nav.',
      'common.',
      'login.',
      'feed.',
      'session.',
      'audio.',
      'practice.',
      'comprehension.',
      'generation.',
      'vocab.',
      'settings.',
      'admin.',
      'notFound.',
    ];
    for (const prefix of prefixes) {
      const keys = Object.keys(translations.es).filter((key) => key.startsWith(prefix));
      expect(keys.length, prefix).toBeGreaterThan(0);
    }
  });

  it('provides the specific strings the UI needs', () => {
    expect(t('es', 'nav.feed')).toBe('Feed');
    expect(t('es', 'practice.directionDeEs')).toBe('DE → ES');
    expect(t('es', 'practice.directionEsDe')).toBe('ES → DE');
    expect(t('es', 'practice.directionDeEn')).toBe('DE → EN');
    expect(t('es', 'practice.directionEnDe')).toBe('EN → DE');
    expect(t('es', 'practice.directionMixed')).toBe('Mezclado');
    expect(t('es', 'practice.directionCloze')).toBe('Cloze');
    expect(t('es', 'session.translateToOther')).toBe('Traducir a inglés');
    expect(t('en', 'session.translateToOther')).toBe('Translate to Spanish');
    expect(t('es', 'session.translating')).toBe('Traduciendo…');
    expect(t('en', 'session.translating')).toBe('Translating…');
    expect(t('es', 'audio.noCues')).toContain('alineación');
    expect(t('en', 'audio.noCues')).toContain('alignment');
    expect(t('en', 'settings.byokNotice')).toContain('BYOK');
  });
});

describe('t', () => {
  it('returns the string for the requested language', () => {
    expect(t('es', 'feed.title')).toBe('Tu feed de alemán');
    expect(t('en', 'feed.title')).toBe('Your German feed');
  });

  it('interpolates {var} placeholders with strings and numbers', () => {
    expect(t('es', 'feed.words', { count: 12 })).toBe('12 palabras');
    expect(t('en', 'feed.words', { count: 3 })).toBe('3 words');
    expect(t('es', 'common.page', { page: 2, total: 7 })).toBe('Página 2 de 7');
    expect(t('en', 'admin.sibling', { topic: 'ki' })).toBe('Complete session on that day: ki');
  });

  it('leaves a placeholder untouched when the variable is missing', () => {
    expect(t('es', 'feed.words')).toBe('{count} palabras');
    expect(t('en', 'feed.words', { other: 1 })).toBe('{count} words');
  });

  it('does not reinterpret dollars or braces in the strings', () => {
    expect(t('es', 'practice.directionDeEs')).toBe('DE → ES');
    expect(t('en', 'comprehension.score', { correct: 2, total: 3 })).toBe('Score: 2 of 3');
  });
});

describe('weekday formatting', () => {
  it('formats full weekday names in both languages', () => {
    expect(formatWeekday('es', 0)).toBe('domingo');
    expect(formatWeekday('es', 1)).toBe('lunes');
    expect(formatWeekday('es', 6)).toBe('sábado');
    expect(formatWeekday('en', 0)).toBe('Sunday');
    expect(formatWeekday('en', 3)).toBe('Wednesday');
    expect(formatWeekday('en', 6)).toBe('Saturday');
  });

  it('formats short weekday names in both languages', () => {
    expect(formatShortWeekday('es', 1)).toBe('lun');
    expect(formatShortWeekday('es', 6)).toBe('sáb');
    expect(formatShortWeekday('en', 1)).toBe('Mon');
    expect(formatShortWeekday('en', 6)).toBe('Sat');
  });

  it('normalises out-of-range days instead of crashing', () => {
    expect(formatWeekday('es', 7)).toBe('domingo');
    expect(formatWeekday('es', -1)).toBe('sábado');
    expect(formatShortWeekday('en', 13)).toBe('Sat');
  });
});

describe('languageLabel', () => {
  it('names each language in the requested UI language', () => {
    expect(languageLabel('es', 'es')).toBe('Español');
    expect(languageLabel('es', 'en')).toBe('Inglés');
    expect(languageLabel('en', 'es')).toBe('Spanish');
    expect(languageLabel('en', 'en')).toBe('English');
  });
});
