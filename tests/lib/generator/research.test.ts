import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateText } from 'ai';
import { lookup } from 'node:dns/promises';
import {
  assertSafeUrl,
  decodeEntities,
  extractReadableText,
  fetchArticle,
  filterRecent,
  isPrivateAddress,
  MAX_ARTICLE_CHARS,
  GOOGLE_GROUNDING_DEFAULT_MODEL,
  parseBingNewsRss,
  parseGoogleNewsRss,
  renderResearchLog,
  researchTopic,
  researchWithGoogle,
  resolveBingLink,
  searchNews,
  type NewsResult,
  type SearchBackends,
} from '../../../src/lib/generator/research';
import { getProviderKey } from '../../../src/lib/providerCredentials';
import { getProviderApiKey } from '../../../src/lib/providers';
import type { GenerationTopic } from '../../../src/types/generation';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, generateText: vi.fn() };
});
// Las pruebas no abren la base de datos: las claves de Tavily y Google se controlan por mock.
vi.mock('../../../src/lib/database', () => ({ getDb: vi.fn(() => ({})) }));
vi.mock('../../../src/lib/providerCredentials', () => ({ getProviderKey: vi.fn(() => null) }));
vi.mock('../../../src/lib/providers', () => ({ getProviderApiKey: vi.fn(() => null) }));

const BING_XML = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0" xmlns:News="https://www.bing.com:443/news/search?q=&amp;format=RSS">
  <channel>
    <title>Bing News</title>
    <item>
      <title>Inkling 2 Mini llega a los portátiles</title>
      <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=https%3a%2f%2fwww.example.com%2fnoticia%3fid%3d1&amp;c=123&amp;mkt=es-es</link>
      <description>Resumen &lt;b&gt;del&lt;/b&gt; modelo &amp;amp; más</description>
      <pubDate>Thu, 26 Nov 2026 08:00:00 GMT</pubDate>
      <News:Source>Example Medio</News:Source>
    </item>
    <item>
      <title>Enlace sin URL real</title>
      <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;tid=x</link>
      <pubDate>Thu, 26 Nov 2026 08:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

const GOOGLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>"x" - Google News</title>
<item>
<title>Inkling 2 Mini llega a los portátiles - Example Medio</title>
<link>https://news.google.com/rss/articles/CBMiABC?oc=5</link>
<pubDate>Thu, 26 Nov 2026 08:00:00 GMT</pubDate>
<description>&lt;a href="https://news.google.com/x"&gt;Inkling 2 Mini&lt;/a&gt;&amp;nbsp;&lt;font&gt;Example Medio&lt;/font&gt;</description>
<source url="https://www.example.com">Example Medio</source>
</item>
<item>
<title>Otra noticia - Diario Dos</title>
<link>https://news.google.com/rss/articles/CBMiDEF?oc=5</link>
<pubDate>Wed, 25 Nov 2026 08:00:00 GMT</pubDate>
</item>
</channel></rss>`;

const EMPTY_XML = '<?xml version="1.0"?><rss version="2.0"><channel><title>none</title></channel></rss>';

function feedResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'application/xml; charset=utf-8' } });
}

function htmlResponse(html: string, contentType = 'text/html; charset=utf-8'): Response {
  return new Response(html, { status: 200, headers: { 'content-type': contentType } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

const ARTICLE_BODY =
  'El nuevo modelo de lenguaje funciona en portátiles con 32 GB de memoria y, según la empresa, responde con fluidez. ' +
  'Los expertos señalan que la eficiencia de la arquitectura es clave para ejecutarlo en equipos de consumo sin conexión a internet.';

function articleHtml(title = 'Titular de prueba'): string {
  return `<!doctype html><html><head><title>${title} | Example</title>
