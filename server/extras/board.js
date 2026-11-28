// Tablica badawcza: Jarvis bada temat (kilka zapytan, czyta strony), a wyniki pokazuje jako pływające
// karty: wykresy, kluczowe liczby, tezy, listy, oś czasu i zdjęcia. Każda karta ma źródło, a liczby
// z wykresów i kart liczbowych są sprawdzane w tekście przeczytanych stron: co się nie potwierdzi,
// dostaje oznaczenie "niepotwierdzone" zamiast udawać pewny wynik.
import express from 'express';
import { nanoid } from 'nanoid';
import { GoogleGenAI, Type } from '@google/genai';
import { requireOwner } from '../core/auth.js';
import { withModel } from '../core/geminiChain.js';
import * as memory from '../memory/memory.js';
import { searchWeb, fetchPageText } from '../connect/websearch.js';
import { imagesFromBing, isStockPhoto } from './studio.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const router = express.Router();
const KEEP = 10;
const str = (v, n) => String(v ?? '').trim().slice(0, n);
// 1 strona, 2-4 strony (ale 12-14 stron), 5+ stron.
const pl = (n, one, few, many) => `${n} ${n === 1 ? one : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? few : many}`;

// ---------- czysta logika (testy w tests/board.test.mjs) ----------

/** Tekst ze znormalizowanymi liczbami: "1 234,5" i "1.234,5" -> "1234.5", "12,5%" -> "12.5%". */
export function normalizeNumbers(text) {
  return String(text || '')
    .replace(/(\d)[\s  ](?=\d{3}(?!\d))/g, '$1')
    .replace(/(\d)\.(?=\d{3}(?!\d)(?:,\d|[^\d]|$))/g, '$1') // separator tysiecy z kropka (europejski)
    .replace(/(\d),(?=\d{3}(?!\d)(?:\.\d|[^\d,]|$))/g, '$1') // separator tysiecy z przecinkiem (angielski)
    .replace(/(\d),(\d)/g, '$1.$2');
}
/** Czy liczba wystepuje w tekscie (jako osobna liczba, z tolerancja zapisu i zaokraglen do 1 miejsca). */
export function numberInText(value, normText) {
  const v = Number(value);
  if (!Number.isFinite(v)) return false;
  const forms = new Set([String(v), v.toFixed(1), v.toFixed(2)].map((f) => f.replace(/\.0+$/, '')));
  if (Number.isInteger(v)) forms.add(String(v));
  for (const f of forms) {
    const re = new RegExp(`(^|[^\\d.])${f.replace('.', '\\.')}(?![\\d]|\\.\\d)`);
    if (re.test(normText)) return true;
  }
  return false;
}
const numbersOf = (card) => {
  if (card.typ === 'wykres') return (card.slupki || []).map((s) => s.wartosc);
  if (card.typ === 'liczba' && Number.isFinite(Number(card.wartosc_liczbowa))) return [card.wartosc_liczbowa];
  return [];
};

/**
 * Porzadek w kartach od modelu: obciete teksty, wykresy z 2-8 slupkami, zrodlo z zakresu, sprawdzenie
 * liczb w tekscie zrodla (a gdy go nie ma, w dowolnym przeczytanym). sources: [{ title, url, text }].
 */
