import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from '../../src/lib/chat';

describe('buildSystemPrompt', () => {
  it('includes German and Spanish text in the prompt', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Die Katze schläft auf dem sofa.',
      contentEs: 'El gato duerme en el sofá.',
    });

    expect(prompt).toContain('Die Katze schläft auf dem sofa.');
    expect(prompt).toContain('El gato duerme en el sofá.');
  });

  it('instructs the tutor to respond in Spanish', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test text',
      contentEs: 'Texto de prueba',
    });

    expect(prompt.toLowerCase()).toContain('español');
  });

  it('instructs to decompose compound words', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test',
      contentEs: 'Prueba',
    });

    expect(prompt.toLowerCase()).toContain('compuesta');
  });

  it('handles null content gracefully', () => {
    const prompt = buildSystemPrompt({
      contentDe: null,
      contentEs: null,
    });

    expect(prompt).toBeTruthy();
    expect(prompt).toContain('no disponible');
  });
});