<script>var leak = "<p>no debe aparecer</p>";</script><style>p{color:red}</style></head>
<body><nav><p>Menú de navegación con muchas palabras de relleno aquí</p></nav>
<article><h1>${title}</h1>
<p>${ARTICLE_BODY}</p>
<p>Segundo&nbsp;párrafo   con   espacios &amp; una cita &quot;clave&quot;.</p></article>
<footer><p>Pie de página legal con texto que no interesa para nada</p></footer></body></html>`;
}

beforeEach(() => {
  vi.mocked(lookup).mockReset();
  vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
  // Sin buscadores opcionales salvo que cada prueba los configure.
  vi.stubEnv('TAVILY_API_KEY', '');
  vi.stubEnv('SEARXNG_URL', '');
  vi.mocked(getProviderKey).mockReset();
  vi.mocked(getProviderKey).mockReturnValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(generateText).mockReset();
});

describe('parseBingNewsRss', () => {
  it('extrae la URL real del parámetro url del enlace apiclick y el medio de News:Source', () => {
    const results = parseBingNewsRss(BING_XML);
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({
      title: 'Inkling 2 Mini llega a los portátiles',
      outlet: 'Example Medio',
      publishedAt: '2026-11-26T08:00:00.000Z',
      url: 'https://www.example.com/noticia?id=1',
      snippet: 'Resumen del modelo & más',
    });
  });
});

describe('parseGoogleNewsRss', () => {
  it('quita el sufijo " - Medio" del título y usa el elemento source como medio', () => {
    const results = parseGoogleNewsRss(GOOGLE_XML);
    expect(results.map((r) => [r.title, r.outlet, r.url])).toEqual([
      ['Inkling 2 Mini llega a los portátiles', 'Example Medio', 'https://news.google.com/rss/articles/CBMiABC?oc=5'],
      ['Otra noticia', 'Diario Dos', 'https://news.google.com/rss/articles/CBMiDEF?oc=5'],
    ]);
    expect(results[0].snippet).toBe('Inkling 2 Mini Example Medio');
  });
});

describe('resolveBingLink', () => {
  it.each([
    ['https://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fa.example%2fx', 'https://a.example/x'],
    ['https://a.example/directo', 'https://a.example/directo'],
    ['https://www.bing.com/news/apiclick.aspx?tid=1', null],
    ['https://www.bing.com/news/apiclick.aspx?url=ftp%3a%2f%2fa.example%2fx', null],
    ['no es una url', null],
  ])('%s -> %s', (link, expected) => {
    expect(resolveBingLink(link)).toBe(expected);
  });
});

describe('filterRecent', () => {
  it('conserva la ventana de 4 días hasta 2 días después de la fecha de sesión, y las noticias sin fecha', () => {
    const make = (publishedAt: string | null): NewsResult => ({
      title: publishedAt ?? 'sin fecha',
      outlet: 'M',
      publishedAt,
      url: `https://a.example/${publishedAt ?? 'none'}`,
      snippet: '',
    });
    const kept = filterRecent(
      [
        make('2026-11-26T08:00:00.000Z'), // dentro
        make('2026-11-20T00:00:00.000Z'), // demasiado antigua
        make('2026-11-22T12:00:00.000Z'), // fuera de 4 días
        make('2026-11-23T12:00:00.000Z'), // justo dentro
        make(null), // sin fecha: se conserva
        make('2026-11-28T10:00:00.000Z'), // futuro cercano
        make('2026-11-30T00:00:00.000Z'), // demasiado futura
      ],
      '2026-11-27',
    ).map((r) => r.publishedAt);
    expect(kept).toEqual([
      '2026-11-26T08:00:00.000Z',
      '2026-11-23T12:00:00.000Z',
      null,
      '2026-11-28T10:00:00.000Z',
    ]);
  });
});

