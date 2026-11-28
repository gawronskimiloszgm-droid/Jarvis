import test from 'node:test';
import assert from 'node:assert/strict';

const W = await import('../server/connect/websearch.js');

test('zapasowe wyszukiwarki: DuckDuckGo lite i Bing z przekierowaniami', () => {
  const lite = '<table><tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.pl%2Fx&rut=1">Tytul A</a></td></tr><tr><td class="result-snippet">Opis A</td></tr></table>';
  assert.deepEqual(W.parseResults('ddg-lite', lite, 5), [{ title: 'Tytul A', url: 'https://a.pl/x', snippet: 'Opis A' }]);
  const enc = Buffer.from('https://b.pl/y?z=1').toString('base64').replace(/=+$/, '');
  const bing = `<ol><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=a1${enc}&ntb=1">Tytul B</a></h2><div class="b_caption"><p>Opis B</p></div></li><li class="b_algo"><h2><a href="javascript:x">Zly</a></h2></li></ol>`;
  assert.deepEqual(W.parseResults('bing', bing, 5), [{ title: 'Tytul B', url: 'https://b.pl/y?z=1', snippet: 'Opis B' }]);
});

test('gdy DuckDuckGo blokuje, wyniki z nastepnej wyszukiwarki', async () => {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(new URL(url).host);
    if (url.includes('html.duckduckgo')) return { ok: true, status: 202, text: async () => '<html>anomaly</html>' };
    return { ok: true, status: 200, text: async () => '<a class="result-link" href="https://c.pl/">C</a>' };
  };
  try {
    const r = await W.searchWeb('cokolwiek', 3);
    assert.deepEqual(r.map((x) => x.url), ['https://c.pl/']);
    assert.deepEqual(asked, ['html.duckduckgo.com', 'lite.duckduckgo.com']);
  } finally {
    globalThis.fetch = real;
  }
});
