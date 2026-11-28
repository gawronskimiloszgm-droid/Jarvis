// Darmowe wyszukiwanie w sieci - HTML-owy endpoint DuckDuckGo, bez klucza
// API i bez limitu dla normalnego uzycia. Zwraca tytul/adres/fragment dla
// kilku najlepszych wynikow, ktore wyswietlamy uzytkownikowi na ekranie
// podczas rozmowy ("antygravity" - Jarvis szuka, user widzi i przegląda).

// cheerio pulli w undici, ktore na Node 18 odwoluje sie do globalnego File
// (dostepny dopiero od Node 20) juz przy wczytywaniu modulu. Statyczny
// import zostalby wykonany przed ponizszym polyfillem (kolejnosc ewaluacji
// ESM), wiec ladujemy cheerio dynamicznie PO ustawieniu polyfilla.
import { File } from 'buffer';
if (!globalThis.File) globalThis.File = File;

const cheerio = await import('cheerio');

const SEARCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
  'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
};
// Linki przekierowan wyszukiwarek na prawdziwe adresy.
const ddgTarget = (href) => {
  const m = String(href || '').match(/uddg=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : href;
};
export function bingTarget(href) {
  const m = String(href || '').match(/[?&]u=a1([^&]+)/);
  if (!m) return href;
  try {
    return Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return href;
  }
}

/** Wyniki z HTML wyszukiwarki: { title, url, snippet }, tylko adresy http(s). */
export function parseResults(engine, html, limit) {
  const $ = cheerio.load(html);
  const out = [];
  const push = (title, url, snippet) => {
    if (out.length < limit && title && /^https?:\/\//.test(url || '')) out.push({ title, url, snippet });
  };
  if (engine === 'ddg') {
    $('.result.web-result').each((i, el) => {
      const link = $(el).find('.result__a').first();
      push(link.text().trim(), ddgTarget(link.attr('href')), $(el).find('.result__snippet').first().text().trim());
    });
  } else if (engine === 'ddg-lite') {
    $('a.result-link').each((i, el) => {
      const href = ddgTarget($(el).attr('href'));
      push($(el).text().trim(), href.startsWith('//') ? `https:${href}` : href, $(el).closest('tr').nextAll('tr').first().find('.result-snippet').text().trim());
    });
  } else if (engine === 'bing') {
    $('li.b_algo').each((i, el) => {
      push($(el).find('h2').first().text().trim(), bingTarget($(el).find('h2 a').attr('href')), $(el).find('.b_caption p, p').first().text().trim());
    });
  }
  return out;
}

// DuckDuckGo bywa chwilowo zablokowany (strona "anomaly" zamiast wynikow), wiec kolejno: jego wersja
// HTML, wersja lite, a na koncu Bing.
const ENGINES = [
  ['ddg', (q) => `https://html.duckduckgo.com/html/?q=${q}`],
  ['ddg-lite', (q) => `https://lite.duckduckgo.com/lite/?q=${q}`],
  ['bing', (q) => `https://www.bing.com/search?q=${q}&setlang=pl`],
];

export async function searchWeb(query, limit = 6) {
  let lastErr = null;
  for (const [engine, url] of ENGINES) {
    try {
      const res = await fetch(url(encodeURIComponent(query)), { headers: SEARCH_HEADERS, signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`${engine} status ${res.status}`);
      const results = parseResults(engine, await res.text(), limit);
      if (results.length) return results;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) console.warn('Wyszukiwanie: wszystkie wyszukiwarki zawiodly:', lastErr.message);
  return [];
}

// Pobiera i oczyszcza tresc strony, zeby model mial z czego ODPOWIEDZIEC,
// a nie tylko odeslac do listy linkow. To roznica miedzy "zobacz na
// ekranie" (bezuzyteczne z brudnymi rekami) a konkretna odpowiedzia.
export async function fetchPageText(url, maxChars = 3000) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      },
    });
    if (!res.ok) return '';
    const type = res.headers.get('content-type') || '';
    if (!type.includes('text/html')) return '';

    const html = await res.text();
    const $ = cheerio.load(html);
    $('script, style, nav, header, footer, noscript, iframe, svg, form').remove();

    const root = $('article').first().length ? $('article').first() : $('body');
    const text = root
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, maxChars);
  } catch {
    return ''; // strona zablokowala, przekroczyla czas albo padla - idziemy dalej
  } finally {
    clearTimeout(timeout);
  }
}

// Wyszukiwanie "z odpowiedzia": obok listy wynikow zwraca tresc kilku
// pierwszych stron. Pobieramy je rownolegle i z krotkim limitem czasu,
// zeby nie wydluzac rozmowy - jesli ktoras nie odpowie, po prostu jej
// nie ma, zamiast blokowac calosc.
export async function searchWithContent(query, pages = 2) {
  const results = await searchWeb(query, 6);
  if (!results.length) return { results, content: [] };

  const picked = results.slice(0, pages);
  const texts = await Promise.all(picked.map((r) => fetchPageText(r.url)));

  const content = picked
    .map((r, i) => ({ title: r.title, url: r.url, text: texts[i] }))
    .filter((c) => c.text.length > 200);

  return { results, content };
}
