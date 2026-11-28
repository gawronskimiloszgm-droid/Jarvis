import test from 'node:test';
import assert from 'node:assert/strict';

const B = await import('../server/extras/board.js');
const { LIFE_TOOL_NAMES, runLifeTool } = await import('../server/extras/lifevoice.js');

test('liczby w tekscie: separatory tysiecy, przecinek dziesietny, procent, nie fragment innej liczby', () => {
  const t = B.normalizeNumbers('Sprzedano 1 234 sztuk (12,5%), a w 2025 r. 1.500.000; udzial 3.4 pkt, cena $2,499.');
  assert.match(t, /1234 sztuk \(12\.5%\)/);
  assert.match(t, /1500000/);
  assert.match(t, /\$2499/);
  for (const v of [1234, 12.5, 2025, 1500000, 3.4, 2499]) assert.ok(B.numberInText(v, t), String(v));
  assert.equal(B.numberInText(23, t), false, '23 tylko jako fragment 1234');
  assert.equal(B.numberInText(12, t), false, '12 tylko jako fragment 12.5');
  assert.equal(B.numberInText(99, t), false);
});

const SOURCES = [
  { title: 'Ankieta', url: 'https://a.pl/x', text: 'Udzial gogli: Quest 3 to 25,1%, Quest 2 to 22,4%, Index 9,8%. Ponad 100 tytulow.' },
  { title: 'News', url: 'https://b.pl/y', text: 'W 2026 roku sprzedaz wzrosla.' },
];

test('karty: potwierdzone i niepotwierdzone liczby, odrzucone puste i bledne', () => {
  const cards = B.cleanCards([
    { typ: 'wykres', tytul: 'Udzialy', tekst: 'Ankieta', jednostka: '%', zrodlo: 1, slupki: [{ etykieta: 'Quest 3', wartosc: 25.1 }, { etykieta: 'Quest 2', wartosc: 22.4 }] },
    { typ: 'wykres', tytul: 'Zmyslone', zrodlo: 1, slupki: [{ etykieta: 'A', wartosc: 41 }, { etykieta: 'B', wartosc: 7 }] },
    { typ: 'liczba', tytul: 'Tytuly', liczba: '100+', wartosc_liczbowa: 100, zrodlo: 1 },
    { typ: 'wykres', tytul: 'Jeden slupek', zrodlo: 1, slupki: [{ etykieta: 'A', wartosc: 1 }] },
    { typ: 'teza', tytul: 'Pusta', zrodlo: 2 },
    { typ: 'teza', tytul: 'Wzrost', tekst: 'Sprzedaz rosnie.', zrodlo: 9 },
    { typ: 'cos', tytul: 'Nieznany typ' },
  ], SOURCES);
  assert.deepEqual(cards.map((c) => [c.tytul, c.potwierdzone]), [['Udzialy', true], ['Zmyslone', false], ['Tytuly', true], ['Wzrost', undefined]]);
  assert.equal(cards[3].zrodlo, undefined, 'zrodlo spoza zakresu usuniete');
});

const DEPS = (over = {}) => ({
  generate: async (prompt, schema) => (schema === B.DATA_SCHEMA
    ? { karty: [{ typ: 'wykres', tytul: 'Udzialy', jednostka: '%', zrodlo: 1, slupki: [{ etykieta: 'Quest 3', wartosc: 25.1 }, { etykieta: 'Index', wartosc: 9.8 }] }, { typ: 'liczba', tytul: 'Gry', liczba: '100+', wartosc_liczbowa: 100, zrodlo: 1 }, { typ: 'teza', tytul: 'Nie ta polowa', tekst: 'x', zrodlo: 1 }] }
    : { tytul: 'Gogle VR', streszczenie: 'Quest prowadzi.', wnioski: ['Quest 3 na czele'], karty: [{ typ: 'teza', tytul: 'Wniosek', tekst: 'Rynek rosnie.', zrodlo: 2 }] }),
  searchWeb: async () => [{ title: 'Ankieta', url: 'https://a.pl/x', snippet: 's' }, { title: 'News', url: 'https://b.pl/y', snippet: 's' }],
  fetchPageText: async (url) => SOURCES.find((s) => s.url === url).text.padEnd(400, ' .'),
  images: async () => [{ url: 'https://img.pl/1.jpg', title: 'Quest 3' }],
  ...over,
});

test('badanie: zapytania bez modelu, dwie rownolegle polowy (dane i wnioski), zdjecia miedzy kartami, wynik czesciowy', async () => {
  assert.deepEqual(B.queriesFor('gogle VR', 2026), ['gogle VR', 'gogle VR statystyki dane', 'gogle VR 2026']);
  assert.deepEqual(B.queriesFor('rynek VR 2025', 2026)[2], 'rynek VR 2025 najnowsze wiadomości');
  const steps = [];
  const partials = [];
  const board = await B.research('gogle VR', { onStep: (s) => steps.push(s), onPartial: (b) => partials.push(b.karty.length), deps: DEPS() });
  assert.deepEqual(steps, ['Szukam w sieci (3 zapytania)', 'Czytam 2 strony', 'Układam wyniki w karty']);
  assert.equal(board.tytul, 'Gogle VR');
  assert.equal(board.zrodla.length, 2);
  assert.deepEqual(board.karty.map((c) => c.typ), ['wykres', 'liczba', 'obraz', 'teza'], 'teza z polowy danych odrzucona');
  assert.equal(board.karty[0].potwierdzone, true);
  assert.ok(partials.length >= 1, 'wynik czesciowy przed calym');
  await assert.rejects(B.research('', {}), /Podaj temat/);
});

test('limit czasu: zawieszona polowa nie blokuje tablicy; wolna strona odpada', async () => {
  const t0 = Date.now();
  const board = await B.research('gogle VR', {
    deps: DEPS({
      genMs: 300,
      generate: async (prompt, schema) => (schema === B.DATA_SCHEMA ? new Promise(() => {}) : { tytul: 'T', streszczenie: 'S', karty: [{ typ: 'teza', tytul: 'W', tekst: 'Rynek rosnie.', zrodlo: 1 }] }),
    }),
  });
  assert.ok(Date.now() - t0 < 3000, `trwalo ${Date.now() - t0} ms`);
  assert.deepEqual(board.karty.filter((c) => c.typ !== 'obraz').map((c) => c.tytul), ['W']);
  await assert.rejects(B.research('gogle VR', { deps: DEPS({ genMs: 200, generate: () => new Promise(() => {}) }) }), /nie zdążył/);
});

test('narzedzia glosowe', async () => {
  assert.ok(['tablica_badawcza', 'tablica_karta', 'tablica_zamknij'].every((n) => LIFE_TOOL_NAMES.includes(n)));
  assert.deepEqual((await runLifeTool('tablica_karta', { numer: 3 })).klient, { action: 'tablica-karta', params: { numer: 3 } });
  assert.match((await runLifeTool('tablica_badawcza', {})).error, /temat/);
});