export function cleanCards(raw, sources) {
  const norm = sources.map((s) => normalizeNumbers(s.text));
  const all = norm.join('\n');
  const out = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || !['liczba', 'wykres', 'teza', 'lista', 'os_czasu'].includes(c.typ)) continue;
    const card = { typ: c.typ, tytul: str(c.tytul, 90), tekst: str(c.tekst, 320) };
    const src = Number(c.zrodlo);
    if (Number.isInteger(src) && src >= 1 && src <= sources.length) card.zrodlo = src;
    if (c.typ === 'liczba') {
      card.liczba = str(c.liczba, 24);
      if (!card.liczba) continue;
      if (Number.isFinite(Number(c.wartosc_liczbowa))) card.wartosc_liczbowa = Number(c.wartosc_liczbowa);
    }
    if (c.typ === 'wykres') {
      card.jednostka = str(c.jednostka, 20);
      card.slupki = (Array.isArray(c.slupki) ? c.slupki : []).filter((s) => s && Number.isFinite(Number(s.wartosc))).slice(0, 8).map((s) => ({ etykieta: str(s.etykieta, 28), wartosc: Number(s.wartosc) }));
      if (card.slupki.length < 2) continue;
    }
    if (c.typ === 'lista') {
      card.punkty = (Array.isArray(c.punkty) ? c.punkty : []).map((p) => str(p, 120)).filter(Boolean).slice(0, 6);
      if (!card.punkty.length) continue;
    }
    if (c.typ === 'os_czasu') {
      card.wydarzenia = (Array.isArray(c.wydarzenia) ? c.wydarzenia : []).filter((e) => e && e.data && e.opis).slice(0, 7).map((e) => ({ data: str(e.data, 20), opis: str(e.opis, 100) }));
      if (card.wydarzenia.length < 2) continue;
    }
    if (c.typ === 'teza' && !card.tekst) continue;
    const nums = numbersOf(card);
    if (nums.length) {
      const pool = card.zrodlo ? norm[card.zrodlo - 1] : all;
      card.potwierdzone = nums.every((n) => numberInText(n, pool) || numberInText(n, all));
    }
    out.push(card);
  }
  return out.slice(0, 16);
}

// ---------- badanie ----------
const PLAN_SCHEMA = { type: Type.OBJECT, properties: { zapytania: { type: Type.ARRAY, items: { type: Type.STRING } }, obraz: { type: Type.STRING } }, required: ['zapytania'] };
const CARD = {
  type: Type.OBJECT,
  properties: {
    typ: { type: Type.STRING, enum: ['liczba', 'wykres', 'teza', 'lista', 'os_czasu'] },
    tytul: { type: Type.STRING },
    tekst: { type: Type.STRING },
    liczba: { type: Type.STRING },
    wartosc_liczbowa: { type: Type.NUMBER },
    jednostka: { type: Type.STRING },
    slupki: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { etykieta: { type: Type.STRING }, wartosc: { type: Type.NUMBER } }, required: ['etykieta', 'wartosc'] } },
    punkty: { type: Type.ARRAY, items: { type: Type.STRING } },
    wydarzenia: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { data: { type: Type.STRING }, opis: { type: Type.STRING } }, required: ['data', 'opis'] } },
    zrodlo: { type: Type.INTEGER },
  },
  required: ['typ', 'tytul', 'zrodlo'],
};
const BOARD_SCHEMA = {
  type: Type.OBJECT,
  properties: { tytul: { type: Type.STRING }, streszczenie: { type: Type.STRING }, wnioski: { type: Type.ARRAY, items: { type: Type.STRING } }, karty: { type: Type.ARRAY, items: CARD } },
  required: ['tytul', 'streszczenie', 'karty'],
};
const parse = (t, d) => {
  try {
    return JSON.parse(t);
  } catch {
    return d;
  }
};

async function images(query) {
  try {
    const r = await fetch(`https://www.bing.com/images/async?q=${encodeURIComponent(query)}&first=0&count=30&mmasync=1`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'pl-PL,pl,en' }, signal: AbortSignal.timeout(9000) });
    if (!r.ok) return [];
    return imagesFromBing(await r.text()).filter((i) => !isStockPhoto(i.url) && !/logo|icon|clipart|vector|ikona/i.test(`${i.title} ${i.url}`)).slice(0, 4);
  } catch {
    return [];
  }
}

