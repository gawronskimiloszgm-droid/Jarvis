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
    W._resetTavily();
    const r = await W.searchWeb('cokolwiek', 3);
    assert.deepEqual(r.map((x) => x.url), ['https://c.pl/']);
    assert.deepEqual(asked, ['api.tavily.com', 'html.duckduckgo.com', 'lite.duckduckgo.com']);
  } finally {
    globalThis.fetch = real;
    W._resetTavily();
  }
});

test('Tavily najpierw (bez klucza), zdjecia z tego samego wywolania; po odmowie DuckDuckGo, a smieci z Binga odrzucone', async () => {
  const real = globalThis.fetch;
  const asked = [];
  let tavilyOk = true;
  const garbage = '<ol><li class="b_algo"><h2><a href="https://zhidao.baidu.com/q">金色的CMYK值是多少</a></h2><p>x</p></li><li class="b_algo"><h2><a href="https://www.transfermarkt.de/juve">Juventus Turin</a></h2><p>y</p></li></ol>';
  globalThis.fetch = async (url, opts = {}) => {
    asked.push(new URL(url).host);
    if (url.includes('tavily')) {
      assert.equal(opts.headers['X-Tavily-Access-Mode'], 'keyless');
      if (!tavilyOk) return { ok: false, status: 429, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ results: [{ title: 'Repliki ASG - militaria', url: 'https://militaria.pl/c/asg', content: 'Sklep ASG' }, { title: 'Tavily', url: 'https://tavily.com/knowledge/x', content: 'x' }], images: ['https://img.pl/a.jpg', 'http://zle.pl/b.jpg'] }) };
    }
    if (url.includes('duckduckgo')) return { ok: true, status: 202, text: async () => '<html>anomaly</html>' };
    return { ok: true, status: 200, text: async () => garbage };
  };
  try {
    W._resetTavily();
    assert.deepEqual((await W.searchWeb('repliki ASG', 5)).map((r) => r.url), ['https://militaria.pl/c/asg']);
    assert.deepEqual(await W.searchImages('repliki ASG'), [{ url: 'https://img.pl/a.jpg', title: '' }]);
    assert.deepEqual(asked, ['api.tavily.com'], 'zdjecia z pamieci, bez drugiego wywolania');
    W._resetTavily();
    tavilyOk = false;
    asked.length = 0;
    assert.deepEqual(await W.searchWeb('repliki ASG', 5), [], 'lepiej nic niz obce strony');
    assert.deepEqual(asked, ['api.tavily.com', 'html.duckduckgo.com', 'lite.duckduckgo.com', 'www.bing.com']);
    asked.length = 0;
    await W.searchWeb('inne zapytanie', 5);
    assert.ok(!asked.includes('api.tavily.com'), 'po limicie przerwa w pytaniu Tavily');
    assert.equal(W.resultsMatch('repliki ASG', [{ title: 'Repliki ASG - sklep', snippet: '', url: 'https://a.pl' }]), true);
  } finally {
    globalThis.fetch = real;
    W._resetTavily();
  }
});
