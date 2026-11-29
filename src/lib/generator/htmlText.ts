/**
 * Texto legible de páginas HTML en tiempo lineal.
 *
 * La versión con regex anidados era cuadrática con entradas hostiles (`<!--` o `<a`
 * repetidos, `<p>` sin cerrar…): una página de 2 MB bloqueaba el único proceso del
 * servidor. Aquí cada región se recorre una vez: `indexOf`, regex con prefijo literal
 * y `lastIndex`, sin volver atrás sobre texto ya recorrido.
 */

export const MAX_ARTICLE_CHARS = 6000;

const NAMED_ENTITIES = new Map<string, string>([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['laquo', '«'], ['raquo', '»'],
  ['bdquo', '„'], ['ldquo', '“'], ['rdquo', '”'], ['lsquo', '‘'], ['rsquo', '’'],
  ['auml', 'ä'], ['ouml', 'ö'], ['uuml', 'ü'], ['Auml', 'Ä'], ['Ouml', 'Ö'], ['Uuml', 'Ü'],
  ['szlig', 'ß'], ['eacute', 'é'], ['egrave', 'è'], ['aacute', 'á'], ['oacute', 'ó'],
  ['iacute', 'í'], ['uacute', 'ú'], ['ntilde', 'ñ'], ['iquest', '¿'], ['iexcl', '¡'],
  ['euro', '€'], ['copy', '©'], ['reg', '®'], ['middot', '·'], ['deg', '°'],
]);

/** Decodifica entidades HTML (con nombre y numéricas) en una sola pasada. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES.get(body) ?? match;
  });
}

const SPACE = /\s/;
const WORD_CHAR = /[A-Za-z0-9_]/;
const NAME_STOP = /[\s\/>=]/;
const VALUE_STOP = /[\s>]/;

/**
 * `next(from)`: primera aparición de `needle` desde `from`. Recuerda su último resultado:
 * con posiciones no decrecientes cada tramo se escanea una sola vez, aunque la búsqueda falle.
 */
function makeFinder(text: string, needle: string): (from: number) => number {
  let scannedFrom = -1;
  let found = -1;
  return (from) => {
    if (scannedFrom >= 0 && from >= scannedFrom && (found === -1 || from <= found)) return found;
    scannedFrom = from;
    found = text.indexOf(needle, from);
    return found;
  };
}

// Comentarios y elementos cuyo contenido no es texto. Mismo orden que la versión con regex:
// primero los comentarios y luego los elementos descartados.

/** Quita los comentarios. Un `<!--` sin cerrar oculta el resto del documento. */
function removeComments(html: string): string {
  const parts: string[] = [];
  let pos = 0;
  for (let start = html.indexOf('<!--'); start !== -1; start = html.indexOf('<!--', pos)) {
    parts.push(html.slice(pos, start), ' ');
    const end = html.indexOf('-->', start + 4);
    if (end === -1) return parts.join('');
    pos = end + 3;
  }
  parts.push(html.slice(pos));
  return parts.join('');
}

const DROPPED_NAMES = [
  'script', 'style', 'noscript', 'nav', 'footer', 'header', 'aside', 'form',
  'svg', 'iframe', 'button', 'select', 'textarea', 'template',
];
const DROPPED_OPEN = new RegExp(`<(${DROPPED_NAMES.join('|')})\\b`, 'iy');
const DROPPED_CLOSE = new Map<string, RegExp>(
  DROPPED_NAMES.map((name): [string, RegExp] => [name, new RegExp(`</${name}\\s*>`, 'gi')]),
);

/** Fin del elemento descartado que empieza en `lt`, o -1 si ese `<` no abre uno con `>`. */
function droppedEnd(doc: string, lt: number, nextGt: (from: number) => number): number {
  DROPPED_OPEN.lastIndex = lt;
  const open = DROPPED_OPEN.exec(doc);
  if (!open) return -1;
  const gt = nextGt(lt + open[0].length);
  const close = DROPPED_CLOSE.get(open[1].toLowerCase());
  if (gt === -1 || !close) return -1;
  close.lastIndex = gt + 1;
  const closed = close.exec(doc);
  return closed ? closed.index + closed[0].length : doc.length;
}

