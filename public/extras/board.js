// Tablica badawcza w stylu J.A.R.V.I.S.: wyniki badania (server/extras/board.js) jako pływające karty
// w hologramowych ramkach: wykresy, kluczowe liczby, tezy, listy, oś czasu i zdjęcia, każda ze źródłem.
// Gdy Jarvis omawia kartę, wysuwa ją na środek, a reszta przygasa. Strzałki / klik: następna karta,
// Esc: powrót do całości albo zamknięcie.
(function () {
  const UI = window.JarvisUI;
  if (!UI || !UI.register) return;
  const { el, api, toast, isOwner } = UI;
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const TYPE = { liczba: 'LICZBA', wykres: 'WYKRES', teza: 'TEZA', lista: 'LISTA', os_czasu: 'OŚ CZASU', obraz: 'OBRAZ' };
  const host = (u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  };
  const fmt = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('pl-PL') : String(Math.round(v * 10) / 10).replace('.', ','));

  let root = null;
  let board = null;
  let focus = 0;
  let poll = null;

  // ---------- karty ----------
  function chart(card) {
    const w = 300;
    const h = 150;
    const max = Math.max(...card.slupki.map((s) => s.wartosc), 0) || 1;
    const bw = Math.min(46, (w - 20) / card.slupki.length - 10);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h + 34}`);
    svg.classList.add('rb-chart');
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs, text) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text != null) n.textContent = text;
      svg.appendChild(n);
      return n;
    };
    mk('line', { x1: 8, y1: h, x2: w - 4, y2: h, class: 'rb-axis' });
    card.slupki.forEach((s, i) => {
      const x = 14 + i * ((w - 20) / card.slupki.length);
      const bh = Math.max(2, (Math.max(0, s.wartosc) / max) * (h - 22));
      const bar = mk('rect', { x, y: h - bh, width: bw, height: bh, class: 'rb-bar', style: `transition-delay:${0.25 + i * 0.08}s` });
      bar.style.transformOrigin = `0 ${h}px`;
      mk('text', { x: x + bw / 2, y: h - bh - 5, class: 'rb-val' }, `${fmt(s.wartosc)}${card.jednostka === '%' ? '%' : ''}`);
      mk('text', { x: x + bw / 2, y: h + 14, class: 'rb-lab' }, s.etykieta.length > 11 ? `${s.etykieta.slice(0, 10)}…` : s.etykieta);
    });
    return svg;
  }

  function cardEl(card, i) {
    const c = el('div', `rb-card rb-${card.typ}`);
    c.dataset.i = String(i + 1);
    // Po wlocie karta "osiada": dalej przesuwa ja juz tylko wysuwanie na srodek.
    c.addEventListener('animationend', () => c.classList.add('rb-settled'), { once: true });
    c.append(el('div', 'rb-tag', `${String(i + 1).padStart(2, '0')} · ${TYPE[card.typ] || ''}`));
    if (card.typ !== 'obraz') c.append(el('div', 'rb-title', card.tytul));
    if (card.typ === 'liczba') c.append(el('div', 'rb-big', card.liczba));
    if (card.typ === 'wykres') {
      c.append(chart(card));
      if (card.jednostka && card.jednostka !== '%') c.append(el('div', 'rb-unit', `jednostka: ${card.jednostka}`));
    }
    if (card.typ === 'lista') {
      const ul = el('ul', 'rb-list');
      for (const p of card.punkty) ul.appendChild(el('li', null, p));
      c.append(ul);
    }
    if (card.typ === 'os_czasu') {
      const tl = el('div', 'rb-tl');
      for (const e of card.wydarzenia) {
        const row = el('div', 'rb-tl-row');
        row.append(el('b', null, e.data), el('span', null, e.opis));
        tl.appendChild(row);
      }
      c.append(tl);
    }
    if (card.typ === 'obraz') {
      const img = el('img');
      img.src = card.url;
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';
      img.onerror = () => c.remove();
      c.append(img);
      if (card.tytul) c.append(el('div', 'rb-cap', card.tytul));
    }
    if (card.tekst && card.typ !== 'obraz') c.append(el('div', card.typ === 'teza' ? 'rb-thesis' : 'rb-cap', card.tekst));
    const src = card.zrodlo && board.zrodla[card.zrodlo - 1];
    const foot = el('div', 'rb-foot');
    if (src) foot.append(el('span', null, `[${src.n}] ${host(src.url)}`));
    if (card.potwierdzone === true) foot.append(el('span', 'rb-ok', '✓ w źródle'));
    if (card.potwierdzone === false) foot.append(el('span', 'rb-warn', '⚠ niepotwierdzone'));
    if (foot.childNodes.length) c.append(foot);
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      const n = Number(c.dataset.i); // numer po ewentualnym dolozeniu kart
      setFocus(focus === n ? 0 : n);
    });
    return c;
  }

  /** Rozklad jak kolaz: siatka z lekkim rozrzutem, karty "wiszace" na roznej glebokosci. */
  function layout() {
    const cards = [...root.querySelectorAll('.rb-card')];
    const area = root.querySelector('.rb-stage').getBoundingClientRect();
    const cols = Math.max(2, Math.min(5, Math.floor(area.width / 330)));
    const cw = area.width / cols;
    const rows = Math.ceil(cards.length / cols);
    const rh = Math.max(250, area.height / Math.max(1, rows));
    cards.forEach((c, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const seed = Math.sin((i + 1) * 12.9898) * 43758.5453;
      const rx = (seed - Math.floor(seed) - 0.5) * 36;
      const ry = (Math.cos(seed) - 0) * 14;
      c.style.left = `${col * cw + (cw - c.offsetWidth) / 2 + rx}px`;
      c.style.top = `${row * rh + 16 + ry}px`;
      c.style.setProperty('--z', `${Math.round((seed - Math.floor(seed)) * 30)}px`);
    });
    root.querySelector('.rb-stage').style.height = `${rows * rh + 40}px`;
  }

  function setFocus(n) {
    if (!root || !board) return;
    const cards = [...root.querySelectorAll('.rb-card')];
    focus = Math.max(0, Math.min(cards.length, Number(n) || 0));
    root.classList.toggle('rb-focusing', focus > 0);
    cards.forEach((c, i) => {
      c.classList.toggle('rb-focus', i + 1 === focus);
      c.style.transform = '';
      if (i + 1 !== focus) return;
      // Na srodek widocznej czesci ekranu, powiekszona, ale cala w kadrze.
      const r = c.getBoundingClientRect();
      const scale = Math.min(2.2, (innerWidth * 0.62) / r.width, (innerHeight * 0.66) / r.height);
      const dx = innerWidth / 2 - (r.left + r.width / 2);
      const dy = innerHeight / 2 - (r.top + r.height / 2);
      c.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    });
  }

  const keyOf = (c) => `${c.typ}|${c.tytul || ''}|${c.url || ''}`;

  /** Rysuje tablice; przy kolejnej wersji tej samej (wyniki czesciowe) zostawia karty, ktore juz sa, i dokleja nowe. */
  function renderBoard(b) {
    const merge = board && board.id === b.id;
    board = b;
    if (!merge) focus = 0;
    const stage = root.querySelector('.rb-stage');
    const old = new Map(merge ? [...stage.querySelectorAll('.rb-card')].map((n) => [n.dataset.key, n]) : []);
    if (!merge) stage.innerHTML = '';
    root.querySelector('.rb-loading').hidden = true;
    root.querySelector('.rb-title-main').textContent = b.tytul;
    root.querySelector('.rb-src-btn').textContent = `ŹRÓDŁA (${b.zrodla.length})`;
    let fresh = 0;
    b.karty.forEach((c, i) => {
      let node = old.get(keyOf(c));
      if (node) {
        node.dataset.i = String(i + 1);
        node.querySelector('.rb-tag').textContent = `${String(i + 1).padStart(2, '0')} · ${TYPE[c.typ] || ''}`;
        old.delete(keyOf(c));
      } else {
        node = cardEl(c, i);
        node.dataset.key = keyOf(c);
        node.style.animationDelay = `${fresh++ * 0.09}s`;
      }
      stage.appendChild(node); // kolejnosc z nowej wersji
    });
    old.forEach((n) => n.remove());
    const sum = root.querySelector('.rb-summary');
    sum.innerHTML = '';
    sum.append(el('div', 'rb-tag', 'WNIOSKI'), el('div', null, b.streszczenie));
    if (b.wnioski.length) {
      const ul = el('ul', 'rb-list');
      for (const w of b.wnioski) ul.appendChild(el('li', null, w));
      sum.append(ul);
    }
    sum.hidden = !b.streszczenie;
    requestAnimationFrame(() => {
      layout();
      stage.classList.add('rb-in');
    });
    setTimeout(layout, 600); // zdjecia zmieniaja wysokosc kart po wczytaniu
  }

  // Lista kart dla modelu, ktory je omawia (z numerami do tablica_karta).
  function describe(b) {
    const line = (c, i) => {
      const n = i + 1;
      if (c.typ === 'wykres') return `${n}. WYKRES "${c.tytul}": ${c.slupki.map((s) => `${s.etykieta} ${s.wartosc}${c.jednostka ? ` ${c.jednostka}` : ''}`).join(', ')}${c.potwierdzone === false ? ' (NIEPOTWIERDZONE)' : ''}`;
      if (c.typ === 'liczba') return `${n}. LICZBA "${c.tytul}": ${c.liczba}${c.potwierdzone === false ? ' (NIEPOTWIERDZONE)' : ''}`;
      if (c.typ === 'lista') return `${n}. LISTA "${c.tytul}": ${c.punkty.join('; ')}`;
      if (c.typ === 'os_czasu') return `${n}. OS CZASU "${c.tytul}": ${c.wydarzenia.map((e) => `${e.data} ${e.opis}`).join('; ')}`;
      if (c.typ === 'obraz') return `${n}. ZDJECIE ${c.tytul || ''}`;
      return `${n}. TEZA "${c.tytul}": ${c.tekst}`;
    };
    return b.karty.map(line).join('\n');
  }

  // ---------- nakladka ----------
  function ensureRoot() {
    if (root) return root;
    root = el('div', 'rb-root');
    const head = el('div', 'rb-head');
    const left = el('div');
    left.append(el('div', 'rb-brand', 'J.A.R.V.I.S. · ANALIZA'), el('div', 'rb-title-main', ''), el('div', 'rb-status', ''));
    const right = el('div', 'rb-actions');
    const srcBtn = el('button', 'rb-btn rb-src-btn', 'ŹRÓDŁA');
    const close = el('button', 'rb-btn rb-x', '✕');
    srcBtn.type = 'button';
    close.type = 'button';
    right.append(srcBtn, close);
    head.append(left, right);
    const loading = el('div', 'rb-loading');
    loading.append(el('div', 'rb-ring'), el('div', 'rb-step', 'Inicjuję analizę'), el('div', 'rb-steps'));
    const stage = el('div', 'rb-stage');
    const summary = el('div', 'rb-summary');
    summary.hidden = true;
    const drawer = el('div', 'rb-drawer');
    drawer.hidden = true;
    root.append(head, loading, summary, stage, drawer);
    srcBtn.addEventListener('click', () => {
      if (!board) return;
      drawer.innerHTML = '';
      drawer.append(el('div', 'rb-tag', 'ŹRÓDŁA'));
      for (const s of board.zrodla) {
        const a = el('a', null, `[${s.n}] ${s.title} · ${host(s.url)}`);
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        drawer.appendChild(a);
      }
      drawer.hidden = !drawer.hidden;
    });
    close.addEventListener('click', closeBoard);
    root.addEventListener('click', () => focus && setFocus(0));
    document.body.appendChild(root);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return root;
  }
  function onKey(e) {
    if (!root) return;
    if (e.key === 'Escape') return focus ? setFocus(0) : closeBoard();
    if (!board) return;
    if (e.key === 'ArrowRight') setFocus(focus >= board.karty.length ? 1 : focus + 1);
    if (e.key === 'ArrowLeft') setFocus(focus <= 1 ? board.karty.length : focus - 1);
  }
  function onResize() {
    if (!root || !board) return;
    const f = focus;
    setFocus(0);
    layout();
    if (f) setTimeout(() => setFocus(f), 50);
  }
  function closeBoard() {
    clearInterval(poll);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    root?.remove();
    root = null;
    board = null;
  }

  /** Badanie w toku: pierscien i kroki, potem tablica i (w rozmowie) prosba o omowienie. */
  function follow(job, temat) {
    ensureRoot();
    board = null;
    root.querySelector('.rb-stage').innerHTML = '';
    root.querySelector('.rb-summary').hidden = true;
    root.querySelector('.rb-loading').hidden = false;
    root.querySelector('.rb-title-main').textContent = temat || '';
    const stepEl = root.querySelector('.rb-step');
    const steps = root.querySelector('.rb-steps');
    steps.innerHTML = '';
    let last = '';
    clearInterval(poll);
    poll = setInterval(async () => {
      if (!root) return clearInterval(poll);
      const r = await api(`/api/board/job/${job}`).catch((e) => ({ status: 'blad', error: e.message }));
      if (r.krok && r.krok !== last) {
        if (last) steps.appendChild(el('div', null, `✓ ${last}`));
        last = r.krok;
        stepEl.textContent = `${r.krok}…`;
      }
      const status = root.querySelector('.rb-status');
      // Wyniki czesciowe: pierwsza polowa kart od razu, reszta dolatuje.
      if (r.status === 'praca' && r.board && r.board.karty.length !== (board?.karty.length || 0)) {
        renderBoard(r.board);
        status.textContent = 'uzupełniam tablicę';
      }
      if (r.status === 'gotowe') {
        clearInterval(poll);
        status.textContent = '';
        renderBoard(r.board);
        if (UI.isLive?.()) {
          UI.liveSend({ type: 'react', text: `Tablica badawcza "${r.board.tytul}" jest na ekranie. Streszczenie: ${r.board.streszczenie}\nKarty:\n${describe(r.board)}\nOmow najwazniejsze wyniki krotko, po kolei (3-5 kart). Przed kazda karta wywolaj tablica_karta z jej numerem; na koniec tablica_karta 0. Niepotwierdzone liczby nazwij niepotwierdzonymi.` });
        }
      } else if (r.status === 'blad') {
        clearInterval(poll);
        root.querySelector('.rb-loading').hidden = false;
        root.querySelector('.rb-status').textContent = '';
        stepEl.textContent = `Analiza przerwana: ${r.error}`;
        if (UI.isLive?.()) UI.liveSend({ type: 'react', text: `Badanie nie wyszlo: ${r.error}. Powiedz to krotko.` });
      }
    }, 1000);
  }

  async function openSaved(id) {
    const b = await api(`/api/board/${id}`);
    ensureRoot();
    renderBoard(b);
  }

  UI.clientActions.tablica = (p) => p?.job && follow(p.job, p.temat);
  UI.clientActions['tablica-karta'] = (p) => setFocus(p?.numer);
  UI.clientActions['tablica-zamknij'] = () => closeBoard();
  UI.researchBoard = { follow, openSaved, setFocus, close: closeBoard };

  const css = el('style', null, `
    .rb-root{position:fixed;inset:0;z-index:9400;overflow:auto;color:#d8f4ff;font-family:system-ui;background:radial-gradient(ellipse at 50% 30%,#06243a 0%,#020a12 60%,#01050a 100%)}
    .rb-root::before{content:'';position:fixed;inset:0;pointer-events:none;background-image:linear-gradient(rgba(51,224,255,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(51,224,255,.06) 1px,transparent 1px);background-size:48px 48px;mask-image:radial-gradient(ellipse at center,#000 40%,transparent 85%)}
    .rb-root::after{content:'';position:fixed;inset:0;pointer-events:none;background:repeating-linear-gradient(0deg,rgba(51,224,255,.035) 0 1px,transparent 1px 4px)}
    .rb-head{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:flex-start;padding:14px 22px;background:linear-gradient(#020a12ee,#020a1200)}
    .rb-brand{font:600 11px monospace;letter-spacing:4px;color:#33e0ff}
    .rb-title-main{font:600 22px system-ui;letter-spacing:.5px;margin-top:4px;text-shadow:0 0 18px rgba(51,224,255,.5)}
    .rb-actions{display:flex;gap:8px}
    .rb-status{font:11px monospace;letter-spacing:2px;color:#7fd8f0;margin-top:4px;min-height:14px}
    .rb-status:not(:empty)::before{content:'◌ ';display:inline-block;animation:rbspin 1.2s linear infinite}
    .rb-btn{background:rgba(4,30,46,.8);border:1px solid rgba(51,224,255,.6);color:#bff3ff;font:600 11px monospace;letter-spacing:2px;padding:8px 12px;border-radius:4px;cursor:pointer}
    .rb-x{border-color:rgba(255,107,107,.6);color:#ff9b9b}
    .rb-loading{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;pointer-events:none}
    .rb-ring{width:150px;height:150px;border-radius:50%;border:2px solid rgba(51,224,255,.25);border-top-color:#33e0ff;border-right-color:#33e0ff;box-shadow:0 0 40px rgba(51,224,255,.35),inset 0 0 30px rgba(51,224,255,.2);animation:rbspin 1.2s linear infinite}
    @keyframes rbspin{to{transform:rotate(360deg)}}
    .rb-step{font:600 14px monospace;letter-spacing:2px;color:#9fe8ff}
    .rb-steps{font:12px monospace;color:#5fa8c0;text-align:center;line-height:1.7}
    .rb-stage{position:relative;margin:6px 18px 60px;perspective:1200px}
    .rb-card{position:absolute;width:300px;padding:10px 12px 8px;background:linear-gradient(160deg,rgba(6,34,52,.82),rgba(3,14,24,.88));border:1px solid rgba(51,224,255,.55);box-shadow:0 0 22px rgba(51,224,255,.18),inset 0 0 20px rgba(51,224,255,.06);border-radius:3px;cursor:pointer;opacity:0;transform:translateZ(var(--z,0px)) scale(.7);transition:transform .7s cubic-bezier(.2,.8,.2,1),opacity .5s,filter .5s,box-shadow .4s}
    .rb-in .rb-card:not(.rb-settled){animation:rbin .7s cubic-bezier(.2,.8,.2,1) both}
    .rb-card.rb-settled{opacity:1;transform:translateZ(var(--z,0px))}
    @keyframes rbin{from{opacity:0;transform:translateY(30px) scale(.7)}to{opacity:1;transform:translateZ(var(--z,0px)) scale(1)}}
    .rb-card::before,.rb-card::after{content:'';position:absolute;width:14px;height:14px;border:2px solid #33e0ff;pointer-events:none}
    .rb-card::before{left:-3px;top:-3px;border-right:none;border-bottom:none}
    .rb-card::after{right:-3px;bottom:-3px;border-left:none;border-top:none}
    .rb-card:hover{box-shadow:0 0 30px rgba(51,224,255,.4)}
    .rb-focusing .rb-card{opacity:.16 !important;filter:blur(2px)}
    .rb-focusing .rb-card.rb-focus{opacity:1 !important;filter:none;z-index:20;box-shadow:0 0 60px rgba(51,224,255,.6)}
    .rb-tag{font:600 10px monospace;letter-spacing:2px;color:#33e0ff;opacity:.85;margin-bottom:4px}
    .rb-title{font:600 14px system-ui;margin-bottom:6px}
    .rb-big{font:700 46px monospace;color:#7ff0ff;text-shadow:0 0 22px rgba(51,224,255,.7);line-height:1.1;margin:4px 0}
    .rb-chart{width:100%;height:auto;display:block}
    .rb-axis{stroke:rgba(51,224,255,.5);stroke-width:1}
    .rb-bar{fill:#33e0ff;opacity:.85;transform:scaleY(0);transition:transform .8s cubic-bezier(.2,.8,.2,1)}
    .rb-in .rb-bar{transform:scaleY(1)}
    .rb-val{fill:#d8f4ff;font:600 10px monospace;text-anchor:middle}
    .rb-lab{fill:#8fc8da;font:9px system-ui;text-anchor:middle}
    .rb-unit,.rb-cap{font-size:11px;color:#8fc8da;margin-top:4px}
    .rb-thesis{border-left:2px solid #33e0ff;padding-left:8px;font-size:13px;line-height:1.4}
    .rb-list{margin:2px 0 0;padding-left:16px;font-size:12.5px;line-height:1.45}
    .rb-list li::marker{content:'▸ ';color:#33e0ff}
    .rb-tl-row{display:flex;gap:8px;font-size:12px;padding:3px 0;border-left:1px solid rgba(51,224,255,.5);padding-left:8px}
    .rb-tl-row b{color:#7ff0ff;min-width:62px;font-family:monospace}
    .rb-obraz img{width:100%;max-height:200px;object-fit:cover;display:block;border:1px solid rgba(51,224,255,.35);filter:saturate(.85) contrast(1.05)}
    .rb-foot{display:flex;justify-content:space-between;gap:6px;margin-top:6px;font:10px monospace;color:#6fa9bd}
    .rb-ok{color:#5df2b0}.rb-warn{color:#ffc069}
    .rb-summary{position:relative;margin:0 22px 10px;max-width:900px;padding:10px 14px;background:rgba(2,14,24,.7);border-left:2px solid #33e0ff;font-size:13px;line-height:1.4;transition:opacity .5s,filter .5s}
    .rb-focusing .rb-summary{opacity:.2;filter:blur(2px)}
    .rb-drawer{position:fixed;right:18px;top:70px;bottom:20px;width:min(380px,80vw);overflow:auto;padding:12px;background:rgba(2,14,24,.95);border:1px solid rgba(51,224,255,.5);z-index:7;display:flex;flex-direction:column;gap:8px}
    .rb-drawer a{color:#bff3ff;font-size:12px;text-decoration:none;border-bottom:1px solid rgba(51,224,255,.15);padding-bottom:6px}
    @media (max-width:700px){.rb-card{width:min(300px,86vw)}}
  `);
  document.head.appendChild(css);

  // ---------- modul ----------
  const panel = {
    title: 'TABLICA BADAWCZA',
    glyph: '🔬',
    wide: true,
    build(body) {
      body.innerHTML = '';
      if (!isOwner()) return body.appendChild(el('div', 'hint', 'Wymaga zalogowania.'));
      const inp = el('input', 'inp');
      inp.placeholder = 'Temat do zbadania, np. rynek gogli VR w 2026, magazyny energii w Polsce';
      inp.style.flex = '1 1 260px';
      const go = el('button', 'btn primary', 'BADAJ');
      const start = async () => {
        if (!inp.value.trim()) return;
        const r = await api('/api/board', json('POST', { temat: inp.value.trim() }));
        follow(r.job, inp.value.trim());
      };
      go.addEventListener('click', () => start().catch((e) => toast(e.message)));
      inp.addEventListener('keydown', (e) => e.key === 'Enter' && start().catch((er) => toast(er.message)));
      const row = el('div', 'field');
      row.style.cssText = 'gap:6px;flex-wrap:wrap;margin:6px 0';
      row.append(inp, go);
      const list = el('div');
      body.append(el('div', 'w-dim', 'Jarvis szuka w sieci, czyta strony i układa wyniki w karty z wykresami, liczbami i źródłami. Liczby sprawdza w przeczytanych tekstach. Głosem: „Jarvis, zbadaj …”.'), row, el('div', 'sub', 'Poprzednie analizy:'), list);
      api('/api/board/list').then((r) => {
        if (!r.boards.length) list.appendChild(el('div', 'w-dim', 'Brak.'));
        for (const b of r.boards) {
          const item = el('div', 'row-text', `${new Date(b.at).toLocaleDateString('pl-PL')} · ${b.tytul} · ${b.kart} kart`);
          item.style.cursor = 'pointer';
          item.addEventListener('click', () => openSaved(b.id).catch((e) => toast(e.message)));
          list.appendChild(item);
        }
      }).catch((e) => (list.textContent = e.message));
    },
  };
  UI.register({ id: 'badania', title: 'Tablica badawcza', sub: 'analiza tematu: wykresy, liczby, źródła', icon: '🔬', owner: true, group: 'Wiedza', panels: { board: panel } });
})();
