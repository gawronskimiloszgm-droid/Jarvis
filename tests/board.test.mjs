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
  { title: 'Ankieta: gogle VR na Steam', url: 'https://a.pl/x', text: 'Udzial gogli: Quest 3 to 25,1%, Quest 2 to 22,4%, Index 9,8%. Ponad 100 tytulow.' },
  { title: 'News o goglach VR', url: 'https://b.pl/y', text: 'W 2026 roku sprzedaz wzrosla.' },
  { title: 'Recenzja gogli VR', url: 'https://c.pl/z', text: 'Quest 3 jest wygodny.' },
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
  searchWeb: async () => [...SOURCES.map((s) => ({ title: s.title, url: s.url, snippet: 's' })), { title: 'Tuning gitary krok po kroku', url: 'https://gitara.pl/t', snippet: 's' }],
  fetchPageText: async (url) => SOURCES.find((s) => s.url === url).text.padEnd(400, ' .'),
  images: async () => [{ url: 'https://img.pl/1.jpg', title: 'Gogle VR Quest 3' }, { url: 'https://img.pl/2.jpg', title: 'Gitara elektryczna' }, { url: 'https://img.pl/3.jpg', title: 'Gogle VR Quest 3' }],
  ...over,
});

test('badanie: zapytania bez modelu, dwie rownolegle polowy (dane i wnioski), zdjecia miedzy kartami, wynik czesciowy', async () => {
  assert.deepEqual(B.queriesFor('gogle VR', 2026), ['gogle VR', 'gogle VR statystyki dane', 'gogle VR 2026']);
  assert.deepEqual(B.queriesFor('rynek VR 2025', 2026)[2], 'rynek VR 2025 najnowsze wiadomości');
  const steps = [];
  const partials = [];
  const board = await B.research('gogle VR', { onStep: (s) => steps.push(s), onPartial: (b) => partials.push(b.karty.length), deps: DEPS() });
  assert.deepEqual(steps, ['Szukam w sieci', 'Czytam 3 strony', 'Układam wyniki w karty']);
  assert.equal(board.tytul, 'Gogle VR');
  assert.deepEqual(board.zrodla.map((z) => z.url), SOURCES.map((s) => s.url), 'strona o gitarze pominieta');
  assert.deepEqual(board.karty.map((c) => c.typ), ['wykres', 'liczba', 'obraz', 'teza'], 'teza z polowy danych odrzucona, tylko jedno zdjecie na temat');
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

test('trafnosc: rdzenie slow tematu, skroty jako osobne slowa', () => {
  const keys = B.topicKeys('tuning replik ASG');
  assert.deepEqual(keys, ['tunin', 'repli', 'asg']);
  assert.equal(B.keyHits('Tuning samochodow - mtuning.pl', keys), 1);
  assert.equal(B.keyHits('Repliki ASG: tuning AEG krok po kroku', keys), 3);
  assert.equal(B.keyHits('Gasgen tuningowy', keys), 1, 'asg tylko jako osobne slowo');
  assert.equal(B.isRelevant('Tuning auta, chiptuning', keys), false);
  assert.equal(B.isRelevant('Sklep ASG, repliki broni', keys), true);
  assert.deepEqual(B.topicKeys('Jak działa łożysko'), ['dzial', 'lozys']);
  assert.equal(B.isRelevant('cokolwiek', []), true);
});

test('wyszukiwarka nie na temat: model doprecyzowuje zapytania, a gdy nic nie pasuje, jasny blad', async () => {
  const OFF = [{ title: 'Tuning samochodow', url: 'https://mtuning.pl/', snippet: 'Chiptuning aut' }, { title: '3D Tuning', url: 'https://3dtuning.com/', snippet: 'konfigurator aut' }];
  const ASG = [{ title: 'Airsoft: tuning replik AEG', url: 'https://asg.pl/a', snippet: 'Wymiana sprezyny w replice' }, { title: 'Upgrade repliki ASG', url: 'https://asg.pl/b', snippet: 'lufa precyzyjna' }, { title: 'Tuning ASG - poradnik', url: 'https://asg.pl/c', snippet: 'gearbox' }];
  const asked = [];
  const steps = [];
  const deps = DEPS({
    searchWeb: async (q) => (asked.push(q), /airsoft/.test(q) ? ASG : OFF),
    fetchPageText: async (url) => `${url.includes('asg.pl') ? 'Repliki ASG airsoft, tuning gearboxa.' : 'Tuning aut.'}`.padEnd(400, ' .'),
    generate: async (prompt, schema) => (schema.properties.zapytania
      ? { zapytania: ['airsoft tuning replik', 'airsoft upgrade AEG'], slowa_kluczowe: ['airsoft'] }
      : { tytul: 'Tuning replik ASG', streszczenie: 'S', karty: [{ typ: 'teza', tytul: 'W', tekst: 'x', zrodlo: 1 }] }),
    images: async () => [],
  });
  const board = await B.research('tuning replik ASG', { onStep: (s) => steps.push(s), deps });
  assert.ok(steps.includes('Doprecyzowuję wyszukiwanie'));
  assert.ok(asked.includes('airsoft tuning replik'));
  assert.ok(board.zrodla.every((z) => z.url.startsWith('https://asg.pl/')), JSON.stringify(board.zrodla));
  // Nic na temat nawet po doprecyzowaniu: zadnej tablicy z obcych stron.
  await assert.rejects(B.research('tuning replik ASG', { deps: { ...deps, searchWeb: async () => OFF } }), /Nie znalazłem stron na temat/);
});

test('slowa kluczowe modelu: litery i cyfry osobno, 4 litery w calosci; zdjecia z wyszukiwarki, potem ze stron', async () => {
  const keys = B.topicKeys('modyfikacje Specna Arms SA-Flex01');
  assert.deepEqual(keys, ['modyf', 'specn', 'arms', 'flex']);
  assert.ok(B.isRelevant('czym sie roznia repliki Specna Arms SA-F01 Flex', keys));
  const R = (title, host) => ({ title, url: `https://${host}/a`, snippet: '' });
  const PAGES = {
    'https://wiki.pl/a': { text: 'Silnik elektryczny zamienia energie elektryczna na ruch.', title: 'Silnik', image: 'https://wiki.pl/silnik.jpg' },
    'https://auto.pl/a': { text: 'Elektryczne silniki w autach: moment obrotowy od zera.', title: 'Auto', image: 'https://auto.pl/foto.jpg' },
    'https://moto.pl/a': { text: 'Silniki elektryczne a spalinowe - porownanie kosztow.', title: 'Moto', image: '' },
    'https://kuchnia.pl/a': { text: 'Przepis na sernik z rodzynkami.', title: 'Sernik', image: 'https://kuchnia.pl/sernik.jpg' },
  };
  const asked = [];
  const board = await B.research('silniki elektryczne', {
    deps: DEPS({
      searchWeb: async (q) => (asked.push(q), [R('Silnik elektryczny', 'wiki.pl'), R('Silniki elektryczne w aucie', 'auto.pl'), R('Silniki elektryczne', 'moto.pl'), R('Promocja', 'kuchnia.pl')]),
      fetchPage: async (url) => ({ ...PAGES[url], text: PAGES[url].text.padEnd(400, ' .') }),
      images: async () => [{ url: 'https://img.pl/z-wyszukiwarki.jpg', title: '', sure: true }],
      generate: async (prompt, schema) => (schema === B.DATA_SCHEMA ? { karty: [] } : { tytul: 'Silniki', streszczenie: 'S', karty: [{ typ: 'teza', tytul: 'W', tekst: 'x', zrodlo: 1 }] }),
    }),
  });
  assert.equal(asked[0], 'silniki elektryczne');
  assert.deepEqual(board.zrodla.map((z) => z.url), ['https://wiki.pl/a', 'https://auto.pl/a', 'https://moto.pl/a'], 'strona nie na temat odpada');
  assert.deepEqual(board.karty.filter((c) => c.typ === 'obraz').map((c) => c.url), ['https://img.pl/z-wyszukiwarki.jpg', 'https://wiki.pl/silnik.jpg', 'https://auto.pl/foto.jpg']);
});

test('narzedzia glosowe', async () => {
  assert.ok(['tablica_badawcza', 'tablica_karta', 'tablica_zamknij'].every((n) => LIFE_TOOL_NAMES.includes(n)));
  assert.deepEqual((await runLifeTool('tablica_karta', { numer: 3 })).klient, { action: 'tablica-karta', params: { numer: 3 } });
  assert.match((await runLifeTool('tablica_badawcza', {})).error, /temat/);
});
