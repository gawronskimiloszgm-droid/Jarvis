// Tablica badawcza: Jarvis bada temat (kilka zapytan, czyta strony), a wyniki pokazuje jako pływające
// karty: wykresy, kluczowe liczby, tezy, listy, oś czasu i zdjęcia. Każda karta ma źródło, a liczby
// z wykresów i kart liczbowych są sprawdzane w tekście przeczytanych stron: co się nie potwierdzi,
// dostaje oznaczenie "niepotwierdzone" zamiast udawać pewny wynik.
import express from 'express';
import { nanoid } from 'nanoid';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { requireOwner } from '../core/auth.js';
import { withModel } from '../core/geminiChain.js';
import * as memory from '../memory/memory.js';
import { searchWeb, fetchPage, searchImages } from '../connect/websearch.js';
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
// Czas: wyszukiwanie i czytanie ok. 5 s, potem dwa rownolegle, mniejsze wywolania modelu (dane i wnioski)
// z krotkim mysleniem. Wyniki pierwszego ida na ekran od razu, calosc ma twardy limit.
const READ_MS = 5000; // czytanie stron: co nie zdazy, odpada
const GEN_MS = 38000; // jedno wywolanie modelu
const PAGES = 7;
const PAGE_CHARS = 2500;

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
const REFINE_SCHEMA = { type: Type.OBJECT, properties: { zapytania: { type: Type.ARRAY, items: { type: Type.STRING } }, slowa_kluczowe: { type: Type.ARRAY, items: { type: Type.STRING } } }, required: ['zapytania'] };
export const DATA_SCHEMA = { type: Type.OBJECT, properties: { karty: { type: Type.ARRAY, items: CARD } }, required: ['karty'] };
export const TEXT_SCHEMA = {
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
const within = (p, ms, fallback) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);

/** Zapytania bez osobnego wywolania modelu: temat, liczby i najnowsze (rok, gdy go nie ma w temacie). */
export function queriesFor(t, year = new Date().getFullYear()) {
  const q = [t, `${t} statystyki dane`];
  q.push(/\b20\d\d\b/.test(t) ? `${t} najnowsze wiadomości` : `${t} ${year}`);
  return q;
}

// ---------- trafnosc zrodel ----------
const fold = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
const STOP = new Set(['jak', 'dla', 'czy', 'oraz', 'sie', 'jest', 'sa', 'the', 'and', 'for', 'pod', 'nad', 'przez', 'albo', 'lub', 'tak', 'jaki', 'jakie', 'jaka', 'ktore', 'ktory', 'najlepsze', 'najlepszy', 'analiza', 'temat', 'informacje', 'wszystko', 'zbadaj', 'kontekst', 'katem']);
/**
 * Slowa kluczowe tematu jako rdzenie (polska odmiana: "replik", "repliki", "replika" -> "repli"),
 * bez slow pomocniczych i lat. Krotkie skroty (ASG, VR) zostaja w calosci i lapia sie jako osobne slowa.
 */
export function topicKeys(t, extra = []) {
  // "Flex01" -> "flex" i "01": modele pisze sie roznie (SA-F01 Flex, Flex 01).
  const split = (v) => fold(v).split(/[^a-z0-9]+/).flatMap((w) => w.split(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/));
  const words = [...split(t), ...extra.flatMap(split)];
  const keys = new Set();
  for (const w of words) {
    if (!w || STOP.has(w) || /^\d+$/.test(w)) continue;
    if (w.length <= 3) {
      if (w.length >= 2) keys.add(w);
      continue;
    }
    keys.add(w.length === 4 ? w : w.slice(0, Math.min(5, w.length - 1))); // 4 litery w calosci, ale jako poczatek slowa (arms, flex)
  }
  return [...keys];
}
/** Ile slow kluczowych wystepuje w tekscie (krotkie jako osobne slowa, dluzsze jako poczatek slowa). */
export function keyHits(text, keys) {
  const f = ` ${fold(text).replace(/[^a-z0-9]+/g, ' ')} `;
  return keys.filter((k) => (k.length <= 3 ? f.includes(` ${k} `) : f.includes(` ${k}`))).length;
}
/** Strona jest na temat, gdy ma przynajmniej polowe slow kluczowych tematu (min. jedno). */
export const isRelevant = (text, keys, need = Math.max(1, Math.ceil(keys.length * 0.6))) => keys.length === 0 || keyHits(text, keys) >= need;

async function images(query) {
  // Tavily: zdjecia ze stron znalezionych na to zapytanie, wiec na temat (bez opisu, stad "pewne").
  const fromSearch = (await searchImages(query, 4)).filter((i) => !isStockPhoto(i.url) && !/logo|icon|favicon/i.test(i.url)).map((i) => ({ ...i, sure: true }));
  if (fromSearch.length >= 3) return fromSearch;
  return [...fromSearch, ...(await bingImages(query))];
}