describe('isPrivateAddress and assertSafeUrl (SSRF guard)', () => {
  it.each([
    'http://10.0.0.1/a',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.10/',
    'http://127.0.0.1/',
    'http://127.1.2.3:80/',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:10.0.0.5]/',
    'http://localhost/',
    'http://service.localhost/',
    'http://example.com:8080/',
    'http://user:secret@example.com/',
    'ftp://example.com/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not a url',
  ])('rechaza %s', async (raw) => {
    await expect(assertSafeUrl(raw, async () => ['93.184.216.34'])).rejects.toThrow();
  });

  it('rechaza un host que resuelve a una dirección privada o si alguna de sus direcciones lo es', async () => {
    await expect(assertSafeUrl('https://intranet.example/', async () => ['10.1.2.3'])).rejects.toThrow(/privado/);
    await expect(
      assertSafeUrl('https://mixed.example/', async () => ['93.184.216.34', '192.168.0.9']),
    ).rejects.toThrow(/privado/);
  });

  it.each([
    'https://www.example.com/a',
    'http://example.com:443/',
    'http://172.32.0.1/',
    'https://[2001:4860:4860::8888]/',
    'http://[::ffff:8.8.8.8]/',
  ])('permite %s', async (raw) => {
    await expect(assertSafeUrl(raw, async () => ['93.184.216.34'])).resolves.toBeInstanceOf(URL);
  });

  it('usa dns.lookup por defecto para hosts con nombre', async () => {
    await expect(assertSafeUrl('https://www.example.com/')).resolves.toBeInstanceOf(URL);
    expect(lookup).toHaveBeenCalledWith('www.example.com', expect.objectContaining({ all: true }));
  });

  it.each([
    ['10.0.0.1', true],
    ['172.20.1.1', true],
    ['172.32.0.1', false],
    ['192.168.100.1', true],
    ['8.8.8.8', false],
    ['::1', true],
    ['fc00::1', true],
    ['fe80::abcd', true],
    ['2001:4860:4860::8888', false],
    ['not-an-ip', true],
  ])('isPrivateAddress(%s) = %s', (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});

describe('extractReadableText and decodeEntities', () => {
  it('prefiere <article>, descarta script, style, nav y footer, y decodifica entidades', () => {
    const text = extractReadableText(articleHtml());
    expect(text).toContain('El nuevo modelo de lenguaje funciona en portátiles');
    expect(text).toContain('Segundo párrafo con espacios & una cita "clave".');
    expect(text).not.toContain('no debe aparecer');
    expect(text).not.toContain('Menú de navegación');
    expect(text).not.toContain('Pie de página');
    expect(text).not.toMatch(/ {2}/);
  });

  it('sin <article> usa el clúster más denso de párrafos (separado por mucho marcado)', () => {
    // Más de 1500 caracteres de marcado sin párrafos separan los dos clústeres.
    const filler = `<div class="ads">${'<span>publicidad</span>'.repeat(120)}</div>`;
    const html = `<html><body>
      <p>Anuncio breve que no forma parte del texto principal de la noticia.</p>
      ${filler}
      <div class="content">
        <p>${ARTICLE_BODY}</p>
        <p>Otro párrafo largo del cuerpo de la noticia, con más contexto y detalles útiles para el lector.</p>
      </div>
    </body></html>`;
    const text = extractReadableText(html);
    expect(text.split('\n')).toHaveLength(2);
    expect(text).toContain('El nuevo modelo de lenguaje');
    expect(text).not.toContain('Anuncio breve');
  });

  it('trunca a 6000 caracteres en un límite de palabra', () => {
    const html = `<article><p>${'palabra '.repeat(2000)}</p></article>`;
    const text = extractReadableText(html);
    expect(text.length).toBeLessThanOrEqual(MAX_ARTICLE_CHARS);
    expect(text.length).toBeGreaterThan(MAX_ARTICLE_CHARS - 20);
    expect(text.endsWith('palabra')).toBe(true);
  });

  it('decodifica entidades con nombre y numéricas, una sola vez', () => {
    expect(decodeEntities('&amp;amp; &lt;b&gt; &#252; &#x00DF; &unknown; &#99999999;')).toBe(
      '&amp; <b> ü ß &unknown; &#99999999;',
    );
  });
});

describe('fetchArticle', () => {
  it('descarga el HTML sin seguir redirecciones solo, valida cada salto y devuelve título y texto', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect('https://cdn.example.com/articulo'))
      .mockResolvedValueOnce(htmlResponse(articleHtml('Titular final')));
    vi.stubGlobal('fetch', fetchMock);

    const article = await fetchArticle('https://www.example.com/a');
    expect(article.url).toBe('https://cdn.example.com/articulo');
    expect(article.title).toBe('Titular final | Example');
    expect(article.text).toContain('El nuevo modelo');

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    expect(fetchMock.mock.calls[0][1].headers['User-Agent']).toBe('germar-tutor/1.0 (+personal news reader)');
  });

  it('rechaza una redirección hacia una dirección interna', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(redirect('http://169.254.169.254/latest/meta-data')));
    await expect(fetchArticle('https://www.example.com/a')).rejects.toThrow(/privado/);
  });

  it('rechaza tipos de contenido que no son texto', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(htmlResponse('%PDF-1.7', 'application/pdf')));
    await expect(fetchArticle('https://www.example.com/a.pdf')).rejects.toThrow(/Tipo de contenido/);
  });

  it('corta el cuerpo a MAX_ARTICLE_BYTES (1 MB) sin leer el resto', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x61); // 'a'
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.byteLength;
        controller.enqueue(chunk.slice());
        if (pulled >= 8 * 1024 * 1024) controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/plain' } })),
    );
    const article = await fetchArticle('https://www.example.com/big');
    expect(pulled).toBeLessThanOrEqual(2 * 1024 * 1024 + 2 * chunk.byteLength);
    expect(article.text.length).toBeLessThanOrEqual(MAX_ARTICLE_CHARS);
  });

  it('informa del estado HTTP de error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('no', { status: 404 })));
    await expect(fetchArticle('https://www.example.com/missing')).rejects.toThrow('HTTP 404');
  });
});

