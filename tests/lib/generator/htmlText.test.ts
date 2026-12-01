import { describe, expect, it } from 'vitest';
import { extractReadableText, extractTitle, MAX_ARTICLE_CHARS } from '../../../src/lib/generator/htmlText';

const MB = 1024 * 1024;
const LIMIT_MS = 1000;

/** Repeats `unit` until it fills exactly `size` characters. */
function repeatTo(unit: string, size = MB): string {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

/** Inputs that made the extractor quadratic with nested regexes. */
const ADVERSARIAL: Array<[label: string, html: string]> = [
  ['<!-- repetido', repeatTo('<!--')],
  ['<a repetido', repeatTo('<a')],
  ['<p> repetido sin cerrar', repeatTo('<p>')],
  ['<script> sin cerrar seguido de texto', `<script>${repeatTo('texto ', MB - '<script>'.length)}`],
  ['<meta property="og:title" repetido', repeatTo('<meta property="og:title" ')],
  ['<article repetido', repeatTo('<article')],
];

describe('text extraction in linear time', () => {
  it.each(ADVERSARIAL)('%s: extractReadableText and extractTitle take less than 1 s with 1 MB', (_label, html) => {
    const readable = timed(() => extractReadableText(html));
    const title = timed(() => extractTitle(html));
    expect(readable.ms).toBeLessThan(LIMIT_MS);
    expect(title.ms).toBeLessThan(LIMIT_MS);
    expect(readable.value.length).toBeLessThanOrEqual(MAX_ARTICLE_CHARS);
  });
});

describe('extractReadableText', () => {
  it('turns nested tags into text with correct spacing', () => {
    expect(extractReadableText('<div><span>Hola <b>mundo <i>grande</i></b></span></div>')).toBe('Hola mundo grande');
  });

  it('decodes entities only once, without treating &lt; as a tag', () => {
    expect(extractReadableText('<div>Tom &amp; Jerry &lt;3 &#252;</div>')).toBe('Tom & Jerry <3 ü');
  });

  it('a comment in the middle of the text adds nothing', () => {
    expect(extractReadableText('<div>Uno <!-- oculto <p>x</p> --> dos</div>')).toBe('Uno dos');
  });

  it('discards the content of script and style', () => {
    const html = '<div>Texto <script>alert("<p>no</p>")</script><style>p{}</style>visible</div>';
    expect(extractReadableText(html)).toBe('Texto visible');
  });

  it('an unclosed <!-- hides the rest of the document', () => {
    expect(extractReadableText('<div>Visible</div><!-- sin cerrar <div>oculto</div>')).toBe('Visible');
  });

  it('turns <br> and <li> into line breaks', () => {
    expect(extractReadableText('<ul><li>Uno<br>dos</li><li>Tres</li></ul>')).toBe('Uno\ndos\nTres');
  });

  it('prefers <article> over loose paragraphs', () => {
    const outside = '<p>Párrafo lateral con suficiente texto para formar un clúster propio, pero no es la noticia.</p>';
    const paragraph = '<p>Texto principal de la noticia, frase de relleno para superar el umbral.</p>';
    const text = extractReadableText(`${outside}<article>${paragraph.repeat(6)}</article>${outside}`);
    expect(text).toContain('Texto principal de la noticia');
    expect(text).not.toContain('Párrafo lateral');
  });
});

describe('extractTitle', () => {
  it('reads og:title with content before or after property', () => {
    expect(extractTitle('<meta property="og:title" content="Primero">')).toBe('Primero');
    expect(extractTitle('<meta content="Segundo" property="og:title">')).toBe('Segundo');
  });

  it('uses <title> when there is no og:title', () => {
    expect(extractTitle('<head><title>Hola &amp; adiós | Web</title></head>')).toBe('Hola & adiós | Web');
  });

  it('keeps apostrophes and ">" inside quotes', () => {
    expect(extractTitle('<meta property="og:title" content="Europe\'s rates > 5%">')).toBe("Europe's rates > 5%");
  });
});