/** Quita el contenido de los elementos descartados (sin cierre: hasta el final), cada uno por un espacio. */
function removeDropped(doc: string): string {
  const nextGt = makeFinder(doc, '>');
  const parts: string[] = [];
  let pos = 0;
  let lt = doc.indexOf('<');
  while (lt !== -1) {
    const end = droppedEnd(doc, lt, nextGt);
    if (end === -1) {
      lt = doc.indexOf('<', lt + 1);
    } else {
      parts.push(doc.slice(pos, lt), ' ');
      pos = end;
      lt = doc.indexOf('<', pos);
    }
  }
  parts.push(doc.slice(pos));
  return parts.join('');
}

// Marcado a texto: mismo orden de sustituciones que la versión con regex; los pasos que
// antes eran `<…[^>]*>` ahora buscan la `>` con `makeFinder`, así que son lineales.

/** `<li …>` (con cualquier atributo) pasa a ser un salto de línea. */
function liOpensToBreaks(text: string): string {
  const open = /<li\b/gi;
  const nextGt = makeFinder(text, '>');
  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    open.lastIndex = pos;
    const found = open.exec(text);
    if (!found) break;
    const gt = nextGt(found.index + 3);
    if (gt === -1) break; // sin `>` por delante, ningún `<li` posterior se cierra
    parts.push(text.slice(pos, found.index), '\n');
    pos = gt + 1;
  }
  parts.push(text.slice(pos));
  return parts.join('');
}

/** Cualquier etiqueta (`<x …>` o `</x …>`) desaparece hasta su primer `>`. */
function stripTags(text: string): string {
  const tagStart = /<\/?[a-zA-Z]/g;
  const nextGt = makeFinder(text, '>');
  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    tagStart.lastIndex = pos;
    const found = tagStart.exec(text);
    if (!found) break;
    const gt = nextGt(found.index + 1);
    if (gt === -1) break; // sin `>` por delante, ninguna etiqueta posterior se cierra
    parts.push(text.slice(pos, found.index));
    pos = gt + 1;
  }
  parts.push(text.slice(pos));
  return parts.join('');
}

function markupToText(fragment: string): string {
  const withBreaks = fragment.replace(/<br\s*\/?>/gi, '\n');
  const withLineItems = liOpensToBreaks(withBreaks);
  const withBlockBreaks = withLineItems.replace(
    /<\/(p|div|li|h[1-6]|blockquote|tr|section|figcaption)\s*>/gi,
    '\n',
  );
  return stripTags(withBlockBreaks);
}

/** Fragmento HTML a texto: una línea por bloque, espacios colapsados, entidades decodificadas. */
export function plainText(fragment: string): string {
  return decodeEntities(markupToText(fragment))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.8 ? cut.slice(0, lastSpace) : cut).trimEnd();
}

// Elementos y párrafos.

/** Un elemento `<name …>…</name>`: posiciones en el documento y contenido interior. */
interface Block {
  start: number;
  end: number;
  inner: string;
}

/**
 * Elementos `<name …>…</name\s*>` en orden y sin solapes, como el regex
 * `<name\b[^>]*>([\s\S]*?)<\/name\s*>` (`wordBoundary` añade el `\b`). Si falta la `>` o el
 * cierre, ningún elemento posterior puede completarse, así que la búsqueda termina ahí.
 */
function findElements(doc: string, name: string, wordBoundary: boolean, limit = Infinity): Block[] {
  const open = new RegExp(`<${name}`, 'gi');
  const close = new RegExp(`</${name}\\s*>`, 'gi');
  const nextGt = makeFinder(doc, '>');
  const blocks: Block[] = [];
  let pos = 0;
  while (blocks.length < limit) {
    open.lastIndex = pos;
    const opened = open.exec(doc);
    if (!opened) break;
    const start = opened.index;
    const afterName = start + opened[0].length;
    pos = start + 1;
    if (wordBoundary && WORD_CHAR.test(doc.charAt(afterName))) continue;
    const gt = nextGt(afterName);
    if (gt === -1) break;
    close.lastIndex = gt + 1;
    const closed = close.exec(doc);
    if (!closed) break;
    const end = closed.index + closed[0].length;
    blocks.push({ start, end, inner: doc.slice(gt + 1, closed.index) });
    pos = end;
  }
  return blocks;
}