describe('searchNews', () => {
  it('usa Bing News y no consulta Google si Bing trae resultados recientes', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(feedResponse(BING_XML));
    vi.stubGlobal('fetch', fetchMock);
    const logs: string[] = [];
    const { results, provider } = await searchNews('LLM hardware', 'es', {
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });
    expect(provider).toBe('bing');
    expect(results).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('https://www.bing.com/news/search?q=LLM%20hardware&format=rss&setlang=es');
  });

  it('cae a Google News si Bing responde con error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(feedResponse(GOOGLE_XML));
    vi.stubGlobal('fetch', fetchMock);
    const { results, provider } = await searchNews('KI Modelle', 'de', {
      sessionDate: '2026-11-27',
      log: () => {},
    });
    expect(provider).toBe('google');
    expect(results.map((r) => r.outlet)).toEqual(['Example Medio', 'Diario Dos']);
    const url = String(fetchMock.mock.calls[1][0]);
    expect(url).toContain('https://news.google.com/rss/search?q=KI%20Modelle+when:3d&hl=de&gl=DE&ceid=DE:de');
  });

  it('cae a Google News si Bing no devuelve nada reciente', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(feedResponse(EMPTY_XML))
      .mockResolvedValueOnce(feedResponse(GOOGLE_XML));
    vi.stubGlobal('fetch', fetchMock);
    const { provider } = await searchNews('china', 'en', { sessionDate: '2026-11-27', log: () => {} });
    expect(provider).toBe('google');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('researchTopic', () => {
  const topic: GenerationTopic = {
    id: 't1',
    name: 'LLM Hardware',
    slug: 'llm-hardware',
    instructions: 'Enfoque en hardware de consumo.',
    days: [5],
    enabled: true,
    created_at: 0,
    updated_at: 0,
  };

  function stubWebWithOneArticle(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes('bing.com/news/search')) return feedResponse(BING_XML);
        if (url.startsWith('https://www.example.com/')) return htmlResponse(articleHtml());
        return new Response('nope', { status: 404 });
      }),
    );
  }

  const toolOptions = { toolCallId: 'call', messages: [] };

  it('ejecuta las herramientas que pide el modelo y registra solo las fuentes leídas', async () => {
    stubWebWithOneArticle();
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.searchNews.execute({ query: 'LLM hardware', language: 'es' }, toolOptions);
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, toolOptions);
      await options.tools.readArticle.execute({ url: 'http://127.0.0.1/interno' }, toolOptions);
      return { text: 'Hecho: el modelo corre en 32 GB (https://www.example.com/noticia?id=1)' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });

    expect(result.notes).toBe('Hecho: el modelo corre en 32 GB (https://www.example.com/noticia?id=1)');
    expect(result.queries).toEqual(['LLM hardware']);
    expect(result.sources).toEqual([
      {
        title: 'Inkling 2 Mini llega a los portátiles',
        outlet: 'Example Medio',
        publishedAt: '2026-11-26T08:00:00.000Z',
        url: 'https://www.example.com/noticia?id=1',
      },
    ]);
    expect(logs.some((line) => line.startsWith('Leído: Example Medio'))).toBe(true);

    const call = vi.mocked(generateText).mock.calls[0][0] as any;
    expect(Object.keys(call.tools).sort()).toEqual(['readArticle', 'searchNews']);
    expect(call.prompt).toContain('Tema: LLM Hardware');
    expect(call.prompt).toContain('Fecha de la sesión: 2026-11-27');
    expect(call.prompt).toContain('Enfoque en hardware de consumo.');
  });

  it('lanza un error en español si ninguna fuente pudo leerse', async () => {
    stubWebWithOneArticle();
    vi.mocked(generateText).mockResolvedValueOnce({ text: 'Sin datos.' } as never);
    await expect(
      researchTopic({ model: {} as never, topic, sessionDate: '2026-11-27', log: () => {} }),
    ).rejects.toThrow('No se encontraron noticias recientes para el tema');
  });

  it('usa el texto de los artículos como notas si el modelo no escribió notas', async () => {
    stubWebWithOneArticle();
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, toolOptions);
      return { text: '   ' } as never;
    });
    const result = await researchTopic({ model: {} as never, topic, sessionDate: '2026-11-27', log: () => {} });
    expect(result.notes).toContain('El nuevo modelo de lenguaje');
  });

  it('aborta si la señal se cancela durante la investigación', async () => {
    stubWebWithOneArticle();
    const controller = new AbortController();
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, toolOptions);
      controller.abort();
      return { text: 'ok' } as never;
    });
    await expect(
      researchTopic({ model: {} as never, topic, sessionDate: '2026-11-27', log: () => {}, signal: controller.signal }),
    ).rejects.toThrow('Generación cancelada');
  });
});

describe('renderResearchLog', () => {
  it('lista consultas, fuentes (título, medio, fecha, URL) y notas', () => {
    const log = renderResearchLog({
      sessionDate: '2026-11-27',
      topicName: 'LLM Hardware',
      generatedAt: '2026-11-27T10:00:00.000Z',
      research: {
        notes: 'Notas de prueba.',
        queries: ['LLM hardware', 'modelos locales'],
        sources: [
          { title: 'Titular', outlet: 'Example Medio', publishedAt: '2026-11-26T08:00:00.000Z', url: 'https://www.example.com/a' },
          { title: 'Sin fecha', outlet: '', publishedAt: null, url: 'https://www.example.com/b' },
        ],
      },
    });
    expect(log.split('\n')[0]).toBe('# 🔍 Research Log — 2026-11-27');
    expect(log).toContain('## Rango de búsqueda: 2026-11-23 a 2026-11-27');
    expect(log).toContain('1. "LLM hardware"');
    expect(log).toContain('1. Titular — Example Medio — 2026-11-26 — https://www.example.com/a');
    expect(log).toContain('2. Sin fecha — medio desconocido — s. f. — https://www.example.com/b');
    expect(log).toContain('Notas de prueba.');
  });
});