/** Badanie tematu krok po kroku; onStep(tekst) informuje ekran, co sie dzieje. deps: do testow. */
export async function research(topic, { onStep = () => {}, deps = {} } = {}) {
  const t = str(topic, 160);
  if (!t) throw new Error('Podaj temat do zbadania.');
  const gen = deps.generate || ((contents, schema) => withModel((model) => ai.models.generateContent({ model, contents, config: { responseMimeType: 'application/json', responseSchema: schema } })).then((r) => parse(r.text, {})));
  const search = deps.searchWeb || searchWeb;
  const fetchText = deps.fetchPageText || fetchPageText;
  const findImages = deps.images || images;

  onStep('Planuję wyszukiwanie');
  const plan = await gen(`Uzytkownik chce zbadac temat: "${t}". Podaj 4 rozne zapytania do wyszukiwarki (rozne aspekty: liczby i statystyki, najnowsze wiadomosci, porownania, kontekst), w jezyku, w ktorym najlepiej szukac danych o tym temacie. Pole "obraz": krotkie zapytanie do wyszukiwarki zdjec (po angielsku).`, PLAN_SCHEMA);
  const queries = [t, ...(Array.isArray(plan.zapytania) ? plan.zapytania : [])].map((q) => str(q, 120)).filter(Boolean).slice(0, 5);

  onStep(`Szukam w sieci (${pl(queries.length, 'zapytanie', 'zapytania', 'zapytań')})`);
  const [lists, imgs] = await Promise.all([Promise.all(queries.map((q) => search(q, 5).catch(() => []))), findImages(str(plan.obraz, 80) || t)]);
  const byUrl = new Map();
  for (const r of lists.flat()) if (r?.url && !byUrl.has(r.url)) byUrl.set(r.url, r);
  const found = [...byUrl.values()].slice(0, 10);
  if (!found.length) throw new Error('Wyszukiwarka nic nie zwróciła.');

  onStep(`Czytam ${pl(found.length, 'stronę', 'strony', 'stron')}`);
  const texts = await Promise.all(found.map((r) => fetchText(r.url, 4000).catch(() => '')));
  const sources = found
    .map((r, i) => ({ title: str(r.title, 140), url: r.url, text: texts[i] && texts[i].length > 300 ? texts[i] : str(r.snippet, 400) }))
    .filter((s) => s.text.length > 60)
    .slice(0, 8);
  if (!sources.length) throw new Error('Żadna ze znalezionych stron nie dała się przeczytać.');

  onStep('Układam wyniki w karty');
  const listing = sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n');
  const raw = await gen(
    `Zbadales temat: "${t}". Na podstawie TYLKO ponizszych zrodel przygotuj tablice badawcza po polsku.\n` +
      '- 8-14 kart. Rodzaje: "liczba" (jedna kluczowa wartosc: pole liczba to zapis do wyswietlenia, np. "100+" albo "12,5 mld $", wartosc_liczbowa to sama liczba z tekstu), "wykres" (2-8 slupkow z liczbami podanymi w JEDNYM zrodle, jednostka), "teza" (najwazniejszy wniosek, 1-2 zdania w polu tekst), "lista" (3-6 punktow), "os_czasu" (2-7 dat z wydarzeniami).\n' +
      '- Kazda liczba musi wystepowac w tekscie zrodla podanego w polu zrodlo (numer w nawiasie). Nie licz, nie szacuj, nie zaokraglaj. Brak danych liczbowych: mniej wykresow, wiecej tez.\n' +
      '- tekst przy wykresie i liczbie: krotki podpis, skad dane (np. "Ankieta X, wrzesien 2026").\n' +
      '- Zrodla sprzeczne ze soba: teza, ktora to mowi.\n' +
      '- streszczenie: 2-3 zdania; wnioski: 3-5 krotkich punktow.\n\n' +
      listing,
    BOARD_SCHEMA,
  );
  const cards = cleanCards(raw.karty, sources);
  if (!cards.length) throw new Error('Z przeczytanych stron nie dało się zbudować kart.');
  // Zdjecia rozkladamy miedzy karty danych (jak kolaz), maksymalnie 4.
  imgs.forEach((im, i) => cards.splice(Math.min(cards.length, 2 + i * 3), 0, { typ: 'obraz', url: im.url, tytul: str(im.title, 90) }));
  return {
    id: nanoid(10),
    at: Date.now(),
    temat: t,
    tytul: str(raw.tytul, 90) || t,
    streszczenie: str(raw.streszczenie, 600),
    wnioski: (Array.isArray(raw.wnioski) ? raw.wnioski : []).map((w) => str(w, 160)).filter(Boolean).slice(0, 5),
    karty: cards,
    zrodla: sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url })),
  };
}

