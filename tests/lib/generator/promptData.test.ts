import { describe, expect, it } from 'vitest';
import { wrapData } from '../../../src/lib/generator/promptData';

describe('wrapData', () => {
  it('wraps the text in the tag, each on its own line', () => {
    expect(wrapData('notas', 'Hecho uno.\nHecho dos.')).toBe('<notas>\nHecho uno.\nHecho dos.\n</notas>');
  });

  it('keeps empty text inside the tag', () => {
    expect(wrapData('notas', '')).toBe('<notas>\n\n</notas>');
  });

  it('removes the closing tag from the text, in any case and with spaces inside the brackets', () => {
    expect(wrapData('notas', 'a </NOTAS> b < /notas > c')).toBe('<notas>\na  b  c\n</notas>');
  });

  it('removes the opening tag from the text too', () => {
    expect(wrapData('notas', 'a <Notas> b')).toBe('<notas>\na  b\n</notas>');
  });

  it('removes nested copies that a single pass would rebuild', () => {
    expect(wrapData('notas', '<<notas>notas>')).toBe('<notas>\n\n</notas>');
    expect(wrapData('notas', '<</notas></notas>notas>')).toBe('<notas>\n\n</notas>');
  });

  it('leaves other tags and the rest of the text alone', () => {
    expect(wrapData('notas', '<b>negrita</b> <notas-x>')).toBe('<notas>\n<b>negrita</b> <notas-x>\n</notas>');
  });

  it('rejects a tag name that is not a plain identifier', () => {
    expect(() => wrapData('notas>', 'x')).toThrow('Invalid data tag');
    expect(() => wrapData('no-valido', 'x')).toThrow('Invalid data tag');
  });
});