describe('RSS entity decoding (regression)', () => {
  it('decodes numeric HTML entities inside Google News titles and outlet names', () => {
    const xml = `<?xml version="1.0"?><rss><channel><item>
      <title>Bundestag beschlie&amp;#223;t Haushalt - Deutsches &amp;#196;rzteblatt</title>
      <link>https://news.google.com/rss/articles/abc</link>
      <pubDate>Fri, 27 Nov 2026 10:00:00 GMT</pubDate>
      <source url="https://www.aerzteblatt.de">Deutsches &amp;#196;rzteblatt</source>
    </item></channel></rss>`;
    const [item] = parseGoogleNewsRss(xml);
    expect(item.title).not.toMatch(/&#\d+;/);
    expect(item.title).toContain('beschließt');
    expect(item.outlet).toBe('Deutsches Ärzteblatt');
  });
});

// ---------------------------------------------------------------------------
// Tavily (búsqueda y Extract), SearXNG y registro de buscadores
// ---------------------------------------------------------------------------

const TAVILY_KEY = 'tvly-test-123';
const TOOL_OPTIONS = { toolCallId: 'call', messages: [] };
const TOPIC: GenerationTopic = {
  id: 't1',
  name: 'LLM Hardware',
  slug: 'llm-hardware',
  instructions: 'Enfoque en hardware de consumo.',
  days: [5],
  enabled: true,
  created_at: 0,
  updated_at: 0,
};
const SEARX_RECENT = {
  results: [
    {
      title: 'Inkling 2 Mini llega a los portátiles',
      url: 'https://www.example.com/noticia?id=1',
      content: 'Resumen de prueba',
      publishedDate: '2026-11-26T08:00:00Z',
      engines: ['brave'],
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Tavily Search', () => {
  it('envía la petición documentada y mapea los resultados al formato de noticias', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            title: 'Noticia reciente',
            url: 'https://www.example.com/a?x=1',
            content: 'Resumen A',
            published_date: '2026-11-26T08:00:00Z',
            score: 0.9,
          },
          {
            title: 'Noticia antigua',
            url: 'https://old.example.org/b',
            content: 'Resumen B',
            published_date: '2026-10-01T08:00:00Z',
            score: 0.5,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const logs: string[] = [];
    const { results, provider } = await searchNews('LLM hardware', 'de', {
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
      backends: { tavilyKey: TAVILY_KEY, searxngUrl: null, tavilyDisabled: false },
    });

    expect(provider).toBe('tavily');
    expect(results).toEqual([
      {
        title: 'Noticia reciente',
        outlet: 'example.com',
        publishedAt: '2026-11-26T08:00:00.000Z',
        url: 'https://www.example.com/a?x=1',
        snippet: 'Resumen A',
      },
    ]);
    expect(logs).toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.tavily.com/search');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: `Bearer ${TAVILY_KEY}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({
      query: 'LLM hardware',
      topic: 'news',
      start_date: '2026-11-23',
      max_results: 8,
      search_depth: 'basic',
      include_answer: false,
      include_raw_content: false,
    });
  });

  it('un 401 desactiva Tavily para toda la investigación, avisa una sola vez y cae a SearXNG', async () => {
    vi.mocked(getProviderKey).mockReturnValue(TAVILY_KEY);
    vi.stubEnv('SEARXNG_URL', 'http://localhost:8888');
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tavily.com/')) {
        return jsonResponse({ detail: { error: 'Unauthorized: missing or invalid API key.' } }, 401);
      }
      if (url.startsWith('http://localhost:8888/search')) return jsonResponse(SEARX_RECENT);
      if (url.startsWith('https://www.example.com/')) return htmlResponse(articleHtml());
      return new Response('nope', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.searchNews.execute({ query: 'primera búsqueda', language: 'de' }, TOOL_OPTIONS);
      await options.tools.searchNews.execute({ query: 'segunda búsqueda', language: 'de' }, TOOL_OPTIONS);
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, TOOL_OPTIONS);
      return { text: 'Notas.' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });

    const tavilyCalls = fetchMock.mock.calls.filter(([input]) => String(input).startsWith('https://api.tavily.com/'));
    expect(tavilyCalls).toHaveLength(1);
    expect(logs.filter((line) => line.startsWith('Tavily: key inválida o sin créditos'))).toHaveLength(1);
    expect(logs).toContain('Búsqueda (searxng, de): "primera búsqueda" → 1 resultados');
    expect(logs).toContain('Búsqueda (searxng, de): "segunda búsqueda" → 1 resultados');
    expect(result.backends).toEqual({ search: ['searxng'], read: ['fetch'] });
  });

  it('un error transitorio (429) solo salta ese buscador: Tavily sigue activo para la siguiente búsqueda', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"detail":"blocked"}', { status: 429 }))
      .mockResolvedValueOnce(jsonResponse(SEARX_RECENT))
      .mockResolvedValueOnce(
        jsonResponse({
          results: [
            { title: 'Tavily OK', url: 'https://www.example.com/t', content: 'T', published_date: '2026-11-26T08:00:00Z' },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const backends: SearchBackends = {
      tavilyKey: TAVILY_KEY,
      searxngUrl: 'http://localhost:8888',
      tavilyDisabled: false,
    };
    const logs: string[] = [];
    const log = (line: string) => logs.push(line);

    const first = await searchNews('uno', 'es', { sessionDate: '2026-11-27', log, backends });
    const second = await searchNews('dos', 'es', { sessionDate: '2026-11-27', log, backends });

    expect(first.provider).toBe('searxng');
    expect(second.provider).toBe('tavily');
    expect(backends.tavilyDisabled).toBe(false);
    expect(logs).toContain('Tavily falló (Tavily HTTP 429); probando el siguiente buscador');
  });

  it('la clave guardada en la base de datos tiene prioridad sobre TAVILY_API_KEY; si la consulta falla, se usa el entorno', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'tvly-desde-entorno');
    const fetchMock = vi.fn(async (input: string | URL, _init?: any) =>
      String(input).startsWith('https://api.tavily.com/') ? jsonResponse({ results: [] }) : feedResponse(EMPTY_XML),
    );
    vi.stubGlobal('fetch', fetchMock);

    vi.mocked(getProviderKey).mockReturnValueOnce('tvly-desde-base-datos');
    await searchNews('a', 'es', { sessionDate: '2026-11-27', log: () => {} });
    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe('Bearer tvly-desde-base-datos');

    fetchMock.mockClear();
    vi.mocked(getProviderKey).mockImplementationOnce(() => {
      throw new Error('base de datos no disponible');
    });
    await searchNews('b', 'es', { sessionDate: '2026-11-27', log: () => {} });
    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe('Bearer tvly-desde-entorno');
  });
});