// ---------- zadania i zapis ----------
const jobs = new Map(); // id -> { status: 'praca'|'gotowe'|'blad', krok, board, error, at }

function store() {
  const d = memory.load();
  if (!Array.isArray(d.boards)) d.boards = [];
  return d.boards;
}
export function startResearch(topic, deps) {
  const id = nanoid(10);
  const job = { status: 'praca', krok: 'Start', at: Date.now(), temat: str(topic, 160) };
  jobs.set(id, job);
  for (const [k, v] of jobs) if (Date.now() - v.at > 3600000) jobs.delete(k);
  research(topic, { onStep: (s) => (job.krok = s), deps })
    .then((board) => {
      job.status = 'gotowe';
      job.board = board;
      const list = store();
      list.unshift(board);
      list.length = Math.min(list.length, KEEP);
      memory.save(memory.load());
    })
    .catch((e) => {
      job.status = 'blad';
      job.error = e.message;
    });
  return id;
}
export const jobStatus = (id) => jobs.get(id) || null;

router.post('/api/board', requireOwner, (req, res) => {
  const t = str(req.body?.temat, 160);
  if (!t) return res.status(400).json({ error: 'Podaj temat.' });
  res.json({ job: startResearch(t) });
});
router.get('/api/board/job/:id', requireOwner, (req, res) => {
  const j = jobStatus(req.params.id);
  if (!j) return res.status(404).json({ error: 'Nie ma takiego badania.' });
  res.json({ status: j.status, krok: j.krok, temat: j.temat, error: j.error, board: j.board });
});
router.get('/api/board/list', requireOwner, (req, res) => res.json({ boards: store().map((b) => ({ id: b.id, at: b.at, tytul: b.tytul, temat: b.temat, kart: b.karty.length })) }));
router.get('/api/board/:id', requireOwner, (req, res) => {
  const b = store().find((x) => x.id === req.params.id);
  return b ? res.json(b) : res.status(404).json({ error: 'Nie ma takiej tablicy.' });
});

// ---------- glos ----------
export const BOARD_TOOLS = [
  {
    name: 'tablica_badawcza',
    description: 'Zbadaj temat w sieci i pokaz wyniki na ekranie jako tablice badawcza (wykresy, liczby, tezy, zdjecia, zrodla). Trwa ok. 30-60 s: po wywolaniu powiedz krotko, ze badasz, i NIE podawaj wynikow, dopoki nie dostaniesz dopisku z gotowa tablica.',
    parameters: { type: 'object', properties: { temat: { type: 'string' } }, required: ['temat'] },
  },
  {
    name: 'tablica_karta',
    description: 'Na otwartej tablicy badawczej wysun na srodek karte o podanym numerze (zanim ja omowisz). numer 0 = widok calosci.',
    parameters: { type: 'object', properties: { numer: { type: 'number' } }, required: ['numer'] },
  },
  {
    name: 'tablica_zamknij',
    description: 'Zamknij tablice badawcza na ekranie.',
    parameters: { type: 'object', properties: {} },
  },
];
export const BOARD_VOICE_PROMPT = '- tablica_badawcza: "zbadaj ...", "zrob research o ...", "przeanalizuj rynek ...". Przy omawianiu wynikow wolaj tablica_karta z numerem karty, ktora wlasnie omawiasz. Mow tylko to, co jest na kartach; niepotwierdzone liczby nazywaj niepotwierdzonymi.';

export async function runBoardTool(name, a = {}) {
  if (name === 'tablica_badawcza') {
    const t = str(a.temat, 160);
    if (!t) return { error: 'podaj temat' };
    const job = startResearch(t);
    return { ok: true, badam: t, uwaga: 'wyniki przyjda osobnym dopiskiem za ok. 30-60 s', klient: { action: 'tablica', params: { job, temat: t } } };
  }
  if (name === 'tablica_karta') return { ok: true, klient: { action: 'tablica-karta', params: { numer: Math.max(0, Math.round(Number(a.numer) || 0)) } } };
  if (name === 'tablica_zamknij') return { ok: true, klient: { action: 'tablica-zamknij', params: {} } };
  return undefined;
}

export default router;