async function bingImages(query) {
  try {
    const r = await fetch(`https://www.bing.com/images/async?q=${encodeURIComponent(query)}&first=0&count=30&mmasync=1`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'pl-PL,pl,en' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return [];
    return imagesFromBing(await r.text()).filter((i) => !isStockPhoto(i.url) && !/logo|icon|clipart|vector|ikona/i.test(`${i.title} ${i.url}`)).slice(0, 4);
  } catch {
    return [];
  }
}

// Krotkie myslenie przyspiesza odpowiedz kilkukrotnie; gdy model nie zna tego ustawienia, bez niego.
async function generateJson(contents, schema) {
  const call = (thinking) => withModel((model) => ai.models.generateContent({ model, contents, config: { responseMimeType: 'application/json', responseSchema: schema, ...(thinking && { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }) } }));
  let r;
  try {
    r = await call(true);
  } catch (e) {
    if (!/thinking|invalid argument|INVALID_ARGUMENT|400/i.test(e.message || '')) throw e;
    r = await call(false);
  }
  return parse(r.text, {});
}

const RULES = '- Kazda liczba musi wystepowac w tekscie zrodla podanego w polu zrodlo (numer w nawiasie). Nie licz, nie szacuj, nie zaokraglaj.\n';

/**
 * Badanie tematu. onStep(tekst): co sie dzieje; onPartial(tablica): wyniki pierwszej polowy, zanim
 * dojdzie druga. deps: do testow.
 */
export async function research(topic, { onStep = () => {}, onPartial = () => {}, deps = {} } = {}) {
  const t = str(topic, 160);
  if (!t) throw new Error('Podaj temat do zbadania.');
  const gen = deps.generate || generateJson;
  const search = deps.searchWeb || searchWeb;
  const read = deps.fetchPage || (deps.fetchPageText ? async (u, n) => ({ text: await deps.fetchPageText(u, n), title: '', image: '' }) : fetchPage);
  const findImages = deps.images || images;
  const genMs = deps.genMs || GEN_MS;

  let keys = topicKeys(t);
  const need = Math.max(1, Math.ceil(keys.length * 0.6));
  let imgsP = findImages(t);
  const byUrl = new Map();
  let seen = 0; // ile wynikow w ogole przyszlo (takze nie na temat)
  // Na przemian z kazdego zapytania (rozne strony zamiast pieciu wynikow jednego), tylko trafne.
  // Wynik z Google ma za tytul sama domene, wiec jego trafnosc ocenia dopiero tresc strony.
  const collect = async (queries) => {
    const lists = await Promise.all(queries.map((q) => search(q, 8).catch(() => [])));
    seen += lists.reduce((n, l) => n + l.length, 0);
    for (let i = 0; i < 8; i++) {
      for (const l of lists) {
        const r = l[i];
        if (r?.url && !byUrl.has(r.url) && isRelevant(`${r.title} ${r.snippet} ${r.url}`, keys, need)) byUrl.set(r.url, r);
      }
    }
  };
  // Najpierw sam temat; kolejne zapytania tylko gdy malo stron (kazde zapytanie to wywolanie limitu Google).
  const [first, ...more] = queriesFor(t);
  onStep('Szukam w sieci');
  await collect([first]);
  if (byUrl.size < 4) await collect(more);
  // Wyszukiwarka dala strony o czyms innym (np. "tuning" gitar zamiast replik ASG): model doprecyzowuje.
  if (byUrl.size < 3) {
    onStep('Doprecyzowuję wyszukiwanie');
    const plan = await within(
      gen(`Wyszukiwarka dla tematu "${t}" zwrocila strony nie na temat. Wyjasnij sobie skroty i dziedzine (np. ASG = airsoft) i podaj 3 lepsze, konkretne zapytania (w jezyku, w ktorym najlepiej szukac) oraz 2-4 slowa kluczowe dziedziny, ktore musza byc na trafnej stronie.`, REFINE_SCHEMA).catch(() => ({})),
      12000,
      {},
    );
    const extra = (Array.isArray(plan.slowa_kluczowe) ? plan.slowa_kluczowe : []).map((w) => str(w, 30)).filter(Boolean).slice(0, 4);
    keys = [...new Set([...keys, ...topicKeys('', extra)])];
    const better = (Array.isArray(plan.zapytania) ? plan.zapytania : []).map((q) => str(q, 120)).filter(Boolean).slice(0, 3);
    if (better.length) {
      imgsP = findImages(better[0]); // zdjecia z pierwszego zapytania tez byly zapewne nie na temat
      await collect(better);
    }
  }
  const found = [...byUrl.values()].slice(0, PAGES);
  if (!found.length && !seen) throw new Error('Wyszukiwarki teraz nie odpowiadają (blokują zapytania albo skończył się dzienny limit). Spróbuj za chwilę.');
  if (!found.length) throw new Error(`Nie znalazłem stron na temat „${t}” (wyniki: ${seen}, żaden na temat). Spróbuj nazwać temat inaczej.`);

  onStep(`Czytam ${pl(found.length, 'stronę', 'strony', 'stron')}`);
  const NONE = { text: '', title: '', image: '' };
  const pages = await Promise.all(found.map((r) => within(read(r.url, PAGE_CHARS).catch(() => NONE), READ_MS, NONE)));
  const sources = found
    .map((r, i) => {
      const pg = pages[i] || NONE;
      const own = pg.text && pg.text.length > 300;
      return { title: str(r.title || pg.title, 140), url: r.url, text: own ? pg.text : str(r.snippet, 400), image: own ? pg.image : '' };
    })
    .filter((s) => s.text.length > 60 && isRelevant(`${s.title} ${s.text}`, keys, need));
  if (!sources.length) throw new Error(`Przeczytane strony nie dotyczyły tematu „${t}” (przeczytane: ${pages.filter((x) => x?.text).length} z ${found.length}). Spróbuj nazwać temat inaczej.`);
  // Zdjecia ze stron, ktore Jarvis przeczytal (na temat z definicji), przed tymi z wyszukiwarki obrazow.
  const pageImgs = [];
  for (const s of sources) if (s.image && !pageImgs.some((x) => x.url === s.image)) pageImgs.push({ url: s.image, title: s.title, fromPage: true });

  onStep('Układam wyniki w karty');
  const listing = sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n');
  const head = `Zbadales temat: "${t}". Pisz po polsku, TYLKO na podstawie ponizszych zrodel. Zrodlo, ktore nie dotyczy tego tematu, pomin.\n`;
  const board = {
    id: nanoid(10),
    at: Date.now(),
    temat: t,
    tytul: t,
    streszczenie: '',
    wnioski: [],
    karty: [],
    zrodla: sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url })),
  };
  const data = [];
  const text = [];
  let imgs = [];
  // Kolejnosc kart: dane, potem tezy; zdjecia wplecione miedzy nie jak w kolazu.
  const assemble = () => {
    const cards = [...data, ...text];
    imgs.forEach((im, i) => cards.splice(Math.min(cards.length, 2 + i * 3), 0, { typ: 'obraz', url: im.url, tytul: str(im.title, 90) }));
    board.karty = cards;
  };
  const dataP = within(
    gen(
      `${head}Przygotuj 4-7 kart z DANYMI: "liczba" (jedna kluczowa wartosc: pole liczba to zapis do wyswietlenia, np. "100+" albo "12,5 mld $", wartosc_liczbowa to sama liczba z tekstu), "wykres" (2-8 slupkow z liczbami z JEDNEGO zrodla, jednostka), "os_czasu" (2-7 dat). Pole tekst: krotki podpis, skad dane. Brak liczb w zrodlach: mniej kart.\n${RULES}\n${listing}`,
      DATA_SCHEMA,
    ).catch(() => ({})),
    genMs,
    {},
  ).then((r) => {
    data.push(...cleanCards(r.karty, sources).filter((c) => ['liczba', 'wykres', 'os_czasu'].includes(c.typ)));
  });
  const textP = within(
    gen(
      `${head}Przygotuj: tytul tablicy, streszczenie (2-3 zdania), wnioski (3-5 krotkich punktow) i 3-6 kart: "teza" (najwazniejszy wniosek, 1-2 zdania w polu tekst; zrodla sprzeczne ze soba: teza, ktora to mowi) albo "lista" (3-6 punktow).\n${RULES}\n${listing}`,
      TEXT_SCHEMA,
    ).catch(() => ({})),
    genMs,
    {},
  ).then((r) => {
    if (r.tytul) board.tytul = str(r.tytul, 90);
    board.streszczenie = str(r.streszczenie, 600);
    board.wnioski = (Array.isArray(r.wnioski) ? r.wnioski : []).map((w) => str(w, 160)).filter(Boolean).slice(0, 5);
    text.push(...cleanCards(r.karty, sources).filter((c) => ['teza', 'lista'].includes(c.typ)));
  });
  const partial = () => {
    if (data.length + text.length) {
      assemble();
      onPartial({ ...board, karty: [...board.karty] });
    }
  };
  // Tylko zdjecia, ktorych opis pasuje do tematu (jak przy stronach).
  imgsP = imgsP
    .catch(() => [])
    .then((x) => {
      const ok = x.filter((im, i) => !im.sure && isRelevant(`${im.title} ${im.url}`, keys, need) && x.findIndex((o) => o.title === im.title) === i);
      const all = [...x.filter((im) => im.sure), ...pageImgs, ...ok];
      return all.filter((im, i) => all.findIndex((o) => o.url === im.url) === i).slice(0, 4);
    });
  imgsP.then((x) => (imgs = x));
  await Promise.race([dataP.then(partial), textP.then(partial)]);
  await Promise.all([dataP, textP]);
  imgs = await within(imgsP, 1000, imgs);
  assemble();
  if (!data.length && !text.length) throw new Error('Model nie zdążył ułożyć kart (przeciążony albo za długo myślał). Spróbuj za chwilę.');
  return board;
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
  research(topic, { onStep: (s) => (job.krok = s), onPartial: (b) => (job.board = b), deps })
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
    description: 'Zbadaj temat w sieci i pokaz wyniki na ekranie jako tablice badawcza (wykresy, liczby, tezy, zdjecia, zrodla). Trwa do minuty: po wywolaniu powiedz krotko, ze badasz, i NIE podawaj wynikow, dopoki nie dostaniesz dopisku z gotowa tablica.',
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
