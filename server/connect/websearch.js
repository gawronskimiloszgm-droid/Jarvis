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

// Tavily (wyszukiwarka dla asystentow AI) dziala oficjalnie takze bez klucza (z limitem), a z kluczem
// TAVILY_API_KEY daje 1000 zapytan miesiecznie za darmo. DuckDuckGo bywa zablokowany (strona "anomaly"),
// a Bing pytany bez przegladarki potrafi oddac wyniki zupelnie innego zapytania, wiec jest ostatni i tylko
// wtedy, gdy wyniki naprawde zawieraja slowa zapytania. (Google przez Gemini 3 nie jest w darmowym planie.)
const ENGINES = [
  ['tavily', null],
  ['ddg', (q) => `https://html.duckduckgo.com/html/?q=${q}`],
  ['ddg-lite', (q) => `https://lite.duckduckgo.com/lite/?q=${q}`],
  ['bing', (q) => `https://www.bing.com/search?q=${q}&setlang=pl`],
];

const fold = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
/** Czy wyniki w ogole dotycza zapytania: polowa z nich ma choc jedno slowo zapytania (rdzen 4 liter). */
export function resultsMatch(query, results) {
  const words = fold(query).split(/[^a-z0-9]+/).filter((w) => w.length >= 3).map((w) => w.slice(0, 4));
  if (!words.length || !results.length) return results.length > 0;
  const hit = (r) => {
    const f = ` ${fold(`${r.title} ${r.snippet} ${r.url}`).replace(/[^a-z0-9]+/g, ' ')}`;
    return words.some((w) => f.includes(` ${w}`));
  };
  return results.filter(hit).length * 2 >= results.length;
}

// ---------- Tavily ----------
const TAVILY_URL = process.env.TAVILY_URL || 'https://api.tavily.com/search';
const tavilyCache = new Map(); // zapytanie -> { at, results, images }; oszczedza limit
let tavilyPause = 0; // po odmowie (limit) chwila przerwy zamiast pytania przy kazdym wyszukiwaniu
export const _resetTavily = () => {
  tavilyCache.clear();
  tavilyPause = 0;
};
const tavilyLive = new Map(); // to samo zapytanie w locie (wyszukiwanie i zdjecia tablicy naraz) = jedno wywolanie
function tavily(query) {
  if (!tavilyLive.has(query)) tavilyLive.set(query, tavilyCall(query).finally(() => tavilyLive.delete(query)));
  return tavilyLive.get(query);
}
async function tavilyCall(query) {
  const hit = tavilyCache.get(query);
  if (hit && Date.now() - hit.at < 15 * 60000) return hit;
  if (Date.now() < tavilyPause) throw new Error('tavily: przerwa po limicie');
  const key = process.env.TAVILY_API_KEY;
  const res = await fetch(TAVILY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : { 'X-Tavily-Access-Mode': 'keyless' }) },
    body: JSON.stringify({ query, max_results: 8, include_images: true }),
    signal: AbortSignal.timeout(12000),
  });
  if (res.status === 429 || res.status === 432 || res.status === 401) tavilyPause = Date.now() + 10 * 60000;
  if (!res.ok) throw new Error(`tavily status ${res.status}`);
  const j = await res.json();
  const results = (Array.isArray(j.results) ? j.results : [])
    .filter((r) => /^https?:\/\//.test(r?.url || '') && r.title && !/^https?:\/\/(www\.)?tavily\.com\//.test(r.url))
    .map((r) => ({ title: String(r.title).trim(), url: r.url, snippet: String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 400) }));
  const images = (Array.isArray(j.images) ? j.images : []).map((im) => (typeof im === 'string' ? im : im?.url)).filter((u) => /^https:\/\//.test(u || ''));
  const out = { at: Date.now(), results, images };
  if (results.length) {
    tavilyCache.set(query, out);
    if (tavilyCache.size > 200) tavilyCache.delete(tavilyCache.keys().next().value);
  }
  return out;
}

/** Zdjecia do zapytania z Tavily (to samo wywolanie co wyszukiwanie, wiec zwykle z pamieci). */
export async function searchImages(query, limit = 6) {
  try {
    return (await tavily(query)).images.slice(0, limit).map((url) => ({ url, title: '' }));
  } catch {
    return [];
  }
}

export async function searchWeb(query, limit = 6) {
  let lastErr = null;
  for (const [engine, url] of ENGINES) {
    try {
      let results;
      if (engine === 'tavily') results = (await tavily(query)).results.slice(0, limit);
      else {
        const res = await fetch(url(encodeURIComponent(query)), { headers: SEARCH_HEADERS, signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(`${engine} status ${res.status}`);
        results = parseResults(engine, await res.text(), limit);
        if (engine === 'bing' && !resultsMatch(query, results)) throw new Error('bing: wyniki innego zapytania');
      }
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
  return (await fetchPage(url, maxChars)).text;
}

const absolute = (src, base) => {
  try {
    return new URL(src, base).href;
  } catch {
    return '';
  }
};

/** Tresc strony razem z jej tytulem i glownym zdjeciem (og:image), jesli to nie logo. */
export async function fetchPage(url, maxChars = 3000) {
  const empty = { text: '', title: '', image: '' };
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 6000);
  try {
    // Sam User-Agent przegladarki bez reszty naglowkow Wikipedia uznaje za bota (429); pelne naglowki
    // przechodza, a gdy strona i tak odmowi, jeszcze raz uczciwie podpisanym zapytaniem.
    let res = await fetch(url, { signal: ctrl.signal, headers: { ...SEARCH_HEADERS, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
    if (res.status === 403 || res.status === 429) res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JarvisAssistant/1.0; personal research)', Accept: 'text/html' } });
    if (!res.ok) return empty;
    const type = res.headers.get('content-type') || '';
    if (!type.includes('text/html')) return empty;

    const html = await res.text();
    const $ = cheerio.load(html);
    const title = ($('meta[property="og:title"]').attr('content') || $('title').first().text() || '').replace(/\s+/g, ' ').trim();
    const og = $('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content') || '';
    const image = og && !/logo|icon|favicon|placeholder|default[-_]?(og|share)|brand/i.test(og) ? absolute(og, res.url || url) : '';
    $('script, style, nav, header, footer, noscript, iframe, svg, form').remove();

    const root = [$('article').first(), $('main').first(), $('#mw-content-text')].find((x) => x.length && x.text().trim().length > 300) || $('body');
    const text = root
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    return { text: text.slice(0, maxChars), title, image: /^https:\/\//.test(image) ? image : '' };
  } catch {
    return empty; // strona zablokowala, przekroczyla czas albo padla - idziemy dalej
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