describe('Tavily Extract en readArticle', () => {
  it('usa Tavily Extract primero: nuestro servidor no descarga la URL', async () => {
    vi.mocked(getProviderKey).mockReturnValue(TAVILY_KEY);
    const fetchMock = vi.fn(async (input: string | URL, _init?: any) => {
      if (String(input) === 'https://api.tavily.com/extract') {
        return jsonResponse({
          results: [{ url: 'https://www.example.com/noticia?id=1', raw_content: `${ARTICLE_BODY}\n\n${ARTICLE_BODY}` }],
          failed_results: [],
        });
      }
      return new Response('nope', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, TOOL_OPTIONS);
      return { text: 'Notas.' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.tavily.com/extract');
    expect(init.headers).toEqual({ Authorization: `Bearer ${TAVILY_KEY}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ urls: ['https://www.example.com/noticia?id=1'], extract_depth: 'basic' });
    expect(result.backends).toEqual({ search: [], read: ['tavily-extract'] });
    expect(result.sources).toEqual([
      {
        title: 'https://www.example.com/noticia?id=1',
        outlet: 'example.com',
        publishedAt: null,
        url: 'https://www.example.com/noticia?id=1',
      },
    ]);
    expect(logs.some((line) => line.startsWith('Leído: example.com') && line.endsWith('tavily-extract)'))).toBe(true);
  });

  it('si Tavily Extract falla para una URL, descarga directa con la guardia SSRF', async () => {
    vi.mocked(getProviderKey).mockReturnValue(TAVILY_KEY);
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tavily.com/extract')) return jsonResponse({ detail: 'error' }, 500);
      if (url.startsWith('https://www.example.com/')) return htmlResponse(articleHtml());
      return new Response('nope', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, TOOL_OPTIONS);
      return { text: 'Notas.' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });

    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      'https://api.tavily.com/extract',
      'https://www.example.com/noticia?id=1',
    ]);
    expect(result.backends).toEqual({ search: [], read: ['fetch'] });
    expect(logs).toContain('Tavily no pudo extraer example.com (Tavily HTTP 500); descarga directa');
    expect(logs.some((line) => line.startsWith('Tavily: key inválida'))).toBe(false);
  });

  it('no envía a Tavily las URLs internas: la guardia SSRF responde antes', async () => {
    vi.mocked(getProviderKey).mockReturnValue(TAVILY_KEY);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    let output: unknown;
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      output = await options.tools.readArticle.execute({ url: 'http://127.0.0.1/interno' }, TOOL_OPTIONS);
      return { text: 'Notas.' } as never;
    });

    await expect(
      researchTopic({ model: {} as never, topic: TOPIC, sessionDate: '2026-11-27', log: () => {} }),
    ).rejects.toThrow('No se encontraron noticias recientes para el tema');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(output).toEqual({ error: 'No se pudo leer el artículo: Host privado o interno no permitido' });
  });
});

describe('Claves y registro de buscadores', () => {
  it('la clave de Tavily no aparece en logs, resultados de herramientas ni en el registro', async () => {
    const secret = 'tvly-CLAVE-SECRETA-987654';
    vi.mocked(getProviderKey).mockReturnValue(secret);
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.tavily.com/search')) return new Response('{"detail":"Internal"}', { status: 500 });
      if (url.startsWith('https://api.tavily.com/extract')) return jsonResponse({ detail: { error: 'limit' } }, 432);
      if (url.includes('bing.com/news/search')) return feedResponse(BING_XML);
      if (url.startsWith('https://www.example.com/')) return htmlResponse(articleHtml());
      return new Response('nope', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const outputs: unknown[] = [];
    vi.mocked(generateText).mockImplementationOnce(async (options: any) => {
      outputs.push(await options.tools.searchNews.execute({ query: 'LLM hardware', language: 'es' }, TOOL_OPTIONS));
      outputs.push(await options.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, TOOL_OPTIONS));
      return { text: 'Notas.' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });
    const registro = renderResearchLog({
      sessionDate: '2026-11-27',
      topicName: TOPIC.name,
      generatedAt: '2026-11-27T10:00:00.000Z',
      research: result,
    });

    expect(logs.filter((line) => line.startsWith('Tavily: key inválida o sin créditos'))).toHaveLength(1);
    expect(result.backends).toEqual({ search: ['bing'], read: ['fetch'] });
    const everything = JSON.stringify([logs, outputs, registro]);
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain('CLAVE-SECRETA');
  });

  it('el registro indica los buscadores que dieron resultados y la lectura usada', () => {
    const log = renderResearchLog({
      sessionDate: '2026-11-27',
      topicName: 'LLM Hardware',
      generatedAt: '2026-11-27T10:00:00.000Z',
      research: {
        notes: 'Notas.',
        queries: ['LLM hardware'],
        sources: [],
        backends: { search: ['tavily', 'searxng'], read: ['tavily-extract', 'fetch'] },
      },
    });
    expect(log).toContain('## Buscadores: tavily, searxng');
    expect(log).toContain('## Lectura: tavily-extract, fetch');
  });
});

describe('SearXNG', () => {
  it('mapea los resultados, descarta URLs no http, deduplica con la copia fechada y no pide categorías', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        query: 'LLM hardware',
        results: [
          {
            title: 'Copia sin fecha',
            url: 'https://www.example.com/a',
            content: 'Sin fecha',
            publishedDate: null,
            engines: ['startpage'],
          },
          {
            title: 'Inkling 2 Mini llega a los portátiles',
            url: 'https://www.example.com/a',
            content: 'Resumen &amp; más',
            publishedDate: '2026-11-26T08:00:00Z',
            engines: ['brave', 'startpage'],
          },
          { title: 'Sin fecha', url: 'https://news.example.org/b', content: 'B', publishedDate: null, engines: ['brave'] },
          {
            title: 'Interna',
            url: 'javascript:alert(1)',
            content: 'x',
            publishedDate: '2026-11-26T08:00:00Z',
            engines: ['brave'],
          },
          {
            title: 'Antigua',
            url: 'https://old.example.net/c',
            content: 'C',
            publishedDate: '2026-10-01T08:00:00Z',
            engines: ['brave'],
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { results, provider } = await searchNews('LLM hardware', 'de', {
      sessionDate: '2026-11-27',
      log: () => {},
      backends: { tavilyKey: null, searxngUrl: 'http://localhost:8888', tavilyDisabled: false },
    });

    expect(provider).toBe('searxng');
    expect(results).toEqual([
      {
        title: 'Inkling 2 Mini llega a los portátiles',
        outlet: 'example.com',
        publishedAt: '2026-11-26T08:00:00.000Z',
        url: 'https://www.example.com/a',
        snippet: 'Resumen & más',
      },
      { title: 'Sin fecha', outlet: 'news.example.org', publishedAt: null, url: 'https://news.example.org/b', snippet: 'B' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const endpoint = new URL(String(fetchMock.mock.calls[0][0]));
    expect(`${endpoint.origin}${endpoint.pathname}`).toBe('http://localhost:8888/search');
    expect(endpoint.searchParams.get('q')).toBe('LLM hardware');
    expect(endpoint.searchParams.get('format')).toBe('json');
    expect(endpoint.searchParams.get('language')).toBe('de');
    expect(endpoint.searchParams.get('time_range')).toBe('week');
    expect(endpoint.searchParams.has('categories')).toBe(false);
  });

  it('si SearXNG no responde (conexión rechazada), cae a Bing News por RSS', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(feedResponse(BING_XML));
    vi.stubGlobal('fetch', fetchMock);

    const logs: string[] = [];
    const { results, provider } = await searchNews('LLM hardware', 'es', {
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
      backends: { tavilyKey: null, searxngUrl: 'http://localhost:8888', tavilyDisabled: false },
    });

    expect(provider).toBe('bing');
    expect(results).toHaveLength(1);
    expect(logs).toContain('SearXNG falló (fetch failed); probando Bing News');
    expect(String(fetchMock.mock.calls[1][0])).toContain('https://www.bing.com/news/search');
  });

  it('sin clave de Tavily, SearXNG va antes que Bing; Bing solo se consulta si SearXNG no aporta nada reciente', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ results: [] }))
      .mockResolvedValueOnce(feedResponse(BING_XML));
    vi.stubGlobal('fetch', fetchMock);

    const { provider } = await searchNews('LLM hardware', 'es', {
      sessionDate: '2026-11-27',
      log: () => {},
      backends: { tavilyKey: null, searxngUrl: 'http://localhost:8888', tavilyDisabled: false },
    });

    expect(provider).toBe('bing');
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input)).host)).toEqual([
      'localhost:8888',
      'www.bing.com',
    ]);
  });

  it('sin SEARXNG_URL el buscador se omite por completo', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(feedResponse(BING_XML));
    vi.stubGlobal('fetch', fetchMock);

    const { provider } = await searchNews('LLM hardware', 'es', { sessionDate: '2026-11-27', log: () => {} });

    expect(provider).toBe('bing');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('https://www.bing.com/news/search');
  });

  it('una SEARXNG_URL que no es http(s) se ignora con un aviso', async () => {
    vi.stubEnv('SEARXNG_URL', 'ftp://localhost:8888');
    const fetchMock = vi.fn().mockResolvedValueOnce(feedResponse(BING_XML));
    vi.stubGlobal('fetch', fetchMock);

    const logs: string[] = [];
    const { provider } = await searchNews('LLM hardware', 'es', {
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
    });

    expect(provider).toBe('bing');
    expect(logs).toContain('SEARXNG_URL no es una URL http(s) válida; se ignora');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('researchWithGoogle y researchTopic con Google Search Grounding + URL Context', () => {
  const TOPIC: GenerationTopic = {
    id: 'topic-google',
    name: 'Política en Alemania',
    slug: 'politica-alemania',
    instructions: 'Enfoque en noticias del Bundestag',
    days: [1, 3, 5],
    enabled: true,
    created_at: 0,
    updated_at: 0,
  };

  function googleGroundingResponse(overrides: Record<string, unknown> = {}): Response {
    return jsonResponse({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: 'razonamiento interno que no debe incluirse' },
              { text: '- El Bundestag aprobó el presupuesto el 26 de noviembre (tagesschau.de).' },
            ],
          },
          groundingMetadata: {
            webSearchQueries: ['Bundestag Haushalt November 2026', 'Alemania presupuesto 2026'],
            groundingChunks: [
              { web: { uri: 'https://www.tagesschau.de/inland/haushalt-2026', title: 'tagesschau.de' } },
              { web: { uri: 'https://www.zeit.de/politik/haushalt', title: 'zeit.de' } },
            ],
          },
          urlContextMetadata: {
            urlMetadata: [
              { retrievedUrl: 'https://www.tagesschau.de/inland/haushalt-2026', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' },
            ],
          },
          ...overrides,
        },
      ],
    });
  }

  it('envía x-goog-api-key, activa google_search + url_context, ignora thoughts y extrae fuentes y consultas', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(googleGroundingResponse());
    vi.stubGlobal('fetch', fetchMock);
    const logs: string[] = [];

    const result = await researchWithGoogle({
      topic: TOPIC,
      sessionDate: '2026-11-27',
      apiKey: 'AIzaSy-secret-test-key',
      log: (line) => logs.push(line),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_GROUNDING_DEFAULT_MODEL}:generateContent`,
    );
    expect(String(url)).not.toContain('AIzaSy-secret-test-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaSy-secret-test-key');
    const body = JSON.parse(String(init?.body)) as { tools: unknown[] };
    expect(body.tools).toEqual([{ google_search: {} }, { url_context: {} }]);

    expect(result.notes).toBe('- El Bundestag aprobó el presupuesto el 26 de noviembre (tagesschau.de).');
    expect(result.notes).not.toContain('razonamiento interno');
    expect(result.queries).toEqual(['Bundestag Haushalt November 2026', 'Alemania presupuesto 2026']);
    expect(result.sources).toEqual([
      { title: 'tagesschau.de', outlet: 'tagesschau.de', publishedAt: null, url: 'https://www.tagesschau.de/inland/haushalt-2026' },
      { title: 'zeit.de', outlet: 'zeit.de', publishedAt: null, url: 'https://www.zeit.de/politik/haushalt' },
    ]);
    expect(result.backends).toEqual({ search: ['google-search'], read: ['google-url-context'] });
  });

  it('falla si Google no devuelve fuentes verificables', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        googleGroundingResponse({
          groundingMetadata: { webSearchQueries: ['test'], groundingChunks: [] },
          urlContextMetadata: {},
        }),
      ),
    );

    await expect(
      researchWithGoogle({
        topic: TOPIC,
        sessionDate: '2026-11-27',
        apiKey: 'AIzaSy-secret-test-key',
        log: () => {},
      }),
    ).rejects.toThrow(/no encontró fuentes recientes verificables/);
  });

  it('en modo researchProvider="google" exige key de Google AI', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce(null);

    await expect(
      researchTopic({
        model: {} as never,
        topic: TOPIC,
        sessionDate: '2026-11-27',
        log: () => {},
        researchProvider: 'google',
      }),
    ).rejects.toThrow(/Falta la API key de Google AI/);
  });

  it('en modo researchProvider="auto" usa Google Search si hay key de Google y no hay Tavily', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce('AIzaSy-auto-key');
    vi.mocked(getProviderKey).mockReturnValueOnce(null);
    const fetchMock = vi.fn().mockResolvedValueOnce(googleGroundingResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: () => {},
      researchProvider: 'auto',
      googleModelId: 'gemini-3.8-pro',
    });

    expect(result.backends?.search).toEqual(['google-search']);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/gemini-3.8-pro:generateContent');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('en modo researchProvider="auto" cae al bucle estándar si Google Search falla', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce('AIzaSy-auto-key');
    vi.mocked(getProviderKey).mockReturnValueOnce(null);
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
      .mockResolvedValueOnce(feedResponse(BING_XML))
      .mockResolvedValueOnce(
        new Response(
          `<html><head><title>Noticia</title></head><body><article>${'Contenido periodístico real. '.repeat(25)}</article></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(generateText).mockImplementationOnce(async (opts: any) => {
      await opts.tools.searchNews.execute({ query: 'Bundestag', language: 'es' }, { abortSignal: undefined });
      await opts.tools.readArticle.execute({ url: 'https://www.example.com/noticia?id=1' }, { abortSignal: undefined });
      return { text: '- Nota estándar.' } as never;
    });

    const logs: string[] = [];
    const result = await researchTopic({
      model: {} as never,
      topic: TOPIC,
      sessionDate: '2026-11-27',
      log: (line) => logs.push(line),
      researchProvider: 'auto',
    });

    expect(logs.some((line) => line.includes('probando búsqueda estándar'))).toBe(true);
    expect(result.backends?.search).toEqual(['bing']);
  });
});
