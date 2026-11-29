import { describe, expect, it } from 'vitest';
import { extractReadableText, extractTitle, MAX_ARTICLE_CHARS } from '../../../src/lib/generator/htmlText';

const MB = 1024 * 1024;
const LIMIT_MS = 1000;

/** Repite `unit` hasta ocupar exactamente `size` caracteres. */
function repeatTo(unit: string, size = MB): string {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

/** Entradas que hacían cuadrático al extractor con regex anidados. */
const ADVERSARIAL: Array<[label: string, html: string]> = [
  ['<!-- repetido', repeatTo('<!--')],
  ['<a repetido', repeatTo('<a')],
  ['<p> repetido sin cerrar', repeatTo('<p>')],
  ['<script> sin cerrar seguido de texto', `<script>${repeatTo('texto ', MB - '<script>'.length)}`],
  ['<meta property="og:title" repetido', repeatTo('<meta property="og:title" ')],
  ['<article repetido', repeatTo('<article')],
];

describe('extracción de texto en tiempo lineal', () => {
  it.each(ADVERSARIAL)('%s: extractReadableText y extractTitle tardan menos de 1 s con 1 MB', (_label, html) => {
    const readable = timed(() => extractReadableText(html));
    const title = timed(() => extractTitle(html));
    expect(readable.ms).toBeLessThan(LIMIT_MS);
    expect(title.ms).toBeLessThan(LIMIT_MS);
    expect(readable.value.length).toBeLessThanOrEqual(MAX_ARTICLE_CHARS);
  });
});

describe('extractReadableText', () => {
  it('convierte etiquetas anidadas en texto con espacios correctos', () => {
    expect(extractReadableText('<div><span>Hola <b>mundo <i>grande</i></b></span></div>')).toBe('Hola mundo grande');
  });

  it('decodifica entidades una sola vez, sin tratar &lt; como etiqueta', () => {
    expect(extractReadableText('<div>Tom &amp; Jerry &lt;3 &#252;</div>')).toBe('Tom & Jerry <3 ü');
  });

  it('un comentario en medio del texto no aporta nada', () => {
    expect(extractReadableText('<div>Uno <!-- oculto <p>x</p> --> dos</div>')).toBe('Uno dos');
  });

  it('descarta el contenido de script y style', () => {
    const html = '<div>Texto <script>alert("<p>no</p>")</script><style>p{}</style>visible</div>';
    expect(extractReadableText(html)).toBe('Texto visible');
  });

  it('un <!-- sin cerrar oculta el resto del documento', () => {
    expect(extractReadableText('<div>Visible</div><!-- sin cerrar <div>oculto</div>')).toBe('Visible');
  });

  it('convierte <br> y <li> en saltos de línea', () => {
    expect(extractReadableText('<ul><li>Uno<br>dos</li><li>Tres</li></ul>')).toBe('Uno\ndos\nTres');
  });

  it('prefiere <article> frente a los párrafos sueltos', () => {
    const outside = '<p>Párrafo lateral con suficiente texto para formar un clúster propio, pero no es la noticia.</p>';
    const paragraph = '<p>Texto principal de la noticia, frase de relleno para superar el umbral.</p>';
    const text = extractReadableText(`${outside}<article>${paragraph.repeat(6)}</article>${outside}`);
    expect(text).toContain('Texto principal de la noticia');
    expect(text).not.toContain('Párrafo lateral');
  });
});

describe('extractTitle', () => {
  it('lee og:title con content antes o después de property', () => {
    expect(extractTitle('<meta property="og:title" content="Primero">')).toBe('Primero');
    expect(extractTitle('<meta content="Segundo" property="og:title">')).toBe('Segundo');
  });

  it('usa <title> si no hay og:title', () => {
    expect(extractTitle('<head><title>Hola &amp; adiós | Web</title></head>')).toBe('Hola & adiós | Web');
  });

  it('conserva apóstrofos y ">" dentro de las comillas', () => {
    expect(extractTitle('<meta property="og:title" content="Europe\'s rates > 5%">')).toBe("Europe's rates > 5%");
  });
});
