import { describe, it, expect } from 'vitest';
import { MAX_USER_TEXT_CHARS } from '../../src/lib/chatMessages';
import { buildSeedMessage } from '../../src/lib/seedPrompt';

describe('buildSeedMessage', () => {
  it('builds the Spanish translate message around the selection', () => {
    expect(buildSeedMessage('es', 'translate', 'Hund')).toEqual({
      prompt: 'Traduce esta frase o palabra del alemán: "Hund"',
      text: 'Hund',
    });
  });

  it('builds the English grammar message around the selection', () => {
    expect(buildSeedMessage('en', 'grammar', 'der Hund')).toEqual({
      prompt: 'Explain the grammar of this German sentence or word: "der Hund"',
      text: 'der Hund',
    });
  });

  it('keeps a selection that exactly fills the message', () => {
    const overhead = 'Translate this German sentence or word: ""'.length;
    const selection = 'x'.repeat(MAX_USER_TEXT_CHARS - overhead);

    const { prompt, text } = buildSeedMessage('en', 'translate', selection);
    expect(text).toBe(selection);
    expect(prompt.length).toBe(MAX_USER_TEXT_CHARS);
  });

  it('cuts a selection too long for the message, so the message fits the user cap', () => {
    const { prompt, text } = buildSeedMessage('es', 'grammar', 'x'.repeat(MAX_USER_TEXT_CHARS * 2));

    expect(text.endsWith('…')).toBe(true);
    expect(prompt).toBe(`Explica la gramática de esta frase o palabra del alemán: "${text}"`);
    expect(prompt.length).toBe(MAX_USER_TEXT_CHARS);
  });
});