/** Textos de los `<p>` del clúster más denso (párrafos separados por poco marcado). */
function densestParagraphs(doc: string): string {
  const paragraphs: Array<{ start: number; end: number; text: string }> = [];
  for (const block of findElements(doc, 'p', true)) {
    const text = plainText(block.inner);
    if (text.length >= 40) paragraphs.push({ start: block.start, end: block.end, text });
  }

  const clusters: Array<typeof paragraphs> = [];
  let current: typeof paragraphs = [];
  for (const paragraph of paragraphs) {
    const previous = current[current.length - 1];
    if (previous && paragraph.start - previous.end > 1500) {
      clusters.push(current);
      current = [];
    }
    current.push(paragraph);
  }
  if (current.length > 0) clusters.push(current);

  let best: string[] = [];
  let bestLength = 0;
  for (const cluster of clusters) {
    const texts = cluster.map((p) => p.text);
    const length = texts.reduce((n, t) => n + t.length, 0);
    if (length > bestLength) {
      best = texts;
      bestLength = length;
    }
  }
  return best.join('\n');
}

// Título.

interface Attribute {
  name: string;
  /** null si el atributo no lleva `=`. */
  value: string | null;
}

function skipSpaces(text: string, from: number): number {
  let i = from;
  while (i < text.length && SPACE.test(text[i])) i += 1;
  return i;
}

/**
 * Atributos de la etiqueta que empieza en `from`, hasta su `>`. A diferencia de `[^>]*`, un
 * valor entre comillas puede contener `>`. Sin `>` (o con una comilla sin cerrar) llega al final.
 */
function readAttributes(html: string, from: number): { attributes: Attribute[]; end: number } {
  const attributes: Attribute[] = [];
  let i = from;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '>') return { attributes, end: i + 1 };
    if (ch === '/' || ch === '=' || SPACE.test(ch)) {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < html.length && !NAME_STOP.test(html[i])) i += 1;
    const name = html.slice(nameStart, i).toLowerCase();
    let j = skipSpaces(html, i);
    let value: string | null = null;
    if (html[j] === '=') {
      j = skipSpaces(html, j + 1);
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        if (close === -1) return { attributes, end: html.length };
        value = html.slice(j + 1, close);
        i = close + 1;
      } else {
        let k = j;
        while (k < html.length && !VALUE_STOP.test(html[k])) k += 1;
        value = html.slice(j, k);
        i = k;
      }
    } else {
      i = j;
    }
    attributes.push({ name, value });
  }
  return { attributes, end: html.length };
}

/**
 * Contenido de `<meta property="og:title" content="…">` en cualquier orden de atributos, o null.
 * Como antes, gana la etiqueta con `property` antes que `content` (la primera del documento);
 * si solo hay etiquetas con `content` primero, se usa la primera de ellas.
 */
function ogTitleContent(html: string): string | null {
  const meta = /<meta[\s\/]/gi;
  let fallback: string | null = null;
  let pos = 0;
  for (;;) {
    meta.lastIndex = pos;
    const found = meta.exec(html);
    if (!found) return fallback;
    const tag = readAttributes(html, found.index + found[0].length);
    pos = tag.end;
    const attributes = tag.attributes;
    const property = attributes.findIndex((a) => a.name === 'property' && a.value?.toLowerCase() === 'og:title');
    if (property === -1) continue;
    const after = attributes.find((a, i) => i > property && a.name === 'content' && a.value !== null);
    if (after) return after.value ?? '';
    const before = attributes.find((a) => a.name === 'content' && a.value !== null);
    if (before && fallback === null) fallback = before.value ?? '';
  }
}

/** Título de la página: og:title, o si no lo hay, `<title>`. */
export function extractTitle(html: string): string {
  const raw = ogTitleContent(html) ?? findElements(html, 'title', false, 1)[0]?.inner ?? '';
  return plainText(raw).replace(/\s+/g, ' ').slice(0, 200);
}

// Texto principal.

/** Texto legible de un artículo: `<article>` más largo, o el clúster más denso de `<p>`. */
export function extractReadableText(html: string): string {
  const doc = removeDropped(removeComments(html));
  let body = '';
  const articles = findElements(doc, 'article', true)
    .map((block) => plainText(block.inner))
    .sort((a, b) => b.length - a.length);
  if (articles.length > 0 && articles[0].length >= 300) {
    body = articles[0];
  } else {
    body = densestParagraphs(doc) || plainText(doc);
  }
  return truncate(body.trim(), MAX_ARTICLE_CHARS);
}
