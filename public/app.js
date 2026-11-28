// J.A.R.V.I.S. - warstwa interfejsu zbudowana od zera.
//
// Zamiast statycznego ukladu: przestrzen robocza z panelami, ktore mozna
// swobodnie przesuwac i skalowac (mysza i palcem). Uklad zapisuje sie
// lokalnie, wiec zostaje miedzy uruchomieniami.
//
// Dostep: wlasciciel loguje sie haslem i ma pelnie funkcji; gosc moze
// rozmawiac, pytac o pogode i szukac w sieci. Prawdziwa blokada jest na
// serwerze - to tutaj tylko chowa niedostepne rzeczy z oczu.

// ---------- Stan ----------

// Blokada przy kazdym wejsciu: localStorage trzyma tylko klucz urzadzenia, a dostep daje sesja
// (sessionStorage - znika po zamknieciu aplikacji) wydana po rozpoznaniu twarzy albo hasle.
const sessionValid = (tok) => {
  const exp = Number(String(tok || '').split('.')[1]);
  return Boolean(tok) && String(tok).startsWith('session.') && exp > Date.now() + 60000;
};
const savedSession = (() => {
  try {
    const s = sessionStorage.getItem('jarvis.session');
    return sessionValid(s) ? s : null;
  } catch {
    return null;
  }
})();

const store = {
  token: savedSession || localStorage.getItem('jarvis.token') || null,
  locked: false,
  role: 'guest',
  audioLevel: 0,
  live: false,
  wantLive: false,
  location: null,
  user: localStorage.getItem('jarvis.user') || '',
  factCount: null,
  todoCount: null,
  // Stan calego systemu z magistrali serwera: nominal | design | focus |
  // threat | recovery. Maluje interfejs i steruje swiatlem w pokoju.
  posture: null,
  // Czy serwer ma w ogole skonfigurowana usluge klonowania glosu -
  // ustawiane raz przy starcie z /api/health. Bez tego przelacznik w
  // Ustawieniach nie ma czym sterowac.
  cloneVoiceConfigured: false,
  liveClonedVoiceDefault: false,
};

const isOwner = () => store.role === 'owner';

// ---------- Drobiazgi ----------

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function toast(msg, kind = 'bad') {
  const n = el('div', `toast ${kind === 'ok' ? 'ok' : ''}`, msg);
  $('#toasts').appendChild(n);
  window.SFX?.play(kind === 'ok' ? 'ok' : 'err');
  window.dispatchEvent(new CustomEvent('jarvis:toast', { detail: { kind, msg } }));
  setTimeout(() => n.remove(), 4800);
}

function authHeaders(extra = {}) {
  return store.token ? { ...extra, Authorization: `Bearer ${store.token}` } : extra;
}

async function api(url, options = {}) {
  const res = await fetch(url, { ...options, headers: authHeaders(options.headers || {}) });
  if (res.status === 403) throw new Error('Brak uprawnien');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Blad ${res.status}`);
  }
  return res.json();
}

// Stan pokazujemy w trzech miejscach naraz: naglowek centrum, ekran
// spoczynku i podpis pod rdzeniem w kolumnie rozmowy.
function setState(text) {
  const head = $('#headStatus');
  if (head) head.textContent = String(text).toLowerCase();
  const idle = $('#idleStatus');
  if (idle) idle.textContent = text;
}

// ---------- Moduly ----------
//
// Dwa ekrany: SPOCZYNEK (sam rdzen, zegar, skroty) i CENTRUM OPERACYJNE
// (naglowek, kolumna modulow, tresc, stala kolumna rozmowy).
//
// Rozmowa NIE jest modulem - siedzi na stale w prawej kolumnie, wiec
// transkrypcja jest widoczna niezaleznie od tego, co ogladasz.
//
// Kazdy modul buduje sie raz i zostaje w DOM (chowamy, nie kasujemy) -
// dzieki temu kamera nie gasnie przy zajrzeniu gdzie indziej.

const MODULES = [
  { id: 'dash', title: 'Pulpit', sub: 'przeglad operacyjny', badge: 'LIVE', panels: ['clock', 'weather', 'link'] },
  { id: 'sys', title: 'Systemy', sub: 'stan urzadzenia i lacza', panels: ['link'] },
  { id: 'tasks', title: 'Zadania', sub: 'kolejka i przypomnienia', owner: true, panels: ['tasks', 'alerts'] },
  { id: 'know', title: 'Wiedza', sub: 'pamiec i kronika rozmow', owner: true, panels: ['mind'] },
  { id: 'money', title: 'Wydatki', sub: 'rejestr i podsumowanie', owner: true, panels: ['money'] },
  { id: 'eye', title: 'Kamera', sub: 'podglad na zywo', owner: true, panels: ['eye'] },
  { id: 'perimeter', title: 'Perymetr', sub: 'kamery RTSP i alerty', owner: true, panels: ['perimeter'] },
  { id: 'machine', title: 'Maszyna', sub: 'obciazenie laptopa', owner: true, panels: ['machine'] },
  { id: 'sentinel', title: 'Wartownik', sub: 'sledzone tematy', owner: true, panels: ['sentinel'] },
  { id: 'cad', title: 'Studio 3D', sub: 'projekty, plany, Blender', owner: true, panels: ['cad'] },
  { id: 'find', title: 'Wyszukiwanie', sub: 'wyniki z sieci', panels: ['find'] },
  { id: 'dev', title: 'Urzadzenie', sub: 'sterowanie i uprawnienia', owner: true, panels: ['grip', 'bubble'] },
  { id: 'agent', title: 'Agent', sub: 'wieloetapowe rozumowanie', owner: true, panels: ['agent'] },
  { id: 'set', title: 'Ustawienia', sub: 'profil asystenta', panels: ['settings'] },
  { id: 'logs', title: 'Logi', sub: 'strumien zdarzen', panels: ['logs'] },
];

const MODULE_ICONS = {
  dash: '◈', sys: '◉', tasks: '☷', know: '⚙', money: '◆',
  eye: '◉', perimeter: '△', machine: '■', sentinel: '◎', cad: '⬢',
  find: '●', dev: '⬡', agent: '◇', set: '⚙', logs: '≡',
};

// Grupy w szynie nawigacji - przy dwudziestu kilku modulach plaska lista
// przestala sie miescic. Dodatki podaja grupe w JarvisUI.register({ group }).
const DOCK_GROUPS = ['Glowne', 'Komputer', 'Wiedza', 'Dom', 'System'];
const MODULE_GROUP = {
  dash: 'Glowne', tasks: 'Glowne', know: 'Wiedza', money: 'Dom', eye: 'Dom', perimeter: 'Dom',
  machine: 'Komputer', sentinel: 'Wiedza', cad: 'Dom', find: 'Wiedza', dev: 'Komputer', agent: 'Wiedza',
  set: 'System', logs: 'System', sys: 'System',
};

const LIVE_PANELS = new Set();
const panelLive = (id) => LIVE_PANELS.has(id);
const moduleById = (id) => MODULES.find((m) => m.id === id);

// ---------- Silnik sceny (mostek dowodzenia) ----------
//
// Zadna swobodna tablica z przeciaganymi oknami - szyna nawigacji po lewej
// (#dock) i JEDNA aktywna scena na srodku (#board). Kazdy modul nadal
// buduje sie raz i zostaje w DOM (chowany, nie kasowany - kamera nie gasnie
// przy przejsciu gdzie indziej), ale widac na raz tylko jeden, z przejsciem
// (patrz .stage-panel.show w CSS). Zapamietuje sie tylko to, KTORY modul
// byl ostatnio na scenie - nie ma juz pozycji/rozmiaru do pilnowania.

const WINDOWS = new Map(); // id -> { win, body }
let activeModule = null;

const ACTIVE_KEY = 'jarvis.activeModule';
const PRELOGOUT_KEY = 'jarvis.preLogoutModule';

function isWindowOpen(id) {
  return activeModule === id;
}

function getSavedModule() {
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function setSavedModule(id) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* localStorage moze byc niedostepny (tryb prywatny) - po prostu nie zapamieta */
  }
}

function buildWindowChrome(id, title, icon) {
  const win = el('section', 'stage-panel');
  win.dataset.win = id;
  win.hidden = true;

  const bar = el('div', 'stage-titlebar');
  const titleEl = el('span', 'stage-title');
  titleEl.append(el('span', 'stage-ico', icon || '◇'), document.createTextNode(title));
  bar.appendChild(titleEl);

  const body = el('div', 'stage-body');
  win.append(bar, body);
  return { win, body };
}

function openWindow(id) {
  const mod = moduleById(id);
  if (!mod) return;
  if (mod.owner && !isOwner()) {
    toast('Ten modul wymaga zalogowania.');
    return;
  }

  let entry = WINDOWS.get(id);
  if (!entry) {
    const { win, body } = buildWindowChrome(id, mod.title, MODULE_ICONS[id]);
    mod.panels.forEach((pid) => {
      const def = PANEL_DEFS[pid];
      if (!def) return;
      const card = el('div', `card${def.wide ? ' wide' : ''}`);
      const head = el('div', 'card-head');
      head.append(el('span', 'gl', def.glyph), el('span', null, def.title));
      const cbody = el('div', 'card-body');
      card.append(head, cbody);
      body.appendChild(card);
      LIVE_PANELS.add(pid);
      def.build(cbody);
    });
    $('#board').appendChild(win);
    entry = { win, body };
    WINDOWS.set(id, entry);
  }

  if (activeModule && activeModule !== id) {
    const prev = WINDOWS.get(activeModule);
    if (prev) {
      prev.win.classList.remove('show');
      prev.win.hidden = true;
    }
  }

  entry.win.hidden = false;
  requestAnimationFrame(() => entry.win.classList.add('show'));
  const prevModule = activeModule;
  activeModule = id;
  setSavedModule(id);
  if (prevModule !== id) window.dispatchEvent(new CustomEvent('jarvis:module', { detail: { id, title: mod.title, from: prevModule } }));
  mod.panels.forEach((pid) => PANEL_DEFS[pid]?.refresh?.());
  syncDock();
}

// W modelu jednej sceny "zamkniecie" oznacza powrot do pulpitu - nie ma
// sensu chowac aktywnego modulu bez pokazania czegokolwiek w zamian.
function closeWindow(id) {
  if (activeModule === id) openWindow('dash');
}

function railCollapsed() {
  try {
    return new Set(JSON.parse(localStorage.getItem('jarvis.railCollapsed') || '[]'));
  } catch {
    return new Set();
  }
}

function buildDock() {
  const dock = $('#dock');
  dock.innerHTML = '';
  const collapsed = railCollapsed();
  const groups = [...DOCK_GROUPS, ...new Set(MODULES.map((m) => MODULE_GROUP[m.id] || 'Inne'))].filter((g, i, a) => a.indexOf(g) === i);
  groups.forEach((g) => {
    const mods = MODULES.filter((m) => (MODULE_GROUP[m.id] || 'Inne') === g);
    if (!mods.length) return;
    const sec = el('div', 'dock-group');
    sec.dataset.group = g;
    if (collapsed.has(g)) sec.classList.add('collapsed');
    const head = el('button', 'dock-group-head', g);
    head.type = 'button';
    head.addEventListener('click', () => {
      sec.classList.toggle('collapsed');
      const now = railCollapsed();
      sec.classList.contains('collapsed') ? now.add(g) : now.delete(g);
      try {
        localStorage.setItem('jarvis.railCollapsed', JSON.stringify([...now]));
      } catch {
        /* bez localStorage grupy po prostu nie pamietaja stanu */
      }
    });
    sec.appendChild(head);
    mods.forEach((m) => {
      const b = el('button', 'dock-btn');
      b.type = 'button';
      b.dataset.mod = m.id;
      b.title = m.sub ? `${m.title} - ${m.sub}` : m.title;
      b.append(el('span', 'dock-ico', MODULE_ICONS[m.id] || '◇'), el('span', 'dock-lbl', m.title));
      b.addEventListener('click', () => openWindow(m.id));
      sec.appendChild(b);
    });
    dock.appendChild(sec);
  });
  syncDock();
}

function syncDock() {
  document.querySelectorAll('.dock-btn').forEach((b) => {
    const m = moduleById(b.dataset.mod);
    const on = activeModule === b.dataset.mod;
    b.classList.toggle('on', on);
    b.classList.toggle('off', Boolean(m?.owner) && !isOwner());
    if (on) b.closest('.dock-group')?.classList.add('has-active');
  });
  document.querySelectorAll('.dock-group').forEach((g) => {
    if (!g.querySelector('.dock-btn.on')) g.classList.remove('has-active');
  });
}

// Pierwsze uruchomienie: Pulpit. Kolejne wizyty: ten modul, ktory byl na
// scenie, gdy ostatnio zamykales appke.
function restoreBoard() {
  const saved = getSavedModule();
  const mod = saved && moduleById(saved);
  openWindow(mod && (!mod.owner || isOwner()) ? saved : 'dash');
}

// Po wylogowaniu modul wlasciciela znika RAZEM z wczytana trescia - inaczej
// gosc zobaczylby cudze zadania czy pamiec. Zapamietujemy, co to bylo, zeby
// po ponownym zalogowaniu wrocic dokladnie tam, a nie zawsze na pulpit.
function dropOwnerModules() {
  if (activeModule && moduleById(activeModule)?.owner) {
    try {
      localStorage.setItem(PRELOGOUT_KEY, activeModule);
    } catch {
      /* localStorage moze byc niedostepny */
    }
  }
  const wasOwnerActive = Boolean(moduleById(activeModule)?.owner);
  MODULES.filter((m) => m.owner).forEach((m) => {
    const entry = WINDOWS.get(m.id);
    if (!entry) return;
    if (m.id === 'eye') camOff();
    entry.win.remove();
    WINDOWS.delete(m.id);
    m.panels.forEach((p) => LIVE_PANELS.delete(p));
  });
  if (wasOwnerActive) {
    activeModule = null;
    openWindow('dash');
  }
  syncDock();
}

// Rozmowa to staly pasek boczny (#comms), nie okno do przeciagania - nic
// tu juz nie trzeba spinac, funkcja zostaje jako no-op dla zgodnosci z
// miejscem wywolania przy starcie appki.
function initTalkWindow() {}

// ---------- Dziennik zdarzen ----------
// Prawdziwe zdarzenia aplikacji, nie generowany szum: logowanie, mikrofon,
// akcje na urzadzeniu, bledy. Modul "Logi" czyta wlasnie to.

const EVENTS = [];

function logEvent(source, message, kind = 'info') {
  EVENTS.unshift({ source, message, kind, at: new Date() });
  if (EVENTS.length > 200) EVENTS.length = 200;
  window.dispatchEvent(new CustomEvent('jarvis:event', { detail: { source, message, kind } }));
  if (panelLive('logs')) drawLogs();
}

function drawLogs() {
  const box = $('#logList');
  if (!box) return;
  box.innerHTML = '';
  if (!EVENTS.length) {
    box.appendChild(el('div', 'hint', 'Brak zdarzen w tej sesji.'));
    return;
  }
  EVENTS.forEach((e) => {
    const row = el('div', 'kv');
    const t = e.at.toLocaleTimeString('pl-PL', { hour12: false });
    row.append(el('span', null, `${t}  ${e.source}`));
    const b = el('b', e.kind === 'bad' ? '' : 'good', e.message);
    if (e.kind === 'bad') b.style.color = 'var(--red)';
    row.appendChild(b);
    box.appendChild(row);
  });
}

// ---------- Przelaczanie ekranow ----------

function enterOps(moduleId) {
  $('#idle').hidden = true;
  $('#ops').hidden = false;
  if (moduleId) openWindow(moduleId);
}

function exitOps() {
  $('#ops').hidden = true;
  $('#idle').hidden = false;
}

function opsVisible() {
  return !$('#ops').hidden;
}


// ---------- Projektowanie 3D ----------

let cadView = null;
let lastDesign = null;

async function runDesign(spec) {
  if (!isOwner()) return toast('Projektowanie wymaga zalogowania.');

  const body = spec || {
    loadKg: parseFloat($('#cadLoad')?.value) || 5,
    shelfDepth: parseFloat($('#cadArm')?.value) || 45,
    plateW: parseFloat($('#cadWidth')?.value) || 60,
    thickness: parseFloat($('#cadThick')?.value) || 5,
    material: $('#cadMat')?.value || 'PLA',
  };

  setCoreState('PROJEKTUJE');
  try {
    const model = await api('/api/cad', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    lastDesign = model;
    logEvent('cad', `model ${model.id}: ${model.strength.verdict.toLowerCase()}`, model.strength.ok ? 'info' : 'bad');
    drawCadInfo(model);
    mountCadView(model);
    window.SFX?.play(model.strength.ok ? 'ok' : 'err');
  } catch (err) {
    toast(err.message || 'Nie udalo sie wygenerowac modelu.');
  } finally {
    setCoreState(store.live ? 'SLUCHAM' : 'GOTOWY');
  }
}

function mountCadView(model) {
  const cv = $('#cadCanvas');
  if (!cv || !window.CADView) return;
  cadView?.stop();
  cadView = window.CADView(cv, model);
  window.dispatchEvent(new CustomEvent('jarvis:cad-model', { detail: { model } }));
}

// Przycisk drukowania jest wspolny dla obu ukladow panelu (wspornik i
// zlozenie z brył) - zawsze widoczny, bo brak skonfigurowanej drukarki to
// stan normalny, nie blad: serwer po prostu odpowie jasnym komunikatem.
function printButton(id) {
  const btn = el('button', 'btn', 'WYDRUKUJ');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const prevText = btn.textContent;
    btn.textContent = 'WYSYLAM...';
    try {
      await api(`/api/cad/${id}/print`, { method: 'POST' });
      toast('Wyslano do drukarki.', 'ok');
    } catch (err) {
      toast(err.message || 'Nie udalo sie wyslac do drukarki.');
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });
  return btn;
}

function drawCadInfo(model) {
  const box = $('#cadInfo');
  if (!box) return;
  box.innerHTML = '';

  if (!model) {
    box.appendChild(
      el('div', 'hint', 'Podaj parametry wspornika ponizej, albo popros Jarvisa glosem/na czacie o cokolwiek: "zaprojektuj uchwyt na 15 funtow" albo "zrob mi podstawke pod telefon".')
    );
    return;
  }

  const s = model.strength;

  // Zlozenia z brył (zaprojektuj_model) nie maja analizy wytrzymalosci -
  // to inna geometria niz belka wspornikowa, wzor sigma=M/W by tu klamal.
  // Panel wtedy pokazuje tylko geometrie, bez werdyktu/mapy naprezen.
  if (!s) {
    if (model.nazwa) box.appendChild(el('div', 'big-num', model.nazwa)).style.fontSize = '17px';
    const rows = [
      ['WYMIARY', model.sizeMm.join(' x ') + ' mm'],
      ['MATERIAL', model.params?.material || 'PLA'],
      ['MASA ~', `${model.massEstimateG} g`],
      ['OBJETOSC', `${model.volumeCm3} cm3`],
      ['TROJKATOW', model.triangles],
    ];
    rows.forEach(([k, v]) => {
      const r = el('div', 'kv');
      r.append(el('span', null, k), el('b', null, String(v)));
      box.appendChild(r);
    });
    const basis = el('div', 'sub');
    basis.style.cssText = 'margin-top:10px; line-height:1.6; letter-spacing:0; text-transform:none';
    basis.textContent = 'Prosty model geometryczny ze zlozenia brył, bez symulacji wytrzymalosciowej.';
    box.appendChild(basis);

    const actions = el('div', 'field');
    actions.style.marginTop = '10px';
    const dl = el('a', 'btn', 'POBIERZ STL');
    dl.href = `/api/cad/${model.id}/stl`;
    dl.setAttribute('download', `jarvis-${model.id}.stl`);
    actions.append(dl, printButton(model.id));
    box.appendChild(actions);
    return;
  }

  const verdict = el('div', 'big-num', s.verdict);
  verdict.style.fontSize = '17px';
  verdict.style.color = s.ok ? 'var(--good)' : 'var(--red)';
  box.appendChild(verdict);
  box.appendChild(el('div', 'sub', `ZAPAS ${s.safety ?? '--'}x`));

  const rows = [
    ['NAPREZENIE', `${s.stressMPa} MPa`],
    ['LIMIT', `${s.limitMPa} MPa`],
    ['MATERIAL', s.material],
    ['SILA', `${s.forceN} N`],
    ['WYMIARY', model.sizeMm.join(' x ') + ' mm'],
    ['MASA ~', `${model.massEstimateG} g`],
    ['TROJKATOW', model.triangles],
  ];
  rows.forEach(([k, v]) => {
    const r = el('div', 'kv');
    r.append(el('span', null, k), el('b', null, String(v)));
    box.appendChild(r);
  });

  // Podstawa oceny musi byc widoczna - inaczej liczby udaja wynik symulacji.
  const basis = el('div', 'sub');
  basis.style.cssText = 'margin-top:10px; line-height:1.6; letter-spacing:0; text-transform:none';
  basis.textContent = `Model belki wspornikowej (sigma = M/W), nie MES. Limit: ${s.limitBasis}. Mapa cieplna pokazuje rozklad z tego modelu.`;
  box.appendChild(basis);

  if (model.fix) {
    const fix = el('div', 'row');
    fix.style.marginTop = '10px';
    const t = el('div', 'row-text', model.fix.note);
    const b = el('button', 'btn', 'POPRAW');
    b.addEventListener('click', () => {
      const inp = $('#cadThick');
      if (inp) inp.value = model.fix.thickness;
      runDesign();
    });
    fix.append(t, b);
    box.appendChild(fix);
  }

  const actions = el('div', 'field');
  actions.style.marginTop = '10px';
  const heat = el('button', 'btn', 'MAPA NAPREZEN');
  let heatOn = true;
  heat.classList.add('primary');
  heat.addEventListener('click', () => {
    heatOn = !heatOn;
    cadView?.setHeat(heatOn);
    heat.classList.toggle('primary', heatOn);
  });
  const dl = el('a', 'btn', 'POBIERZ STL');
  dl.href = `/api/cad/${model.id}/stl`;
  dl.setAttribute('download', `jarvis-${model.id}.stl`);
  actions.append(heat, dl, printButton(model.id));
  box.appendChild(actions);
}

// ---------- Karty na ekranie spoczynku ----------
//
// Tylko rzeczy, ktore naprawde znamy: pogoda z serwisu, najblizsze
// przypomnienie i liczba zadan. Zadnych wymyslonych odczytow.

async function drawIdleCards() {
  const box = $('#idleCards');
  if (!box) return;
  const cards = [];

  const temp = $('#wxTemp')?.textContent;
  if (temp && temp !== '--°') {
    cards.push(['POGODA', temp, $('#wxDesc')?.textContent || '']);
  }

  if (isOwner()) {
    try {
      const { todos } = await api('/api/todos');
      const open = (todos || []).filter((t) => !t.done);
      store.todoCount = open.length;
      cards.push(['ZADANIA', String(open.length), open[0]?.text || 'nic w kolejce']);
    } catch {
      /* brak uprawnien albo brak sieci */
    }
    try {
      const { reminders } = await api('/api/reminders');
      const next = (reminders || [])
        .filter((r) => !r.sent)
        .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))[0];
      if (next) {
        const when = new Date(next.dueAt);
        cards.push([
          'NAJBLIZSZE',
          when.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }),
          next.text,
        ]);
      }
    } catch {
      /* jw. */
    }
  }

  box.innerHTML = '';
  cards.forEach(([cap, value, note]) => {
    const c = el('div', 'idle-card');
    c.append(el('span', null, cap), el('b', null, value), el('i', null, note));
    box.appendChild(c);
  });
  refreshHeadStats();
}

// ---------- Paleta polecen ----------

function paletteCommands() {
  const cmds = MODULES.filter((m) => !m.owner || isOwner()).map((m) => ({
    label: m.title,
    hint: m.sub,
    run: () => {
      enterOps(m.id);
    },
  }));
  cmds.push(
    { label: store.live ? 'Wycisz rozmowe' : 'Wznow rozmowe', hint: 'mikrofon', run: liveToggle },
    { label: 'Ekran spoczynku', hint: 'sam rdzen', run: exitOps },
    {
      label: isOwner() ? 'Wyloguj' : 'Zaloguj',
      hint: 'konto',
      run: () => (isOwner() ? doLogout() : showAuth()),
    }
  );
  if (isOwner()) cmds.push({ label: 'E.D.I.T.H.', hint: 'ochrona', run: () => window.Edith?.open() });
  if (isOwner() && window.JarvisFaceLock) {
    cmds.push(
      { label: 'Zarejestruj twarz', hint: 'logowanie twarzą', run: () => window.JarvisFaceLock.enroll(store.token).then(() => fetch('/api/lock/status', { headers: authHeaders() }).then((x) => x.json()).then((l) => window.__health && (window.__health.lock = l))) },
      { label: 'Zablokuj teraz', hint: 'twarz albo hasło', run: () => lockNow('reka') }
    );
  }
  return cmds;
}

let paletteItems = [];
let paletteSel = 0;

function openPalette() {
  $('#palette').hidden = false;
  window.dispatchEvent(new Event('jarvis:palette-open'));
  const input = $('#paletteInput');
  input.value = '';
  drawPalette('');
  setTimeout(() => input.focus(), 30);
}

function closePalette() {
  $('#palette').hidden = true;
}

function drawPalette(query) {
  const q = query.trim().toLowerCase();
  paletteItems = paletteCommands().filter(
    (c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)
  );
  // Wyszukiwanie globalne (zadania, notatki, dokumenty, pamiec...) - patrz extras/search.js.
  if (q) paletteItems = paletteItems.concat(window.JarvisUI?.paletteSearch?.(q) || []);
  paletteSel = 0;
  const list = $('#paletteList');
  list.innerHTML = '';

  if (!paletteItems.length) {
    // Nic nie pasuje do modulow - traktujemy wpis jako pytanie do Jarvisa.
    const b = el('button', 'palette-item');
    b.append(el('span', null, `Zapytaj Jarvisa: "${query.trim()}"`), el('span', 'k', 'ENTER'));
    b.addEventListener('click', () => {
      closePalette();
      enterOps();
      sendTyped(query.trim());
    });
    list.appendChild(b);
    paletteItems = [{ label: '', hint: '', run: () => b.click() }];
    return;
  }

  paletteItems.forEach((c, i) => {
    const b = el('button', `palette-item${i === 0 ? ' sel' : ''}`);
    b.append(el('span', null, c.label), el('span', 'k', c.hint));
    b.addEventListener('click', () => {
      closePalette();
      c.run();
    });
    list.appendChild(b);
  });
}

function movePalette(delta) {
  const items = [...document.querySelectorAll('.palette-item')];
  if (!items.length) return;
  items[paletteSel]?.classList.remove('sel');
  paletteSel = (paletteSel + delta + items.length) % items.length;
  items[paletteSel].classList.add('sel');
  items[paletteSel].scrollIntoView({ block: 'nearest' });
}

// ---------- Definicje paneli ----------

// Rdzen nie jest juz panelem - siedzi na stale w HTML jako tlo aplikacji
// (patrz startCoreVisual w boot()). Ponizsze definicje to tresc zakladek.
const PANEL_DEFS = {
  link: {
    title: 'SYSTEM',
    glyph: '▤',
    build(body) {
      body.innerHTML = '';
      const rows = [
        ['TOZSAMOSC', 'linkRole'],
        ['BATERIA', 'linkBattery'],
        ['PAMIEC', 'linkStorage'],
        ['LACZE', 'linkNet'],
      ];
      rows.forEach(([label, id]) => {
        const r = el('div', 'kv');
        r.append(el('span', null, label));
        const b = el('b', null, '--');
        b.id = id;
        r.appendChild(b);
        body.appendChild(r);
      });
      refreshLink();
    },
    refresh: () => refreshLink(),
  },

  clock: {
    title: 'CZAS',
    glyph: '◷',
    build(body) {
      body.innerHTML = '';
      const t = el('div', 'big-num', '--:--:--');
      t.id = 'clkTime';
      const d = el('div', 'sub', '');
      d.id = 'clkDate';
      body.append(t, d);
      tickClock();
    },
  },

  weather: {
    title: 'OTOCZENIE',
    glyph: '◍',
    build(body) {
      body.innerHTML = '';
      const t = el('div', 'big-num', '--°');
      t.id = 'wxTemp';
      const d = el('div', 'sub', 'lokalizuje...');
      d.id = 'wxDesc';
      const p = el('div', 'sub', '');
      p.id = 'wxPlace';
      p.style.marginTop = '6px';
      const f = el('div');
      f.id = 'wxDays';
      f.style.marginTop = '10px';
      body.append(t, d, p, f);
      loadWeather();
    },
  },

  // Rozmowa nie jest juz panelem - siedzi na stale w prawej kolumnie.

  cad: {
    title: 'PROJEKTOWANIE 3D',
    glyph: '◈',
    wide: true,
    build(body) {
      body.innerHTML = '';

      const form = el('form', 'field');
      form.style.flexWrap = 'wrap';
      const mk = (id, ph, val, w = '90px') => {
        const i = el('input', 'inp');
        i.id = id;
        i.placeholder = ph;
        i.value = val;
        i.style.maxWidth = w;
        i.inputMode = 'decimal';
        return i;
      };
      const mat = el('select', 'inp');
      mat.id = 'cadMat';
      mat.style.maxWidth = '110px';
      ['PLA', 'PETG', 'ABS', 'ASA', 'NYLON'].forEach((m) => {
        const o = el('option', null, m);
        o.value = m;
        mat.appendChild(o);
      });
      const go = el('button', 'btn primary', 'ZAPROJEKTUJ');
      go.type = 'submit';
      form.append(
        mk('cadLoad', 'obciazenie kg', '6.8'),
        mk('cadArm', 'wysieg mm', '45'),
        mk('cadWidth', 'szerokosc mm', '60'),
        mk('cadThick', 'grubosc mm', '5'),
        mat,
        go
      );

      const stage = el('div');
      stage.style.cssText = 'display:grid; grid-template-columns:minmax(240px,1fr) minmax(220px,280px); gap:12px';

      const viewWrap = el('div');
      viewWrap.style.cssText = 'position:relative; min-height:280px; border:1px solid var(--line); border-radius:3px; background:#040a12';
      const cv = el('canvas');
      cv.id = 'cadCanvas';
      cv.style.cssText = 'display:block; width:100%; height:280px; cursor:grab';
      const tip = el('div', 'sub', 'PRZECIAGNIJ, ZEBY OBROCIC');
      tip.style.cssText = 'position:absolute; left:10px; bottom:8px; opacity:.6';
      viewWrap.append(cv, tip);

      const info = el('div');
      info.id = 'cadInfo';

      stage.append(viewWrap, info);
      body.append(form, stage);

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        runDesign();
      });

      drawCadInfo(null);
    },
  },

  agent: {
    title: 'AGENT - WIELOETAPOWE ROZUMOWANIE',
    glyph: '◈',
    owner: true,
    wide: true,
    build(body) {
      body.innerHTML = '';
      const note = el(
        'div',
        'sub',
        'Do pytan wymagajacych kilku krokow naraz (np. "sprawdz pogode i moj kalendarz i powiedz czy zdaze") - Jarvis sam dobiera i laczy narzedzia, zamiast odpowiadac z jednego kontekstu.'
      );
      note.style.marginBottom = '10px';

      const f = el('form', 'field col');
      const i = el('input', 'inp');
      i.placeholder = 'Cel dla agenta...';
      i.autocomplete = 'off';
      const b = el('button', 'btn primary', 'URUCHOM');
      b.type = 'submit';
      f.append(i, b);

      const log = el('div');
      log.id = 'agentLog';
      const result = el('div', 'row-text');
      result.id = 'agentResult';
      const pending = el('div');
      pending.id = 'agentPending';

      body.append(note, f, pending, log, result);

      function renderLog(entries) {
        log.innerHTML = '';
        (entries || []).forEach((step) => {
          const row = el('div', 'kv');
          row.append(el('span', null, step.narzedzie), el('b', null, JSON.stringify(step.wynik).slice(0, 80)));
          log.appendChild(row);
        });
      }

      function renderPending(data) {
        pending.innerHTML = '';
        if (!data?.needsConfirmation) return;
        const box = el('div', 'row');
        const txt = el('div', 'row-text', `Agent chce wykonac: ${data.pendingCall.name} (${JSON.stringify(data.pendingCall.args)})`);
        txt.style.flex = '1';
        const okBtn = el('button', 'btn primary', 'POTWIERDZ');
        okBtn.addEventListener('click', async () => {
          b.disabled = true;
          try {
            const res = await api('/api/agent/confirm', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ runId: data.runId }),
            });
            renderLog(res.log);
            renderPending(res);
            result.textContent = res.text || '';
          } catch (err) {
            toast(err.message);
          } finally {
            b.disabled = false;
          }
        });
        const noBtn = el('button', 'btn danger', 'ANULUJ');
        noBtn.addEventListener('click', () => {
          pending.innerHTML = '';
        });
        box.append(txt, okBtn, noBtn);
        pending.appendChild(box);
      }

      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const goal = i.value.trim();
        if (!goal) return;
        b.disabled = true;
        result.textContent = '';
        pending.innerHTML = '';
        log.innerHTML = '';
        try {
          const res = await api('/api/agent/run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ goal, location: store.location }),
          });
          renderLog(res.log);
          renderPending(res);
          result.textContent = res.text || '';
          logEvent('agent', `zapytanie: ${goal}`);
        } catch (err) {
          toast(err.message);
        } finally {
          b.disabled = false;
        }
      });
    },
  },

  settings: {
    title: 'PROFIL ASYSTENTA',
    glyph: '⚙',
    wide: true,
    build(body) {
      body.innerHTML = '';

      const opts = [
        {
          key: 'jarvis.sfx',
          label: 'Dzwieki interfejsu',
          desc: 'krotkie sygnaly przy klikaniu i wlaczaniu mikrofonu',
          on: () => window.SFX?.isEnabled?.() !== false,
          set: (v) => window.SFX?.setEnabled(v),
        },
        {
          key: 'jarvis.wake',
          label: 'Slowo aktywujace w przegladarce',
          desc: 'nasluch frazy "Jarvis". Uwaga: przegladarka gra przy tym wlasny sygnal Google, ktorego nie da sie wyciszyc',
          on: () => localStorage.getItem('jarvis.wake') === 'on',
          set: (v) => {
            localStorage.setItem('jarvis.wake', v ? 'on' : 'off');
            toast('Zmiana zadziala po odswiezeniu strony.', 'ok');
          },
        },
      ];

      // Tylko wlasciciel i tylko gdy serwer ma naprawde skonfigurowana
      // usluge klonujaca - inaczej przelacznik nic by nie robil i tylko
      // by mylil.
      if (isOwner() && store.cloneVoiceConfigured) {
        opts.push({
          key: 'jarvis.liveClone',
          label: 'Sklonowany glos w rozmowie na zywo',
          desc: 'zamiast wbudowanego glosu Gemini. Wolniejsza pierwsza odpowiedz w kazdej turze - synteza czeka na koniec zdania',
          on: () => {
            const v = localStorage.getItem('jarvis.liveClone');
            return v === '1' || (v == null && store.liveClonedVoiceDefault);
          },
          set: (v) => {
            localStorage.setItem('jarvis.liveClone', v ? '1' : '0');
            toast('Zmiana zadziala od nastepnej rozmowy - wznawiam teraz.', 'ok');
            if (store.live) {
              liveStop();
              setTimeout(liveStart, 300);
            }
          },
        });
      }

      opts.forEach((o) => {
        const row = el('div', 'row');
        const txt = el('div');
        txt.style.flex = '1';
        txt.append(el('div', 'row-text', o.label), el('div', 'sub', o.desc));
        const cb = el('input', 'row-check');
        cb.type = 'checkbox';
        cb.checked = o.on();
        cb.addEventListener('change', () => {
          o.set(cb.checked);
          logEvent('ustawienia', `${o.label}: ${cb.checked ? 'wlaczone' : 'wylaczone'}`);
        });
        row.append(txt, cb);
        body.appendChild(row);
      });

      const sep = el('div', 'sub', 'KONTO');
      sep.style.margin = '14px 0 8px';
      body.appendChild(sep);

      const acc = el('div', 'field');
      const who = el('div', 'row-text', isOwner() ? `Zalogowany${store.user ? ' jako ' + store.user : ''}` : 'Tryb goscia');
      who.style.flex = '1';
      const b = el('button', 'btn', isOwner() ? 'WYLOGUJ' : 'ZALOGUJ');
      b.addEventListener('click', () => (isOwner() ? doLogout() : showAuth()));
      acc.append(who, b);
      body.appendChild(acc);

      const notif = el('button', 'btn', 'WLACZ POWIADOMIENIA');
      notif.addEventListener('click', async () => {
        if (!('Notification' in window)) return toast('Brak obslugi powiadomien.');
        const p = await Notification.requestPermission();
        toast(p === 'granted' ? 'Powiadomienia wlaczone.' : 'Powiadomienia odrzucone.', p === 'granted' ? 'ok' : 'bad');
      });
      body.appendChild(notif);

      if (isOwner()) {
        const sep2 = el('div', 'sub', 'PROAKTYWNOSC I URZADZENIA');
        sep2.style.margin = '14px 0 8px';
        body.appendChild(sep2);

        const dndRow = el('div', 'row');
        const dndTxt = el('div');
        dndTxt.style.flex = '1';
        dndTxt.append(el('div', 'row-text', 'Nie przeszkadzac'), el('div', 'sub', 'Jarvis wstrzymuje zaczepki z wlasnej inicjatywy (przypomnienia zaplanowane recznie i tak dojda)'));
        const dndCb = el('input', 'row-check');
        dndCb.type = 'checkbox';
        dndRow.append(dndTxt, dndCb);
        body.appendChild(dndRow);

        api('/api/proactive/dnd').then((d) => { dndCb.checked = Boolean(d.active); }).catch(() => {});
        dndCb.addEventListener('change', async () => {
          try {
            await api('/api/proactive/dnd', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ active: dndCb.checked, minutes: dndCb.checked ? 240 : 0 }),
            });
            logEvent('ustawienia', `nie przeszkadzac: ${dndCb.checked ? 'wlaczone (4h)' : 'wylaczone'}`);
          } catch (err) {
            toast(err.message);
          }
        });

        const devBox = el('div');
        devBox.className = 'sub';
        devBox.style.marginTop = '10px';
        devBox.textContent = 'Sprawdzanie polaczonych urzadzen...';
        body.appendChild(devBox);
        api('/api/devices')
          .then(({ devices }) => {
            devBox.textContent = devices.length
              ? `POLACZONE TERAZ: ${devices.map((d) => d.name).join(', ')}`
              : 'Brak innych polaczonych urzadzen w tej chwili.';
          })
          .catch(() => { devBox.textContent = ''; });
      }
    },
  },

  logs: {
    title: 'STRUMIEN ZDARZEN',
    glyph: '≡',
    wide: true,
    build(body) {
      body.innerHTML = '';
      const note = el('div', 'sub', 'ZDARZENIA TEJ SESJI - ZAPIS RZECZYWISTY, NIE PODGLAD DEMONSTRACYJNY');
      note.style.marginBottom = '10px';
      const box = el('div');
      box.id = 'logList';
      body.append(note, box);
      drawLogs();
    },
    refresh: () => drawLogs(),
  },

  tasks: {
    title: 'ZADANIA',
    glyph: '☰',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const f = el('form', 'field');
      const i = el('input', 'inp');
      i.placeholder = 'Nowe zadanie...';
      i.autocomplete = 'off';
      const b = el('button', 'btn', '+');
      b.type = 'submit';
      f.append(i, b);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!i.value.trim()) return;
        try {
          const { todos } = await api('/api/todos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: i.value.trim() }),
          });
          i.value = '';
          drawTasks(todos);
        } catch (err) {
          toast(err.message);
        }
      });
      const ul = el('ul', 'list');
      ul.id = 'taskList';
      body.append(f, ul);
      loadTasks();
    },
    refresh: () => loadTasks(),
  },

  alerts: {
    title: 'PRZYPOMNIENIA',
    glyph: '◔',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const f = el('form', 'field col');
      const i = el('input', 'inp');
      i.placeholder = 'Tresc...';
      i.autocomplete = 'off';
      const d = el('input', 'inp');
      d.type = 'datetime-local';
      const b = el('button', 'btn', 'Dodaj');
      b.type = 'submit';
      f.append(i, d, b);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!i.value.trim() || !d.value) return;
        try {
          const { reminders } = await api('/api/reminders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: i.value.trim(), dueAt: d.value }),
          });
          i.value = '';
          d.value = '';
          drawAlerts(reminders);
        } catch (err) {
          toast(err.message);
        }
      });
      const ul = el('ul', 'list');
      ul.id = 'alertList';
      body.append(f, ul);
      loadAlerts();
    },
    refresh: () => loadAlerts(),
  },

  mind: {
    title: 'PAMIEC',
    glyph: '❖',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const ul = el('ul', 'list');
      ul.id = 'mindList';
      body.appendChild(ul);
      loadMind();
    },
    refresh: () => loadMind(),
  },

  eye: {
    title: 'KAMERA',
    glyph: '◎',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const v = el('video', 'cam-feed');
      v.id = 'camFeed';
      v.autoplay = true;
      v.playsInline = true;
      v.muted = true;
      const note = el('div', 'hint', 'Kamera wylaczona. Powiedz Jarvisowi "wlacz kamere".');
      note.id = 'camNote';
      body.append(v, note);
      v.style.display = camStream ? 'block' : 'none';
      note.style.display = camStream ? 'none' : 'block';
      if (camStream) v.srcObject = camStream;
    },
  },

  find: {
    title: 'WYSZUKIWANIE',
    glyph: '⌕',
    build(body) {
      body.innerHTML = '';
      const q = el('div', 'sub', 'Powiedz Jarvisowi, czego poszukac.');
      q.id = 'findQuery';
      const r = el('div');
      r.id = 'findHits';
      r.style.marginTop = '10px';
      body.append(q, r);
      if (lastSearch) drawHits(lastSearch.query, lastSearch.results);
    },
  },

  bubble: {
    title: 'TRYB W TLE',
    glyph: '◐',
    owner: true,
    build(body) {
      body.innerHTML = '';
      if (!isNativeShell()) {
        const l = el('div', 'locked');
        l.append(el('div', 'locked-mark', '◐'));
        const p = el('p');
        p.textContent = 'Dymek dziala tylko w aplikacji na Androida, nie w przegladarce.';
        l.appendChild(p);
        body.appendChild(l);
        return;
      }
      const state = el('div', 'kv');
      state.append(el('span', null, 'STAN'));
      const b = el('b', null, '...');
      b.id = 'bubbleState';
      state.appendChild(b);

      const perm = el('div', 'kv');
      perm.append(el('span', null, 'ZGODA NA NAKLADKE'));
      const pb = el('b', null, '...');
      pb.id = 'bubblePerm';
      perm.appendChild(pb);

      const info = el('div', 'sub');
      info.style.margin = '10px 0';
      info.textContent =
        'Jarvis zostaje na ekranie jako dymek i dziala po zamknieciu aplikacji. Wymaga zgody systemu na wyswietlanie nad innymi aplikacjami.';

      const row = el('div', 'field');
      const permBtn = el('button', 'btn', 'Daj zgode');
      permBtn.id = 'bubblePermBtn';
      permBtn.addEventListener('click', async () => {
        await window.Capacitor.Plugins.Bubble.requestPermission();
        toast('Wlacz zgode w ustawieniach, potem wroc tutaj.', 'ok');
      });
      const toggleBtn = el('button', 'btn primary', 'Wlacz');
      toggleBtn.id = 'bubbleToggle';
      toggleBtn.addEventListener('click', async () => {
        const P = window.Capacitor.Plugins.Bubble;
        try {
          const s = await P.status();
          if (s.running) await P.stop();
          else await P.start();
        } catch (err) {
          toast(err.message || 'Nie udalo sie przelaczyc dymka.');
        }
        refreshBubble();
      });
      row.append(permBtn, toggleBtn);

      body.append(state, perm, info, row);
      refreshBubble();
    },
    refresh: () => refreshBubble(),
  },

  machine: {
    title: 'MASZYNA DOMOWA',
    glyph: '▮',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const note = el('div', 'sub', 'ODCZYTY Z AGENTA NA LAPTOPIE (home-server/system-monitor.js)');
      note.style.marginBottom = '10px';
      const box = el('div');
      box.id = 'machineBox';
      body.append(note, box);
      loadMachines();
      // Telemetria trafia na magistrale TYLKO przy przekroczeniu progu -
      // celowo, zeby dziennik nie zapelnil sie odczytami co 20 sekund.
      // Panel musi wiec sam odpytywac, inaczej pokazywalby zamrozone
      // liczby. Odpytujemy tylko gdy modul jest naprawde widoczny.
      startMachinePolling();
    },
    refresh: () => loadMachines(),
  },

  sentinel: {
    title: 'WARTOWNIK TEMATOW',
    glyph: '◔',
    owner: true,
    wide: true,
    build(body) {
      body.innerHTML = '';
      const note = el(
        'div',
        'sub',
        'JARVIS SPRAWDZA TE TEMATY W TLE (CO GODZINE) I MELDUJE, GDY POJAWI SIE COS NOWEGO'
      );
      note.style.marginBottom = '10px';

      const f = el('form', 'field');
      const i = el('input', 'inp');
      i.placeholder = 'np. premiery Nvidia RTX, cena stali zbrojeniowej...';
      i.autocomplete = 'off';
      const b = el('button', 'btn primary', '+ SLEDZ');
      b.type = 'submit';
      f.append(i, b);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!i.value.trim()) return;
        try {
          await api('/api/sentinel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: i.value.trim() }),
          });
          i.value = '';
          loadSentinel();
        } catch (err) {
          toast(err.message);
        }
      });

      const list = el('div');
      list.id = 'sentinelList';
      body.append(note, f, list);
      loadSentinel();
    },
    refresh: () => loadSentinel(),
  },

  perimeter: {
    title: 'PERYMETR',
    glyph: '◉',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const note = el(
        'div',
        'sub',
        'KAMERY LACZA SIE Z AGENTEM NA LAPTOPIE (home-server/camera-watcher.js), NIE BEZPOSREDNIO Z PRZEGLADARKA'
      );
      note.style.marginBottom = '10px';
      const ul = el('ul', 'list');
      ul.id = 'perimeterList';
      body.append(note, ul);
      loadPerimeter();
    },
    refresh: () => loadPerimeter(),
  },

  money: {
    title: 'WYDATKI',
    glyph: '▦',
    owner: true,
    build(body) {
      body.innerHTML = '';
      const sum = el('div', 'big-num', '-- zl');
      sum.id = 'moneySum';
      const sub = el('div', 'sub', 'OSTATNIE 30 DNI');
      const cats = el('div');
      cats.id = 'moneyCats';
      cats.style.margin = '10px 0';

      const f = el('form', 'field');
      const amt = el('input', 'inp');
      amt.placeholder = 'Kwota';
      amt.inputMode = 'decimal';
      amt.style.maxWidth = '90px';
      const cat = el('input', 'inp');
      cat.placeholder = 'Kategoria';
      const b = el('button', 'btn', '+');
      b.type = 'submit';
      f.append(amt, cat, b);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!amt.value.trim()) return;
        try {
          await api('/api/expenses', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount: amt.value, category: cat.value || 'inne' }),
          });
          amt.value = '';
          cat.value = '';
          loadMoney();
        } catch (err) {
          toast(err.message);
        }
      });

      // Skan paragonu - zdjecie idzie do Gemini Vision, ale wynik NIGDY
      // nie zapisuje sie sam. Kwota z OCR trafia do zwyklego formularza
      // powyzej, gdzie widac ja PRZED wyslaniem - blad odczytu (przecinek,
      // obcieta cyfra) jest wtedy widoczny, zamiast cicho wejsc do ksiegi.
      const scanRow = el('div', 'field');
      const scanBtn = el('button', 'btn', '📷 SKANUJ PARAGON');
      scanBtn.type = 'button';
      const fileInp = el('input');
      fileInp.type = 'file';
      fileInp.accept = 'image/*';
      fileInp.capture = 'environment';
      fileInp.style.display = 'none';
      scanBtn.addEventListener('click', () => fileInp.click());

      const scanResult = el('div');
      scanResult.id = 'moneyScanResult';

      fileInp.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        fileInp.value = '';
        if (!file) return;
        scanResult.innerHTML = '';
        const loading = el('div', 'hint', 'Odczytuje paragon...');
        scanResult.appendChild(loading);
        try {
          const b64 = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = reject;
            r.readAsDataURL(file);
          });
          const data = await api('/api/expenses/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: b64, mimeType: file.type }),
          });
          scanResult.innerHTML = '';
          if (!data.found || data.amount == null) {
            scanResult.appendChild(
              el('div', 'hint', 'Nie udalo sie odczytac kwoty z tego zdjecia - wpisz recznie powyzej.')
            );
            return;
          }
          const card = el('div', 'row');
          card.style.flexDirection = 'column';
          card.style.alignItems = 'stretch';
          card.style.gap = '6px';

          const conf = data.confidence < 0.6 ? ' (niepewne - sprawdz)' : '';
          card.appendChild(
            el(
              'div',
              'row-text',
              `${data.amount} ${data.currency}${data.merchant ? ' · ' + data.merchant : ''}${conf}`
            )
          );
          if (data.date) card.appendChild(el('div', 'row-meta', data.date));

          const actions = el('div', 'field');
          actions.style.marginBottom = '0';
          const addBtn = el('button', 'btn primary', 'DODAJ');
          addBtn.type = 'button';
          addBtn.addEventListener('click', async () => {
            try {
              await api('/api/expenses', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  amount: data.amount,
                  category: data.category,
                  note: data.merchant || '',
                }),
              });
              scanResult.innerHTML = '';
              loadMoney();
            } catch (err) {
              toast(err.message);
            }
          });
          const dropBtn = el('button', 'btn', 'ODRZUC');
          dropBtn.type = 'button';
          dropBtn.addEventListener('click', () => {
            scanResult.innerHTML = '';
          });
          actions.append(addBtn, dropBtn);
          card.appendChild(actions);
          scanResult.appendChild(card);
        } catch (err) {
          scanResult.innerHTML = '';
          toast(err.message || 'Nie udalo sie odczytac paragonu.');
        }
      });

      scanRow.append(scanBtn, fileInp);

      const ul = el('ul', 'list');
      ul.id = 'moneyList';
      body.append(sum, sub, cats, f, scanRow, scanResult, ul);
      loadMoney();
    },
    refresh: () => loadMoney(),
  },

  grip: {
    title: 'STEROWANIE APLIKACJAMI',
    glyph: '✥',
    owner: true,
    build(body) {
      body.innerHTML = '';
      if (!isNativeShell()) {
        const l = el('div', 'locked');
        l.append(el('div', 'locked-mark', '✥'));
        const p = el('p');
        p.textContent = 'Sterowanie wnetrzem aplikacji dziala tylko w apce na Androida.';
        l.appendChild(p);
        body.appendChild(l);
        return;
      }
      const state = el('div', 'kv');
      state.append(el('span', null, 'USLUGA'));
      const b = el('b', null, '...');
      b.id = 'gripState';
      state.appendChild(b);

      const info = el('div', 'sub');
      info.style.margin = '10px 0';
      info.textContent =
        'Pozwala Jarvisowi wykonac: cofnij, ekran glowny, ostatnie aplikacje, powiadomienia, przewijanie oraz klikniecie przycisku po napisie. Dziala tylko na Twoje polecenie.';

      const row = el('div', 'field');
      const openBtn = el('button', 'btn primary', 'Ustawienia dostepnosci');
      openBtn.addEventListener('click', async () => {
        await window.Capacitor.Plugins.AppControl.openSettings();
        toast('Znajdz "J.A.R.V.I.S." i wlacz usluge, potem wroc.', 'ok');
      });
      const testBtn = el('button', 'btn', 'Test: wstecz');
      testBtn.addEventListener('click', () => runAppAction('wstecz'));
      row.append(openBtn, testBtn);

      body.append(state, info, row);
      refreshGrip();
    },
    refresh: () => refreshGrip(),
  },
};

// ---------- Galaktyka w tle ----------
//
// Dysk gwiazd w trzech ramionach spiralnych, ogladany pod katem (stad
// splaszczenie w pionie). Obrot jest ROZNICZKOWY - srodek krazy szybciej
// niz obrzeza, tak jak w prawdziwej galaktyce - dzieki czemu ramiona
// powoli sie zwijaja i obraz nigdy nie wyglada na zapetlony.
//
// Rysujemy w polowie klatek (co druga), bo to tylko tlo, a na slabszym
// telefonie kazda zaoszczedzona klatka idzie na plynnosc rdzenia.

const GALAXY_STARS = 340;
let galaxyRaf = null;

function startGalaxy(cv) {
  const ctx = cv.getContext('2d');
  const stars = [];

  for (let i = 0; i < GALAXY_STARS; i++) {
    // Pierwiastek zageszcza gwiazdy blizej srodka.
    const r = Math.sqrt(Math.random());
    const arm = i % 3;
    stars.push({
      r,
      ang: arm * ((Math.PI * 2) / 3) + r * 2.9 + (Math.random() - 0.5) * 0.55,
      sp: 0.16 / (0.28 + r),
      size: Math.random() * 1.4 + 0.35,
      base: 0.18 + Math.random() * 0.55,
      tw: Math.random() * Math.PI * 2,
      warm: Math.random() < 0.1,
    });
  }

  let w = 0;
  let h = 0;
  let dpr = 1;
  let t = 0;
  let frame = 0;
  // Czas liczony od zegara, nie od liczby klatek - na ekranie 120/144 Hz
  // requestAnimationFrame odpala sie 2-2.4x czesciej niz na 60 Hz, wiec
  // przyrost "na klatke" kreciłby galaktyka proporcjonalnie szybciej.
  let lastT = performance.now();

  const fit = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  };
  fit();
  window.addEventListener('resize', fit);

  const draw = () => {
    galaxyRaf = requestAnimationFrame(draw);
    if (document.body.classList.contains('fl-lock')) return; // pod skanerem twarzy nic nie widac - oszczedzamy GPU
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    t += dt * 0.132; // = dawne "0.0022 na klatke" przy zalozeniu 60 Hz

    frame++;
    if (frame % 2) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h * 0.44;
    const R = Math.max(w, h) * 0.66;
    const flat = 0.4; // splaszczenie dysku - dysk widziany pod katem
    const lvl = store.audioLevel;

    // Mglawica - trzy plamy krazace wolniej niz gwiazdy
    for (let i = 0; i < 3; i++) {
      const a = t * 0.5 + (i * Math.PI * 2) / 3;
      const nx = cx + Math.cos(a) * R * 0.3;
      const ny = cy + Math.sin(a) * R * 0.3 * flat;
      const rad = R * (0.34 + i * 0.06);
      const g = ctx.createRadialGradient(nx, ny, 0, nx, ny, rad);
      g.addColorStop(0, `rgba(34, 224, 255, ${0.05 + lvl * 0.03})`);
      g.addColorStop(1, 'rgba(34, 224, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(nx, ny, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Gwiazdy
    for (const s of stars) {
      const ang = s.ang + t * s.sp * 5;
      const x = cx + Math.cos(ang) * s.r * R;
      const y = cy + Math.sin(ang) * s.r * R * flat;
      if (x < -8 || x > w + 8 || y < -8 || y > h + 8) continue;

      const twinkle = 0.62 + Math.sin(t * 26 + s.tw) * 0.38;
      const a = Math.min(1, s.base * twinkle * (1 + lvl * 0.5));
      ctx.beginPath();
      ctx.arc(x, y, s.size, 0, Math.PI * 2);
      ctx.fillStyle = s.warm ? `rgba(255, 179, 71, ${a * 0.8})` : `rgba(150, 232, 255, ${a})`;
      ctx.fill();
    }
  };

  if (galaxyRaf) cancelAnimationFrame(galaxyRaf);
  draw();
}

// ---------- Wizualizacja rdzenia: soczewka harmoniczna ----------

// W srodku splot (heksagram w szesciokacie) z punktem skupienia, wokol niego zamknieta fala
// harmoniczna, ktora faluje z glosem, czastki splywajace spirala do srodka i trzy pierscienie
// segmentowe krecace sie w przeciwne strony. Na poczatku wypowiedzi z fali wychodzi fala
// uderzeniowa. Uchwyt animacji jest osobny dla kazdego rdzenia (Jarvis i E.D.I.T.H.).

// "let", nie "const" - celowo, zeby jedna i ta sama funkcja rysujaca
// (startCoreVisual) mogla obslugiwac wiecej niz jeden "motyw" (Jarvis -
// cyjan, E.D.I.T.H. - czerwien) bez duplikowania ~250 linii kodu canvasu.
// Kazda instancja ustawia te zmienne na poczatku WLASNEJ klatki (patrz
// theme w startCoreVisual) - bezpieczne, bo rysowanie jest synchroniczne
// i klatki roznych rdzeni nigdy sie nie przeplataja.
let SCAN_BLUE = (a) => `rgba(51, 224, 255, ${a})`;
let SCAN_ICE = (a) => `rgba(190, 240, 255, ${a})`;
let SCAN_WHITE = (a) => `rgba(255, 255, 255, ${a})`;
let WORDMARK_TEXT = 'JARVIS';

// Motywy dla startCoreVisual - na razie dwa: Jarvis (domyslny, cyjan) i
// E.D.I.T.H. (czerwien/czern, ta sama geometria - "wzorowane na Jarvisie,
// ale czerwono-czarne").
const CORE_THEMES = {
  jarvis: {
    blue: (a) => `rgba(51, 224, 255, ${a})`,
    ice: (a) => `rgba(190, 240, 255, ${a})`,
    white: (a) => `rgba(255, 255, 255, ${a})`,
    word: 'JARVIS',
  },
  edith: {
    blue: (a) => `rgba(255, 42, 42, ${a})`,
    ice: (a) => `rgba(255, 150, 140, ${a})`,
    white: (a) => `rgba(255, 225, 215, ${a})`,
    word: 'E.D.I.T.H.',
  },
};
// "const" nie wycieka do window, a public/edith.js (osobny <script>, bez
// modulow) potrzebuje tego motywu do wlasnego wywolania startCoreVisual.
window.CORE_THEMES = CORE_THEMES;

// Uklad rdzenia losowany RAZ przy starcie (ziarno rozne dla Jarvisa i E.D.I.T.H.), nie w kazdej
// klatce: dlugosci segmentow pierscieni i czastki spiralnego doplywu.
function buildLens(seed) {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  // Pierscien zewnetrzny: segmenty roznej dlugosci z przerwami, czesc jasniejsza.
  const segs = [];
  let a = 0;
  while (a < Math.PI * 2 - 0.12) {
    const len = 0.08 + rnd() * 0.42;
    segs.push({ a0: a, a1: Math.min(Math.PI * 2 - 0.04, a + len), hot: rnd() < 0.22 });
    a += len + 0.05 + rnd() * 0.12;
  }
  // Czastki splywajace spirala do srodka (jak materia do soczewki).
  const motes = [];
  for (let i = 0; i < 46; i++) {
    motes.push({ ang: rnd() * Math.PI * 2, r: 0.16 + rnd() * 0.8, sp: 0.05 + rnd() * 0.07, size: 0.5 + rnd() * 1.1, px: null, py: null });
  }
  return { segs, motes };
}

// Zamknieta fala harmoniczna wokol srodka: promien zmienia sie jako suma kilku harmonicznych,
// ktorych amplituda rosnie z glosem. Trzy przesuniete w fazie przebiegi tworza "splot".
function harmonicRing(ctx, cx, cy, R, amp, t, phase, color, lw) {
  const STEPS = 120;
  ctx.beginPath();
  for (let i = 0; i <= STEPS; i++) {
    const th = (i / STEPS) * Math.PI * 2;
    const k =
      Math.sin(3 * th + t * 1.3 + phase) * 0.5 +
      Math.sin(5 * th - t * 0.9 + phase * 1.7) * 0.3 +
      Math.sin(8 * th + t * 2.1 - phase) * 0.2;
    const r = R * (1 + amp * k);
    const x = cx + Math.cos(th) * r;
    const y = cy + Math.sin(th) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.stroke();
}

// Obrecz w 3D: okrag o promieniu r, obrocony o "tilt" wokol osi X i o "yaw" wokol osi Z, rzucany
// z lekka perspektywa. Przednia polowa jasniejsza od tylnej (glebia), po obreczy biegnie kometa.
function gyroRing(ctx, cx, cy, r, tilt, yaw, spin, color, lw, comet) {
  const STEPS = 90;
  const ct = Math.cos(tilt), st = Math.sin(tilt), cyw = Math.cos(yaw), syw = Math.sin(yaw);
  const pt = (a) => {
    const x = Math.cos(a) * r;
    const y0 = Math.sin(a) * r;
    const y = y0 * ct;
    const z = y0 * st;
    const k = 1 / (1 - (z / r) * 0.18); // blizsza polowa odrobine wieksza
    return { x: cx + (x * cyw - y * syw) * k, y: cy + (x * syw + y * cyw) * k, z: z / r };
  };
  let prev = pt(0);
  for (let i = 1; i <= STEPS; i++) {
    const cur = pt((i / STEPS) * Math.PI * 2);
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.strokeStyle = color(0.18 + (cur.z + 1) * 0.22);
    ctx.lineWidth = lw * (0.7 + (cur.z + 1) * 0.3);
    ctx.stroke();
    prev = cur;
  }
  // Kometa z gasnacym ogonem.
  for (let i = 0; i < 26; i++) {
    const p = pt(spin - i * 0.022);
    const f = 1 - i / 26;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.6, comet * f * (0.75 + (p.z + 1) * 0.25)), 0, Math.PI * 2);
    ctx.fillStyle = color(0.9 * f * (0.55 + (p.z + 1) * 0.25));
    ctx.fill();
  }
}

// Wyladowanie: postrzepiona linia miedzy dwoma punktami (losowane co kilkadziesiat ms, nie co klatke).
function boltPath(x0, y0, x1, y1, jag) {
  const pts = [[x0, y0]];
  const n = 7;
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  for (let i = 1; i < n; i++) {
    const f = i / n;
    const off = (Math.random() - 0.5) * jag * Math.sin(f * Math.PI);
    pts.push([x0 + dx * f - (dy / len) * off, y0 + dy * f + (dx / len) * off]);
  }
  pts.push([x1, y1]);
  return pts;
}

// Wierzcholki wielokata foremnego (n bokow, promien r, obrot rot).
function polyPoints(cx, cy, n, r, rot) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2 - Math.PI / 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}
function strokePoly(ctx, pts, color, lw) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.stroke();
}

// Napis rysujemy litera po literze. ctx.letterSpacing jest nowe i nie
// wszedzie dziala, a odstep miedzy literami to tu polowa charakteru.
function drawWordmark(ctx, cx, cy, base, lvl, below = 0.62) {
  const word = WORDMARK_TEXT;
  const size = base * 0.14;
  ctx.font = `600 ${size}px 'JetBrains Mono', 'SF Mono', 'Consolas', monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const gap = size * 0.32;
  const widths = [...word].map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (word.length - 1);

  // Napis siedzi ponizej srodka, z ciemnym obrysem wokol kazdej litery - tak zostaje
  // czytelny niezaleznie od tego, co przesuwa sie pod spodem.
  cy = cy + base * below;

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = 'rgba(6, 4, 16, 0.75)';
  ctx.lineWidth = size * 0.16;
  ctx.shadowColor = SCAN_BLUE(0.9);
  ctx.shadowBlur = base * 0.08;
  ctx.fillStyle = SCAN_ICE(0.95 + lvl * 0.05);
  let x = cx - total / 2;
  for (let i = 0; i < word.length; i++) {
    ctx.strokeText(word[i], x, cy);
    ctx.fillText(word[i], x, cy);
    x += widths[i] + gap;
  }
  ctx.restore();
}

function startCoreVisual(cv, seed = 42, theme = CORE_THEMES.jarvis) {
  const ctx = cv.getContext('2d');
  const lens = buildLens(seed);
  let t = 0;
  let raf = null;
  let prevLvl = 0;
  // Czas od zegara, nie od liczby klatek - na ekranach 120/144 Hz rdzen nie kreci sie szybciej.
  let lastT = performance.now();
  // Fale uderzeniowe: wypuszczane z fali harmonicznej, gdy glos nagle rosnie (poczatek slowa).
  const shocks = [];
  const sparks = []; // iskry wyrzucane z fali uderzeniowej
  let bolts = [];
  let boltAt = 0;
  let shockCool = 0;

  // Bufor "jasnej warstwy" (fala, geometria, czastki) - miekki blask przez rozmycie gotowego obrazu.
  const bloomCv = document.createElement('canvas');
  const bloomCtx = bloomCv.getContext('2d');

  const draw = () => {
    // Pod skanerem twarzy rdzenia nie widac, a rozmycia zabieraja karte graficzna rozpoznawaniu twarzy.
    if (document.body.classList.contains('fl-lock')) {
      lastT = performance.now();
      raf = requestAnimationFrame(draw);
      return;
    }
    SCAN_BLUE = theme.blue;
    SCAN_ICE = theme.ice;
    SCAN_WHITE = theme.white;
    WORDMARK_TEXT = theme.word;
    const rect = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(rect.width * dpr)) {
      cv.width = Math.round(rect.width * dpr);
      cv.height = Math.round(rect.height * dpr);
    }
    if (bloomCv.width !== cv.width || bloomCv.height !== cv.height) {
      bloomCv.width = cv.width;
      bloomCv.height = cv.height;
    }
    const w = rect.width;
    const h = rect.height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    bloomCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bloomCtx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const base = Math.min(w, h) / 2 - 4;
    if (base <= 0) {
      raf = requestAnimationFrame(draw);
      return;
    }
    const lvl = store.audioLevel;
    const rise = Math.max(0, lvl - prevLvl);
    prevLvl = lvl;
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    t += dt;
    const drive = 1 + lvl * 1.6; // wszystko przyspiesza, gdy Jarvis mowi

    // 1. Poswiata - oddycha powoli, mocniej przy glosie.
    const breathe = 0.5 + Math.sin(t * 0.75) * 0.5;
    const halo = ctx.createRadialGradient(cx, cy, base * 0.05, cx, cy, base * 1.05);
    halo.addColorStop(0, SCAN_BLUE(0.1 + lvl * 0.16 + breathe * 0.03));
    halo.addColorStop(0.55, SCAN_BLUE(0.03 + lvl * 0.04));
    halo.addColorStop(1, SCAN_BLUE(0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, base * 1.05, 0, Math.PI * 2);
    ctx.fill();

    // 2. Pierscien zewnetrzny z segmentow - powoli w prawo; jasne segmenty pulsuja.
    const rot1 = t * 0.11 * drive;
    lens.segs.forEach((sg, i) => {
      ctx.beginPath();
      ctx.arc(cx, cy, base * 0.97, sg.a0 + rot1, sg.a1 + rot1);
      const pulse = sg.hot ? 0.45 + 0.35 * Math.sin(t * 2.4 + i) : 0.2;
      ctx.strokeStyle = sg.hot ? SCAN_ICE(pulse) : SCAN_BLUE(pulse);
      ctx.lineWidth = sg.hot ? 2.2 : 1.4;
      ctx.stroke();
    });
    // Cztery stale znaczniki kierunkow - nieruchoma rama, wzgledem ktorej widac obrot.
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const r0 = base * 1.005;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a - 0.025) * (r0 + base * 0.04), cy + Math.sin(a - 0.025) * (r0 + base * 0.04));
      ctx.lineTo(cx + Math.cos(a + 0.025) * (r0 + base * 0.04), cy + Math.sin(a + 0.025) * (r0 + base * 0.04));
      ctx.closePath();
      ctx.fillStyle = SCAN_ICE(0.5);
      ctx.fill();
    }

    // 3. Pierscien sredni - gesta przerywana linia w lewo, z trzema "zamkami" (nawiasami).
    const rot2 = -t * 0.19 * drive;
    ctx.save();
    ctx.setLineDash([base * 0.012, base * 0.022]);
    ctx.beginPath();
    ctx.arc(cx, cy, base * 0.88, 0, Math.PI * 2);
    ctx.strokeStyle = SCAN_BLUE(0.22);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    for (let i = 0; i < 3; i++) {
      const a = rot2 + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, base * 0.88, a - 0.16, a + 0.16);
      ctx.strokeStyle = SCAN_ICE(0.55);
      ctx.lineWidth = 2.4;
      ctx.stroke();
      for (const e of [-0.16, 0.16]) {
        const ea = a + e;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ea) * base * 0.85, cy + Math.sin(ea) * base * 0.85);
        ctx.lineTo(cx + Math.cos(ea) * base * 0.91, cy + Math.sin(ea) * base * 0.91);
        ctx.strokeStyle = SCAN_ICE(0.45);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // 4. Pierscien wewnetrzny - trzy dlugie luki w prawo, szybciej, z jasnymi koncowkami.
    const rot3 = t * 0.34 * drive;
    for (let i = 0; i < 3; i++) {
      const a0 = rot3 + (i * Math.PI * 2) / 3;
      const a1 = a0 + 1.25;
      ctx.beginPath();
      ctx.arc(cx, cy, base * 0.76, a0, a1);
      ctx.strokeStyle = SCAN_BLUE(0.3);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a1) * base * 0.76, cy + Math.sin(a1) * base * 0.76, base * 0.012, 0, Math.PI * 2);
      ctx.fillStyle = SCAN_WHITE(0.7);
      ctx.fill();
    }

    // 4b. Wolumetryczne promienie ze srodka - waskie kliny gasnace na zewnatrz, powoli wiruja,
    // jasnieja przy glosie. Jak swiatlo przebijajace mgle w kinie.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const rays = ctx.createRadialGradient(cx, cy, base * 0.04, cx, cy, base * 0.98);
    rays.addColorStop(0, SCAN_ICE(0.16 + lvl * 0.22));
    rays.addColorStop(0.45, SCAN_BLUE(0.05 + lvl * 0.07));
    rays.addColorStop(1, SCAN_BLUE(0));
    ctx.fillStyle = rays;
    for (let i = 0; i < 14; i++) {
      const a = t * 0.05 + i * 0.4488 + Math.sin(t * 0.3 + i * 1.7) * 0.08;
      const wdt = 0.035 + 0.03 * (0.5 + 0.5 * Math.sin(t * 0.9 + i * 2.3));
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, base * 0.98, a - wdt, a + wdt);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // --- Jasna warstwa (bufor z blaskiem, mieszanie addytywne).
    bloomCtx.save();
    bloomCtx.globalCompositeOperation = 'lighter';

    // 5. Czastki splywajace spirala do srodka; przy glosie plyna szybciej. Kazda z krotkim smugiem.
    lens.motes.forEach((m) => {
      const r = m.r;
      m.r -= m.sp * dt * drive * 0.9;
      m.ang += (m.sp * dt * drive * 1.4) / Math.max(0.18, r);
      if (m.r < 0.16) {
        m.r = 0.92 + Math.random() * 0.06;
        m.ang = Math.random() * Math.PI * 2;
        m.px = null;
      }
      const x = cx + Math.cos(m.ang) * m.r * base;
      const y = cy + Math.sin(m.ang) * m.r * base;
      // Widoczne glownie w polowie drogi: rodza sie przy krawedzi, gasna wchlaniane przez srodek.
      const vis = Math.sin(Math.min(1, Math.max(0, (0.95 - m.r) / 0.79)) * Math.PI);
      const alpha = vis * (0.5 + lvl * 0.4);
      if (m.px !== null && alpha > 0.02) {
        bloomCtx.beginPath();
        bloomCtx.moveTo(m.px, m.py);
        bloomCtx.lineTo(x, y);
        bloomCtx.strokeStyle = SCAN_BLUE(alpha * 0.6);
        bloomCtx.lineWidth = m.size;
        bloomCtx.stroke();
      }
      bloomCtx.beginPath();
      bloomCtx.arc(x, y, m.size * (0.8 + lvl), 0, Math.PI * 2);
      bloomCtx.fillStyle = SCAN_ICE(alpha);
      bloomCtx.fill();
      m.px = x;
      m.py = y;
    });

    // 5b. Dwie obrecze-zyroskopy krazace w 3D wokol fali, kazda z biegnaca kometa.
    gyroRing(bloomCtx, cx, cy, base * 0.64, 1.15 + Math.sin(t * 0.21) * 0.15, t * 0.17 * drive, t * 1.3 * drive, SCAN_ICE, 1.2, base * 0.016);
    gyroRing(bloomCtx, cx, cy, base * 0.66, 1.25 + Math.cos(t * 0.17) * 0.15, -t * 0.13 * drive + 1.9, -t * 1.05 * drive + 2, SCAN_BLUE, 1, base * 0.013);

    // 6. Fala harmoniczna - trzy przeplecione przebiegi; amplituda rosnie z glosem.
    const R = base * 0.5;
    const amp = 0.045 + lvl * 0.16 + breathe * 0.015;
    harmonicRing(bloomCtx, cx, cy, R, amp, t * drive, 0, SCAN_ICE(0.75 + lvl * 0.25), 1.8);
    harmonicRing(bloomCtx, cx, cy, R, amp * 0.8, t * drive, 2.1, SCAN_BLUE(0.55), 1.2);
    harmonicRing(bloomCtx, cx, cy, R, amp * 0.6, t * drive, 4.2, SCAN_WHITE(0.3 + lvl * 0.3), 1);

    // 7. Fale uderzeniowe przy nagłym wzroscie glosu.
    shockCool -= dt;
    if (rise > 0.06 && shockCool <= 0) {
      shocks.push({ r: R / base, a: Math.min(1, 0.5 + rise * 4) });
      for (let k = 0; k < 18; k++) {
        const a = Math.random() * Math.PI * 2;
        const v = 0.5 + Math.random() * 0.9;
        sparks.push({ x: Math.cos(a) * 0.5, y: Math.sin(a) * 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.5 });
      }
      if (sparks.length > 120) sparks.splice(0, sparks.length - 120);
      shockCool = 0.35;
    }
    for (let i = shocks.length - 1; i >= 0; i--) {
      const sh = shocks[i];
      sh.r += dt * 0.9;
      sh.a -= dt * 1.1;
      if (sh.a <= 0 || sh.r > 1.1) {
        shocks.splice(i, 1);
        continue;
      }
      bloomCtx.beginPath();
      bloomCtx.arc(cx, cy, sh.r * base, 0, Math.PI * 2);
      bloomCtx.strokeStyle = SCAN_ICE(sh.a * 0.6);
      bloomCtx.lineWidth = 1.6;
      bloomCtx.stroke();
    }

    // 7b. Iskry: leca na zewnatrz, hamuja i gasna, zostawiajac smuge.
    for (let i = sparks.length - 1; i >= 0; i--) {
      const sk = sparks[i];
      sk.life -= dt * 1.2;
      if (sk.life <= 0) {
        sparks.splice(i, 1);
        continue;
      }
      const ox = sk.x, oy = sk.y;
      sk.x += sk.vx * dt;
      sk.y += sk.vy * dt;
      sk.vx *= 0.94;
      sk.vy *= 0.94;
      bloomCtx.beginPath();
      bloomCtx.moveTo(cx + ox * base, cy + oy * base);
      bloomCtx.lineTo(cx + sk.x * base, cy + sk.y * base);
      bloomCtx.strokeStyle = SCAN_WHITE(Math.min(1, sk.life) * 0.9);
      bloomCtx.lineWidth = 1.3;
      bloomCtx.stroke();
    }

    // 8. Splot w srodku: heksagram (dwa trojkaty w przeciwnych kierunkach) w szesciokacie,
    // wierzcholki polaczone nicmi. Rozszerza sie z glosem.
    const swell = 1 + lvl * 0.22 + breathe * 0.03;
    const triR = base * 0.27 * swell;
    const triA = polyPoints(cx, cy, 3, triR, t * 0.28 * drive);
    const triB = polyPoints(cx, cy, 3, triR, -t * 0.28 * drive + Math.PI);
    const hex = polyPoints(cx, cy, 6, base * 0.19 * swell, t * 0.12);
    strokePoly(bloomCtx, triA, SCAN_ICE(0.6), 1.4);
    strokePoly(bloomCtx, triB, SCAN_BLUE(0.55), 1.4);
    strokePoly(bloomCtx, hex, SCAN_ICE(0.35), 1);
    hex.forEach(([hx, hy], i) => {
      const [tx, ty] = (i % 2 ? triB : triA)[Math.floor(i / 2)];
      bloomCtx.beginPath();
      bloomCtx.moveTo(hx, hy);
      bloomCtx.lineTo(tx, ty);
      bloomCtx.strokeStyle = SCAN_BLUE(0.18 + lvl * 0.2);
      bloomCtx.lineWidth = 0.8;
      bloomCtx.stroke();
    });
    [...triA, ...triB].forEach(([x, y]) => {
      bloomCtx.beginPath();
      bloomCtx.arc(x, y, base * 0.011, 0, Math.PI * 2);
      bloomCtx.fillStyle = SCAN_WHITE(0.75);
      bloomCtx.fill();
    });

    // 8b. Wyladowania: przy glosie z wierzcholkow splotu do fali przeskakuja postrzepione luki.
    if (lvl > 0.22 && now - boltAt > 70) {
      boltAt = now;
      bolts = [];
      const verts = [...triA, ...triB];
      const count = 1 + Math.floor(lvl * 3);
      for (let k = 0; k < count; k++) {
        const [vx, vy] = verts[Math.floor(Math.random() * verts.length)];
        const a = Math.atan2(vy - cy, vx - cx) + (Math.random() - 0.5) * 0.9;
        bolts.push(boltPath(vx, vy, cx + Math.cos(a) * R, cy + Math.sin(a) * R, base * 0.09));
      }
    } else if (lvl <= 0.22) bolts = [];
    bolts.forEach((pts) => {
      bloomCtx.beginPath();
      pts.forEach(([x, y], i) => (i ? bloomCtx.lineTo(x, y) : bloomCtx.moveTo(x, y)));
      bloomCtx.strokeStyle = SCAN_WHITE(0.55 + lvl * 0.4);
      bloomCtx.lineWidth = 1.1;
      bloomCtx.stroke();
    });

    // 9. Punkt skupienia w samym srodku + rozblysk na poczatku wypowiedzi.
    const flare = Math.min(1, rise * 7);
    const dotR = base * (0.03 + lvl * 0.03);
    const dot = bloomCtx.createRadialGradient(cx, cy, 0, cx, cy, dotR * (2.5 + flare * 3));
    dot.addColorStop(0, SCAN_WHITE(0.9));
    dot.addColorStop(0.3, SCAN_ICE(0.5 + flare * 0.4));
    dot.addColorStop(1, SCAN_BLUE(0));
    bloomCtx.fillStyle = dot;
    bloomCtx.beginPath();
    bloomCtx.arc(cx, cy, dotR * (2.5 + flare * 3), 0, Math.PI * 2);
    bloomCtx.fill();

    bloomCtx.restore();

    // Bloom: bufor naklejany kilka razy z rosnacym rozmyciem plus ostry przebieg na wierzchu.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    [
      { blur: 2, alpha: 0.85 },
      { blur: 7, alpha: 0.5 },
      { blur: 16, alpha: 0.32 },
    ].forEach((pass) => {
      ctx.filter = `blur(${pass.blur * dpr}px)`;
      ctx.globalAlpha = pass.alpha;
      ctx.drawImage(bloomCv, 0, 0);
    });
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.drawImage(bloomCv, 0, 0);
    // Aberracja chromatyczna: ten sam obraz przesuniety i przebarwiony w obie strony.
    const fringe = (1.2 + lvl * 2.2) * dpr;
    ctx.globalAlpha = 0.16 + lvl * 0.12;
    ctx.filter = `blur(${1.5 * dpr}px) hue-rotate(-50deg) saturate(2.2)`;
    ctx.drawImage(bloomCv, -fringe, 0);
    ctx.filter = `blur(${1.5 * dpr}px) hue-rotate(50deg) saturate(2.2)`;
    ctx.drawImage(bloomCv, fringe, 0);
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.restore();

    // 9b. Anamorficzny blysk obiektywu: pozioma smuga przez srodek i dwa "duchy" soczewki,
    // mocniejsze przy glosie i na poczatku slowa.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const fl = 0.22 + lvl * 0.45 + flare * 0.5;
    const streakW = base * (0.95 + lvl * 0.35);
    ctx.translate(cx, cy);
    ctx.scale(1, 0.018 + lvl * 0.01);
    const streak = ctx.createRadialGradient(0, 0, 0, 0, 0, streakW);
    streak.addColorStop(0, SCAN_WHITE(Math.min(1, fl)));
    streak.addColorStop(0.25, SCAN_ICE(fl * 0.5));
    streak.addColorStop(1, SCAN_BLUE(0));
    ctx.fillStyle = streak;
    ctx.beginPath();
    ctx.arc(0, 0, streakW, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    [[-0.42, 0.05, 0.12], [0.7, 0.03, 0.08]].forEach(([off, rad, al]) => {
      const gx = cx + off * base * Math.cos(t * 0.2);
      const gy = cy + off * base * 0.12 * Math.sin(t * 0.2);
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, base * rad * (1 + lvl));
      g.addColorStop(0, SCAN_ICE(al * (0.6 + lvl)));
      g.addColorStop(1, SCAN_ICE(0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(gx, gy, base * rad * (1 + lvl), 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();

    // 10. Napis pod splotem.
    drawWordmark(ctx, cx, cy, base, lvl, 0.68);

    store.audioLevel *= 0.92;
    raf = requestAnimationFrame(draw);
  };

  if (raf) cancelAnimationFrame(raf);
  draw();
}

function setCoreState(text) {
  store.coreState = text;
  for (const id of ['#coreState', '#sideState']) {
    const n = $(id);
    if (n) n.textContent = text;
  }
  setState(text);
}

// ---------- Dane paneli ----------

async function refreshLink() {
  const roleEl = $('#linkRole');
  if (roleEl) {
    roleEl.textContent = isOwner() ? 'MILOSZ' : 'GOSC';
    roleEl.classList.toggle('good', isOwner());
  }
  const net = $('#linkNet');
  if (net) net.textContent = navigator.onLine ? 'AKTYWNE' : 'BRAK';

  if (navigator.getBattery) {
    try {
      const b = await navigator.getBattery();
      const n = $('#linkBattery');
      if (n) n.textContent = `${Math.round(b.level * 100)}%`;
    } catch {
      /* brak API baterii */
    }
  }
  if (navigator.storage?.estimate) {
    try {
      const { usage, quota } = await navigator.storage.estimate();
      const n = $('#linkStorage');
      if (n && quota) n.textContent = `${(usage / 1e9).toFixed(1)}/${(quota / 1e9).toFixed(0)} GB`;
    } catch {
      /* brak API pamieci */
    }
  }
}

function tickClock() {
  const now = new Date();
  const hh = now.toLocaleTimeString('pl-PL', { hour12: false });
  const hm = now.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

  const idleClock = $('#idleClock');
  if (idleClock) idleClock.textContent = hm;
  const idleDate = $('#idleDate');
  if (idleDate) {
    idleDate.textContent = now
      .toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' })
      .toUpperCase();
  }
  // Zegar w module Pulpit (budowany przez PANEL_DEFS.clock).
  const t = $('#clkTime');
  if (t) t.textContent = hh;
  const d = $('#clkDate');
  if (d) d.textContent = now.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
}
setInterval(tickClock, 1000);

const WX_TEXT = {
  0: 'bezchmurnie', 1: 'przewaznie slonecznie', 2: 'czesciowe zachmurzenie', 3: 'pochmurno',
  45: 'mgla', 48: 'mgla', 51: 'mzawka', 53: 'mzawka', 55: 'mzawka',
  61: 'deszcz', 63: 'deszcz', 65: 'silny deszcz', 66: 'marznacy deszcz', 67: 'marznacy deszcz',
  71: 'snieg', 73: 'snieg', 75: 'silny snieg', 77: 'snieg',
  80: 'przelotny deszcz', 81: 'przelotny deszcz', 82: 'ulewa', 85: 'przelotny snieg', 86: 'silny snieg',
  95: 'burza', 96: 'burza z gradem', 99: 'silna burza',
};
const DAY_SHORT = ['ND', 'PN', 'WT', 'SR', 'CZ', 'PT', 'SB'];

async function fetchWeather(lat, lon, label) {
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max&forecast_days=4&timezone=auto`
    );
    const data = await res.json();
    const t = $('#wxTemp');
    const d = $('#wxDesc');
    const p = $('#wxPlace');
    const days = $('#wxDays');
    if (t) t.textContent = `${Math.round(data.current.temperature_2m)}°`;
    if (d) d.textContent = (WX_TEXT[data.current.weather_code] || '').toUpperCase();
    if (p) p.textContent = label;
    if (days && data.daily?.time) {
      days.innerHTML = '';
      data.daily.time.forEach((date, i) => {
        if (i === 0) return;
        const row = el('div', 'kv');
        row.append(el('span', null, DAY_SHORT[new Date(date).getDay()]));
        row.append(el('b', null, `${Math.round(data.daily.temperature_2m_max[i])}°`));
        days.appendChild(row);
      });
    }
  } catch {
    const d = $('#wxDesc');
    if (d) d.textContent = 'BRAK DANYCH';
  }
}

function loadWeather() {
  if (store.location) return fetchWeather(store.location.lat, store.location.lon, 'TWOJA POZYCJA');
  if (!navigator.geolocation) return fetchWeather(52.23, 21.01, 'WARSZAWA');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      store.location = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      fetchWeather(pos.coords.latitude, pos.coords.longitude, 'TWOJA POZYCJA');
    },
    () => fetchWeather(52.23, 21.01, 'WARSZAWA'),
    { timeout: 8000 }
  );
}

function drawTasks(todos) {
  const ul = $('#taskList');
  if (!ul) return;
  ul.innerHTML = '';
  if (!todos.length) {
    ul.appendChild(el('li', 'hint', 'Brak zadan.'));
    return;
  }
  todos.forEach((t) => {
    const li = el('li', `row ${t.done ? 'done' : ''}`);
    const c = el('input', 'row-check');
    c.type = 'checkbox';
    c.checked = t.done;
    c.addEventListener('change', async () => {
      try {
        const { todos: next } = await api(`/api/todos/${t.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ done: c.checked }),
        });
        drawTasks(next);
      } catch (err) {
        toast(err.message);
      }
    });
    const x = el('button', 'row-x', '×');
    x.addEventListener('click', async () => {
      try {
        const { todos: next } = await api(`/api/todos/${t.id}`, { method: 'DELETE' });
        drawTasks(next);
      } catch (err) {
        toast(err.message);
      }
    });
    li.append(c, el('span', 'row-text', t.text), x);
    ul.appendChild(li);
  });
}

async function loadTasks() {
  if (!isOwner() || !panelLive('tasks')) return;
  try {
    const { todos } = await api('/api/todos');
    drawTasks(todos);
  } catch {
    /* brak uprawnien albo brak sieci */
  }
}

function drawAlerts(reminders) {
  const ul = $('#alertList');
  if (!ul) return;
  ul.innerHTML = '';
  const pending = reminders.filter((r) => !r.sent);
  if (!pending.length) {
    ul.appendChild(el('li', 'hint', 'Brak przypomnien.'));
    return;
  }
  pending.forEach((r) => {
    const li = el('li', 'row');
    const when = new Date(r.dueAt).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const x = el('button', 'row-x', '×');
    x.addEventListener('click', async () => {
      try {
        const { reminders: next } = await api(`/api/reminders/${r.id}`, { method: 'DELETE' });
        drawAlerts(next);
      } catch (err) {
        toast(err.message);
      }
    });
    li.append(el('span', 'row-text', r.text), el('span', 'row-meta', when), x);
    ul.appendChild(li);
  });
}

async function loadAlerts() {
  if (!isOwner() || !panelLive('alerts')) return;
  try {
    const { reminders } = await api('/api/reminders');
    drawAlerts(reminders);
  } catch {
    /* brak uprawnien albo brak sieci */
  }
}

async function loadMind() {
  if (!isOwner() || !panelLive('mind')) return;
  const ul = $('#mindList');
  if (!ul) return;
  try {
    const { facts } = await api('/api/memory');
    ul.innerHTML = '';
    if (!facts.length) {
      ul.appendChild(el('li', 'hint', 'Nic jeszcze nie zapamietano.'));
      return;
    }
    facts.forEach((f, i) => {
      const li = el('li', 'row');
      const x = el('button', 'row-x', '×');
      x.addEventListener('click', async () => {
        try {
          await api(`/api/memory/${i}`, { method: 'DELETE' });
          loadMind();
        } catch (err) {
          toast(err.message);
        }
      });
      li.append(el('span', 'row-text', f), x);
      ul.appendChild(li);
    });
  } catch {
    /* brak uprawnien */
  }
}

function refreshOwnerPanes() {
  api('/api/memory')
    .then(({ facts }) => {
      store.factCount = (facts || []).length;
      refreshHeadStats();
    })
    .catch(() => {});
  loadMoney();
  loadTasks();
  loadAlerts();
  loadPerimeter();
  loadMachines();
  loadSentinel();
  loadMind();
  refreshLink();
}

// ---------- Dymek / praca w tle ----------

async function refreshBubble() {
  if (!isNativeShell() || !window.Capacitor.Plugins.Bubble) return;
  const stateEl = $('#bubbleState');
  const permEl = $('#bubblePerm');
  const toggle = $('#bubbleToggle');
  const permBtn = $('#bubblePermBtn');
  if (!stateEl) return;
  try {
    const s = await window.Capacitor.Plugins.Bubble.status();
    stateEl.textContent = s.running ? 'AKTYWNY' : 'WYLACZONY';
    stateEl.classList.toggle('good', Boolean(s.running));
    permEl.textContent = s.hasPermission ? 'PRZYZNANA' : 'BRAK';
    permEl.classList.toggle('good', Boolean(s.hasPermission));
    if (toggle) {
      toggle.textContent = s.running ? 'Wylacz' : 'Wlacz';
      toggle.disabled = !s.hasPermission;
    }
    if (permBtn) permBtn.style.display = s.hasPermission ? 'none' : '';
  } catch {
    stateEl.textContent = 'BLAD';
  }
}

// Online = agent przyslal heartbeat albo klatke w ciagu ostatnich 6 minut
// (patrz server/cameras.js#cameraStatuses). Zadnych kamer na liscie nie
// znaczy blad - znaczy, ze agent na laptopie jeszcze sie nie odezwal.
// Pasek obciazenia robi wieksze wrazenie niz sama liczba i od razu widac
// kolorem, ktora wartosc wchodzi w strefe alarmowa.
function meterRow(label, pct, extra) {
  const wrap = el('div');
  wrap.style.marginBottom = '10px';
  const top = el('div', 'kv');
  top.append(el('span', null, label), el('b', null, extra ? `${pct}%  ${extra}` : `${pct}%`));
  const bar = el('div');
  bar.style.cssText = 'height:4px; background:#0e1a27; border-radius:2px; overflow:hidden; margin-top:4px';
  const fill = el('div');
  const color = pct > 90 ? 'var(--red)' : pct > 75 ? 'var(--amber)' : 'var(--blue)';
  fill.style.cssText = `height:100%; width:${Math.max(0, Math.min(100, pct))}%; background:${color}; transition:width .4s`;
  bar.appendChild(fill);
  wrap.append(top, bar);
  return wrap;
}

// Odpytywanie chodzi tylko wtedy, gdy modul Maszyna jest naprawde na
// ekranie: karta w tle albo inna zakladka nie ma po co obciazac lacza.
let machineTimer = null;

function startMachinePolling() {
  clearInterval(machineTimer);
  machineTimer = setInterval(() => {
    const visible =
      panelLive('machine') &&
      isWindowOpen('machine') &&
      opsVisible() &&
      document.visibilityState === 'visible';
    if (visible) loadMachines();
  }, 5000);
}

async function loadMachines() {
  if (!isOwner() || !panelLive('machine')) return;
  try {
    const { machines } = await api('/api/telemetry');
    const box = $('#machineBox');
    if (!box) return;
    box.innerHTML = '';
    if (!machines.length) {
      box.appendChild(
        el('div', 'hint', 'Brak odczytow. Uruchom home-server/system-monitor.js na laptopie.')
      );
      return;
    }
    machines.forEach((m) => {
      const card = el('div');
      card.style.cssText = 'border:1px solid var(--line); border-radius:3px; padding:11px; margin-bottom:10px';
      const head = el('div', 'kv');
      const dot = el('span', null, `${m.online ? '●' : '○'} ${m.machine}`);
      dot.style.color = m.online ? 'var(--good)' : 'var(--red)';
      head.append(dot, el('b', null, m.online ? `sprzed ${m.ageSec}s` : 'brak lacznosci'));
      card.appendChild(head);
      card.appendChild(meterRow('PROCESOR', m.cpu));
      card.appendChild(meterRow('PAMIEC', m.ramUsedPct, m.ramTotalMb ? `${Math.round(m.ramTotalMb / 1024)} GB` : ''));
      if (m.diskUsedPct != null) card.appendChild(meterRow('DYSK', m.diskUsedPct));

      if (m.top?.length) {
        const cap = el('div', 'sub', 'NAJWIECEJ PAMIECI');
        cap.style.margin = '8px 0 4px';
        card.appendChild(cap);
        [...m.top]
          .sort((a, b) => (b.memMb || 0) - (a.memMb || 0))
          .slice(0, 3)
          .forEach((p) => {
            const r = el('div', 'kv');
            r.append(el('span', null, `${p.name} (${p.pid})`), el('b', null, `${Math.round(p.memMb)} MB`));
            card.appendChild(r);
          });
      }
      box.appendChild(card);
    });
  } catch {
    /* brak uprawnien albo brak sieci */
  }
}

function fmtAgo(ts) {
  if (!ts) return 'nigdy';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s temu`;
  if (s < 3600) return `${Math.round(s / 60)}min temu`;
  if (s < 86400) return `${Math.round(s / 3600)}h temu`;
  return `${Math.round(s / 86400)}d temu`;
}

async function loadSentinel() {
  if (!isOwner() || !panelLive('sentinel')) return;
  try {
    const { topics } = await api('/api/sentinel');
    const box = $('#sentinelList');
    if (!box) return;
    box.innerHTML = '';

    if (!topics.length) {
      box.appendChild(el('div', 'hint', 'Brak sledzonych tematow. Dodaj jeden powyzej albo popros Jarvisa glosem.'));
      return;
    }

    topics.forEach((t) => {
      const card = el('div');
      card.style.cssText = 'border:1px solid var(--line); border-radius:3px; padding:11px; margin-bottom:9px';

      const head = el('div', 'kv');
      const label = el('span', null, t.query);
      if (t.paused) label.style.opacity = '.5';
      const badge = el(
        'b',
        null,
        !t.lastCheckedAt ? 'CZEKA NA PIERWSZE SPRAWDZENIE' : t.findings ? `${t.findings} ZNALEZISK` : 'BEZ NOWOSCI'
      );
      head.append(label, badge);
      card.appendChild(head);

      const sub = el('div', 'sub');
      sub.style.margin = '4px 0 8px';
      sub.textContent = `sprawdzone: ${fmtAgo(t.lastCheckedAt)}${t.lastFindingAt ? ` · ostatnie znalezisko: ${fmtAgo(t.lastFindingAt)}` : ''}`;
      card.appendChild(sub);

      const findBox = el('div');
      findBox.id = `sentinelFind-${t.id}`;
      card.appendChild(findBox);

      const row = el('div', 'field');
      row.style.marginTop = '8px';
      row.style.marginBottom = '0';

      const showBtn = el('button', 'btn', t.findings ? 'POKAZ ZNALEZISKA' : 'BRAK ZNALEZISK');
      showBtn.disabled = !t.findings;
      showBtn.addEventListener('click', async () => {
        const { findings } = await api(`/api/sentinel/${t.id}/findings`);
        findBox.innerHTML = '';
        findings.forEach((f) => {
          const item = el('div', 'row');
          item.style.flexDirection = 'column';
          item.style.alignItems = 'flex-start';
          item.style.gap = '4px';
          const when = el('div', 'row-meta', fmtAgo(f.at));
          const txt = el('div', 'row-text', f.summary);
          item.append(when, txt);
          (f.sources || []).forEach((s) => {
            const a = el('a', null, s.title || s.url);
            a.href = s.url;
            a.target = '_blank';
            a.rel = 'noopener';
            a.style.cssText = 'display:block; font-size:11px; color:var(--ice)';
            item.appendChild(a);
          });
          findBox.appendChild(item);
        });
      });

      const pauseBtn = el('button', 'btn', t.paused ? 'WZNOW' : 'WSTRZYMAJ');
      pauseBtn.addEventListener('click', async () => {
        await api(`/api/sentinel/${t.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: !t.paused }),
        });
        loadSentinel();
      });

      const delBtn = el('button', 'btn', 'USUN');
      delBtn.addEventListener('click', async () => {
        await api(`/api/sentinel/${t.id}`, { method: 'DELETE' });
        loadSentinel();
      });

      row.append(showBtn, pauseBtn, delBtn);
      card.appendChild(row);
      box.appendChild(card);
    });
  } catch {
    /* brak uprawnien albo brak sieci */
  }
}

async function loadPerimeter() {
  if (!isOwner() || !panelLive('perimeter')) return;
  try {
    const { cameras } = await api('/api/cameras');
    const ul = $('#perimeterList');
    if (!ul) return;
    ul.innerHTML = '';
    if (!cameras.length) {
      ul.appendChild(
        el('li', 'hint', 'Brak polaczonych kamer. Skonfiguruj i uruchom home-server/camera-watcher.js na laptopie.')
      );
      return;
    }
    cameras.forEach((c) => {
      const li = el('li', 'row');
      const dot = el('span', null, c.online ? '●' : '○');
      dot.style.color = c.online ? 'var(--good)' : 'var(--red)';
      const txt = el('span', 'row-text', c.camera);
      const meta = el('span', 'row-meta', c.online ? 'aktywna' : `cisza ${Math.round(c.lastSeenMs / 1000)}s`);
      li.append(dot, txt, meta);
      ul.appendChild(li);
    });
  } catch {
    /* brak uprawnien albo brak sieci - panel zostaje jak byl */
  }
}

async function loadMoney() {
  if (!isOwner() || !panelLive('money')) return;
  try {
    const { expenses, summary } = await api('/api/expenses');
    const sum = $('#moneySum');
    const cats = $('#moneyCats');
    const ul = $('#moneyList');
    if (sum) sum.textContent = `${summary.total.toFixed(2)} zl`;

    if (cats) {
      cats.innerHTML = '';
      const top = Object.entries(summary.byCategory).sort((a, b) => b[1] - a[1]).slice(0, 4);
      if (!top.length) cats.appendChild(el('div', 'sub', 'Brak wydatkow.'));
      top.forEach(([name, value]) => {
        const r = el('div', 'kv');
        r.append(el('span', null, name.toUpperCase()));
        r.append(el('b', null, `${value.toFixed(2)} zl`));
        cats.appendChild(r);
      });
    }

    if (ul) {
      ul.innerHTML = '';
      // Najnowsze na gorze, ograniczamy liste zeby panel byl czytelny.
      [...expenses].reverse().slice(0, 12).forEach((e) => {
        const li = el('li', 'row');
        const when = new Date(e.ts).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
        const x = el('button', 'row-x', '×');
        x.addEventListener('click', async () => {
          try {
            await api(`/api/expenses/${e.id}`, { method: 'DELETE' });
            loadMoney();
          } catch (err) {
            toast(err.message);
          }
        });
        li.append(
          el('span', 'row-text', `${e.amount.toFixed(2)} zl - ${e.category}`),
          el('span', 'row-meta', when),
          x
        );
        ul.appendChild(li);
      });
    }
  } catch {
    /* brak uprawnien albo brak sieci */
  }
}

async function refreshGrip() {
  if (!isNativeShell() || !window.Capacitor.Plugins.AppControl) return;
  const stateEl = $('#gripState');
  if (!stateEl) return;
  try {
    const s = await window.Capacitor.Plugins.AppControl.status();
    stateEl.textContent = s.enabled ? 'WLACZONA' : 'WYLACZONA';
    stateEl.classList.toggle('good', Boolean(s.enabled));
  } catch {
    stateEl.textContent = 'BLAD';
  }
}

// ---------- Wyszukiwanie ----------

let lastSearch = null;

function drawHits(query, results) {
  const q = $('#findQuery');
  const box = $('#findHits');
  if (!box) return;
  if (q) q.textContent = `ZAPYTANIE: ${query}`;
  box.innerHTML = '';
  if (!results.length) {
    box.appendChild(el('div', 'hint', 'Brak wynikow.'));
    return;
  }
  // Tresc pochodzi z obcych stron - budujemy wezly, nie wstrzykujemy HTML.
  results.forEach((r) => {
    const card = el('div', 'hit');
    const safe = /^https?:\/\//i.test(r.url || '');
    const title = el(safe ? 'a' : 'div', null, r.title || '');
    if (safe) {
      title.href = r.url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
    }
    const host = el('div', 'host');
    try {
      host.textContent = new URL(r.url).hostname;
    } catch {
      host.textContent = r.url || '';
    }
    card.append(title, host, el('div', 'snip', r.snippet || ''));
    box.appendChild(card);
  });
}

function showSearch(query, results) {
  lastSearch = { query, results };
  enterOps('find');
  drawHits(query, results);
}

// ---------- Kamera ----------

let camStream = null;
let camTimer = null;
const camCanvas = document.createElement('canvas');

async function camOn() {
  if (camStream || !isOwner()) return;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 480 } } });
  } catch {
    toast('Brak dostepu do kamery.');
    return;
  }
  enterOps('eye');
  const v = $('#camFeed');
  const note = $('#camNote');
  if (v) {
    v.srcObject = camStream;
    v.style.display = 'block';
  }
  if (note) note.style.display = 'none';

  const ctx = camCanvas.getContext('2d');
  let busy = false;
  camTimer = setInterval(() => {
    if (busy || !store.live || !liveWs || liveWs.readyState !== WebSocket.OPEN) return;
    const vid = $('#camFeed');
    if (!vid || !vid.videoWidth) return;
    const w = Math.min(360, vid.videoWidth);
    const h = Math.round(w * (vid.videoHeight / vid.videoWidth));
    camCanvas.width = w;
    camCanvas.height = h;
    ctx.drawImage(vid, 0, 0, w, h);
    busy = true;
    camCanvas.toBlob(
      (blob) => {
        busy = false;
        if (!blob || !liveWs || liveWs.readyState !== WebSocket.OPEN) return;
        blob.arrayBuffer().then((buf) => {
          liveWs.send(JSON.stringify({ type: 'video', data: bufToB64(buf) }));
        });
      },
      'image/jpeg',
      0.5
    );
  }, 1500);
}

function camOff() {
  if (camTimer) {
    clearInterval(camTimer);
    camTimer = null;
  }
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  const v = $('#camFeed');
  const note = $('#camNote');
  if (v) {
    v.srcObject = null;
    v.style.display = 'none';
  }
  if (note) note.style.display = 'block';
}

// Kamera CELOWO nie gasnie przy zmianie zakladki - podglad leci dalej do
// rozmowy na zywo. Wylacza ja dopiero Jarvis (wylacz_kamere) albo
// wylogowanie.

// ---------- Sterowanie urzadzeniem ----------

function isNativeShell() {
  return Boolean(window.Capacitor?.isNativePlatform?.());
}

// Tryb to tylko nazwana kolejnosc krokow steruj_urzadzeniem - wykonujemy je
// PO KOLEI (nie Promise.all) z krotka przerwa miedzy nimi, bo niektore akcje
// (np. otworz-aplikacje -> potem klawisz medialny) potrzebuja chwili, zeby
// druga strona zdazyla zareagowac, zanim przyjdzie kolejny krok.
// Krok moze miec parametry (nagrane makro); {{arg}} w tekscie to argument
// podany przy uruchomieniu trybu.
function fillArg(params, arg) {
  if (!params) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(params)) out[k] = typeof v === 'string' ? v.split('{{arg}}').join(arg || '') : v;
  return out;
}

async function runRoutineSteps(steps, arg) {
  for (const step of steps || []) {
    if (step?.akcja) await runDeviceAction(step.akcja, fillArg(step.params, arg));
    await new Promise((r) => setTimeout(r, 500));
  }
}

// E.D.I.T.H. moze odmowic wykonania od razu i zazadac wyraznego "tak" -
// patrz desktop/edithPolicy.js (zasilanie, zabicie procesu, wylaczenie
// sieci). Trzymamy TYLKO JEDNO oczekujace potwierdzenie naraz i wygasza
// je po minucie - zle usłyszane/zapomniane "tak" po dluzszej chwili nie
// ma uruchamiac czegos, o czym uzytkownik juz dawno przestal myslec.
let pendingConfirm = null;

function askConfirm(name, params, warning) {
  pendingConfirm = { name, params, warning, at: Date.now() };
  // W rozmowie na zywo samo powiedzenie "tak" NIE dotrze tutaj (ten kanal
  // nie sluchamy - mowi o tym Gemini Live), dlatego prosba zawsze kieruje
  // do czatu pisanego - to jedyny kanal, ktory realnie to potwierdzenie
  // odbiera i wykonuje.
  const msg = `E.D.I.T.H.: ${warning || 'Ta operacja wymaga potwierdzenia.'} Napisz „tak" w czacie, zeby to wykonac.`;
  pushSaid('jv', msg);
  // Rownolegle prosba o zgode idzie na telefon (push z przyciskami) - kto
  // pierwszy odpowie, ten decyduje; lokalne "tak" zamyka prosbe na telefonie.
  const mine = pendingConfirm;
  mine.remote = window.JarvisUI?.remoteApproval?.begin(`${warning || name}`, (allow) => {
    if (pendingConfirm !== mine) return;
    pendingConfirm = null;
    if (allow) runDeviceAction(name, params, { confirmedByEdith: true });
    else {
      pushSaid('jv', 'Odrzucone z telefonu - nie robie tego.');
      setCoreState('GOTOWY');
    }
  });
  // speak() dziala niezaleznie od trybu (czat pisany czy rozmowa na zywo) -
  // bez tego w rozmowie glosowej prosba o potwierdzenie byla widoczna
  // tylko na ekranie, a uzytkownik jej nie slyszal.
  speak(msg);
  setCoreState('POTWIERDZ');
}

// Wolana z obslugi wiadomosci (czat pisany i glos) ZANIM tekst trafi do
// zwyklej rozmowy z Jarvisem - odpowiedz na oczekujace potwierdzenie nie
// powinna isc do modelu jako nowe pytanie. Zwraca true, gdy przejela tekst.
function tryConsumeConfirmation(text) {
  if (!pendingConfirm) return false;
  if (Date.now() - pendingConfirm.at > 60000) {
    pendingConfirm = null;
    return false;
  }
  const norm = deaccent(String(text || '').trim());
  const { name, params } = pendingConfirm;
  if (/^(tak|potwierdzam|rob to|zrob to|wykonaj|ok|zgoda)\b/.test(norm)) {
    pendingConfirm.remote?.close(true);
    pendingConfirm = null;
    runDeviceAction(name, params, { confirmedByEdith: true });
    return true;
  }
  if (/^(nie|anuluj|stop|przerwij)\b/.test(norm)) {
    pendingConfirm.remote?.close(false);
    pendingConfirm = null;
    pushSaid('jv', 'Dobrze, nie robię tego.');
    setCoreState('GOTOWY');
    return true;
  }
  return false;
}

// Jedna wypowiedz Jarvisa potrafi zlecic kilka krokow pod rzad (np. "otworz
// przegladarke i wpisz X") - kazdy tag/wywolanie narzedzia odpala
// runDeviceAction, gdy tylko zostanie sparsowany/odebrany, WIEC BEZ KOLEJKI
// dwa takie kroki leca niemal jednoczesnie. "Wpisz tekst" docierajace, zanim
// przegladarka zdazyla choc sie otworzyc i zlapac fokus, po prostu znika w
// nic - to byl powod "w przegladarce nie moge nic wpisac". runRoutineSteps
// (tryby) mialo wlasna przerwe 500ms miedzy krokami od dawna - teraz KAZDE
// wywolanie runDeviceAction czeka w tej samej, jednej kolejce.
let actionChain = Promise.resolve();

function runDeviceAction(name, params, options) {
  const run = () => runDeviceActionNow(name, params, options);
  actionChain = actionChain.then(run, run);
  return actionChain;
}

// Kazda akcja na komputerze laduje w dzienniku audytowym (panel E.D.I.T.H.):
// co, z jakimi parametrami i co powiedziala polityka. Pliki (base64) i dlugie
// teksty sa przycinane - dziennik ma byc czytelny, nie archiwum danych.
function auditAction(name, params, r) {
  if (!isOwner()) return;
  const detail = Object.entries(params || {})
    .map(([k, v]) => `${k}=${String(v).slice(0, 80)}`)
    .join(' ');
  const verdict = r?.requiresEdithConfirmation ? 'confirm' : r?.blocked ? 'blocked' : r?.ok === false ? 'failed' : 'ok';
  api('/api/audit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, detail, verdict, note: r?.edithReason || r?.warning || r?.error || '', source: 'jarvis' }),
  }).catch(() => {});
}

async function runDeviceActionNow(name, params, options) {
  if (!isOwner()) {
    toast('Sterowanie urzadzeniem wymaga zalogowania.');
    return;
  }
  // Akcje zarejestrowane przez rozszerzenia (JarvisUI.clientActions) dzialaja
  // w przegladarce/aplikacji i nie ida do desktop/actions.js - np. analiza
  // ekranu, ktora sama pobiera zrzut i wysyla go do serwera.
  const clientAction = window.JarvisUI?.clientActions?.[name];
  if (clientAction) {
    const run = Promise.resolve()
      .then(() => clientAction(params || {}, options || {}))
      .then(() => {
        // Jak przy akcjach z komputera: daje znac nasluchujacym (np. nagrywarce makr).
        window.dispatchEvent(new CustomEvent('jarvis:action-result', { detail: { name, params, result: { ok: true, client: true } } }));
      })
      .catch((err) => toast(err?.message || `Nie udalo sie: ${name}`));
    // Kolejka NIE czeka w nieskonczonosc na akcje po stronie strony: agent ekranu trwa
    // minutami, a akcja kliencka, ktora sama zleca kolejna akcje przez kolejke, czekalaby
    // na nia w nieskonczonosc (zakleszczenie - wtedy nic juz sie nie otwieralo).
    await Promise.race([run, new Promise((res) => setTimeout(res, 8000))]);
    return;
  }
  // "wlacz-edith"/"wlacz-jarvis" sa czysto klienckie (przelaczaja widok),
  // nie maja odpowiednika w desktop/actions.js - obsluzone od razu, bez
  // wysylania do aplikacji desktopowej/mobilnej.
  //
  // KLUCZOWE: samo pokazanie panelu Edith NIE wystarczy - jesli trwa
  // rozmowa glosowa z Jarvisem (albo cokolwiek pozniej ja wznowi, patrz
  // wakeword w liveStart), uzytkownik dalej slyszy/rozmawia z Jarvisem
  // mimo czerwonego ekranu. To byl powod, dla ktorego "Edith" brzmiala
  // jak Jarvis mowiacy "sir" - panel sie przelaczal, ale glos nie.
  // Trzeba WYLACZYC sesje Jarvisa (i jego checa wznawiania), zanim Edith
  // przejmie rozmowe.
  if (name === 'wlacz-edith') {
    store.wantLive = false;
    liveStop();
    window.Edith?.open();
    return;
  }
  if (name === 'wlacz-jarvis') {
    window.Edith?.close();
    store.wantLive = true;
    liveStart();
    return;
  }
  try {
    if (window.jarvisDesktop) {
      const r = await window.jarvisDesktop.runAction(name, params, options);
      auditAction(name, params, r);
      if (r?.requiresEdithConfirmation) {
        askConfirm(name, params, r.warning || r.reason);
        return;
      }
      if (r?.blocked) {
        toast(`Zablokowane przez E.D.I.T.H.: ${r.edithReason || ''}`);
        return;
      }
      if (!r?.ok) toast(r?.error ? `${name}: ${r.error}` : `Nie udalo sie: ${name}`);
      else window.dispatchEvent(new CustomEvent('jarvis:action-result', { detail: { name, params, result: r } }));
      // Krotkie odczekanie PO kazdej akcji (nie tylko udanej - nawet
      // nieudana proba otwarcia zajela chwile) - zanim kolejka przepusci
      // nastepny krok. To ta sama logika co runRoutineSteps, tylko dla
      // WSZYSTKICH wywolan runDeviceAction, nie tylko zapisanych trybow.
      await new Promise((res) => setTimeout(res, 600));
      return;
    }
    if (isNativeShell() && window.Capacitor.Plugins.DeviceControl) {
      const r = await window.Capacitor.Plugins.DeviceControl.runAction({ name, ...params });
      if (!r?.ok) toast(`Nie udalo sie: ${name}`);
      await new Promise((res) => setTimeout(res, 600));
      return;
    }
    toast('Sterowanie dziala w aplikacji desktopowej lub mobilnej.', 'ok');
  } catch {
    toast(`Nie udalo sie: ${name}`);
  }
}

// Sterowanie wnetrzem aplikacji - wylacznie w apce na Androida, przez
// usluge dostepnosci, ktora uzytkownik musi wlaczyc recznie.
async function runAppAction(action, text) {
  if (!isOwner()) {
    toast('Sterowanie aplikacjami wymaga zalogowania.');
    return;
  }
  if (!isNativeShell() || !window.Capacitor.Plugins.AppControl) {
    toast('Sterowanie aplikacjami dziala tylko w apce na Androida.', 'ok');
    return;
  }
  try {
    const r = await window.Capacitor.Plugins.AppControl.run({ action, text: text || '' });
    if (!r?.ok) toast(`Nie udalo sie wykonac: ${action}${text ? ` "${text}"` : ''}`);
  } catch (err) {
    toast(err.message || 'Usluga dostepnosci jest wylaczona.');
  }
}

// Operacje na plikach wykonuje aplikacja desktopowa (tylko ona ma dostep
// do dysku) i odsyla wynik serwerowi, ktory przekazuje go modelowi.
async function handleFileAction(msg) {
  const reply = (data) => {
    if (liveWs && liveWs.readyState === WebSocket.OPEN) {
      liveWs.send(JSON.stringify({ type: 'response', requestId: msg.requestId, data }));
    }
  };

  if (!isOwner()) return reply({ ok: false, error: 'brak uprawnien' });
  if (!window.jarvisDesktop) {
    return reply({ ok: false, error: 'pliki dzialaja tylko w aplikacji desktopowej na komputerze' });
  }

  try {
    const result = await window.jarvisDesktop.runAction(msg.action, {
      nazwa: msg.nazwa,
      tresc: msg.tresc,
      ...(msg.params || {}),
    });
    if (result?.ok && msg.action === 'zapisz-plik') toast(`Zapisano: ${msg.nazwa}`, 'ok');
    reply(result);
  } catch (err) {
    reply({ ok: false, error: err.message || 'blad zapisu' });
  }
}

// ---------- Transkrypcja rozmowy ----------

// Licznik trzymany osobno, zeby NIE liczyc calej listy przy kazdej
// wiadomosci (feed.querySelectorAll('.said').length na tysiacach wezlow
// w wielogodzinnej rozmowie to powtarzane przejscie po calym DOM - jedno
// z tego, co spowalnia appke az do wrazenia "przestala odpowiadac" po
// dluzszej sesji).
let feedCount = 0;

// Sam feed tez ma twardy sufit - bez niego DOM rosnie bez konca przez
// cala dlugosc rozmowy na zywo (repliki lecą bez przerwy). Usuwamy
// najstarsze wpisy zamiast pozwolic liscie rosnac w nieskonczonosc.
const FEED_MAX = 300;

function pushSaid(who, text) {
  // Pusty string to CELOWE wywolanie z sendTyped - placeholder do wypelnienia
  // strumieniem odpowiedzi. Odsiewamy tylko brak tekstu (null/undefined), nie
  // pusty string - inaczej placeholder nigdy nie powstaje i caly czat pisany
  // wywala sie w momencie pierwszego dopisania fragmentu do (nieistniejacego) node.
  if (text == null) return;
  // Tylko budujemy czat, NIE otwieramy go. Rozmowa na zywo sypie replikami
  // bez przerwy - wymuszanie widoku odbieraloby mozliwosc ogladania rdzenia.

  const feed = $('#talkFeed');
  if (!feed) return;
  const d = el('div', `said ${who === 'me' ? 'me' : 'jv'}`);
  d.appendChild(el('span', 'who', who === 'me' ? 'TY' : 'JARVIS'));
  d.appendChild(document.createTextNode(text));
  feed.appendChild(d);
  feedCount++;
  while (feedCount > FEED_MAX && feed.firstChild) {
    feed.removeChild(feed.firstChild);
    feedCount--;
  }
  const count = $('#sideCount');
  if (count) count.textContent = String(feedCount);
  feed.scrollTop = feed.scrollHeight;
  return d;
}

// ---------- Czat pisany ----------

const IMG_RE = /\[\[IMG:([^\]]+)\]\]/;
// Znacznik modelu 3D z serwera (server/core/jarvis.js: onChunk `[[CAD:id]]`).
// Nigdy nie byl zdefiniowany, a czat pisany (stripActionTags) sie do niego odwolywal.
const CAD_RE = /\[\[CAD:([^\]]+)\]\]/;
const ACT_RE = /\[AKCJA:\s*([^\]]+)\]/g;
const TRYB_RE = /\[TRYB:\s*([^\]]+)\]/g;
// [POLECENIE: komenda] - jedyny "wentyl bezpieczenstwa" dla wszystkiego,
// czego nie ma na liscie nazwanych akcji (patrz prompt w server/core/
// jarvis.js). Serwer celowo zostawia go zywcem w strumieniu - do teraz
// jednak nic po stronie klienta go nie czytalo, wiec caly ten mechanizm
// (a z nim "Jarvis moze zrobic wszystko, Edith to sprawdza") byl martwy:
// tag po prostu wyswietlal sie i byl czytany na glos jako tekst.
const CMD_RE = /\[POLECENIE:\s*([^\]]+)\]/g;

const PROP_RE = /\[PROPOZYCJA:\s*([^\]]+)\]/g;
function stripActionTags(text) {
  return text.replace(PROP_RE, '').replace(ACT_RE, '').replace(TRYB_RE, '').replace(CMD_RE, '').replace(IMG_RE, '').replace(CAD_RE, '');
}

// [AKCJA: nazwa] sam w sobie nie moze niczego przekazac - np.
// "otworz-aplikacje" bez nazwy programu konczy sie bledem "Nie podano
// nazwy aplikacji", bo runAction dostaje puste parametry. Parametr
// dolaczamy po "|" - [AKCJA: otworz-aplikacje | notepad] - i tu
// tlumaczymy go na ksztalt, jakiego oczekuje kazda konkretna akcja
// (patrz desktop/actions.js). Patrz tez prompt w server/core/jarvis.js,
// ktory uczy model dokladnie tej skladni.
function paramsForAction(name, raw) {
  if (!raw) return undefined;
  if (name === 'otworz-aplikacje' || name === 'zamknij-proces') return { nazwa: raw };
  if (name === 'przelacz-okno') return { tytul: raw };
  if (name === 'pisz-tekst') return { tekst: raw };
  if (name === 'kliknij-na-ekranie') {
    const [x, y] = raw.split(',').map((n) => Number(n.trim()));
    return { x, y };
  }
  if (name === 'wczytaj-plik-pc') return { sciezka: raw };
  if (name === 'wykonaj-na-ekranie') return { cel: raw };
  if (name === 'nie-przeszkadzac') return { minuty: raw };
  if (name === 'stoper') return { akcja: raw };
  if (name === 'dom') return { polecenie: raw };
  if (name === 'warsztat-plan') return { temat: raw };
  if (name === 'studio-projekt' || name === 'studio-replika') return { opis: raw };
  if (name === 'studio-edytuj') return { polecenie: raw };
  if (name === 'studio-dopracuj') return { grupa: raw };
  if (name === 'studio-steruj') return { akcja: raw };
  if (name === 'graf-wiedzy-pokaz') return { temat: raw };
  if (name === 'schowek-ai') return { operacja: raw };
  if (name === 'graj') return { zapytanie: raw };
  if (name === 'otworz-strone') return { adres: raw };
  if (name === 'ekran-na-zywo') return { wlacz: !/^(wylacz|stop|off|nie|0)/i.test(deaccent(String(raw || 'wlacz'))) };
  if (name === 'skanuj-kamera') return { cel: raw || 'auto' };
  if (name === 'przepis') return { nazwa: raw };
  if (name === 'muzyka') {
    const [polecenie, wartosc] = String(raw || '').trim().split(/\s+/);
    return { polecenie, wartosc };
  }
  if (name === 'minutnik') {
    const [m, ...rest] = String(raw || '').split(';');
    return { minuty: parseFloat(m) || 0, nazwa: rest.join(';').trim() };
  }
  if (name === 'skupienie') return { minuty: raw == null || raw === '' ? 25 : parseFloat(raw) };
  if (name === 'profil') return { nazwa: raw };
  if (name === 'pilot-pc') {
    const [akcja, ...rest] = String(raw || '').split(';');
    return { akcja: (akcja || '').trim(), wartosc: rest.join(';').trim() };
  }
  if (name === 'powiadom-telefon') return { tresc: raw };
  if (name === 'powiadom-gdy-proces') return { nazwa: raw };
  if (name === 'szukaj-plikow') return { zapytanie: raw };
  if (name === 'ukladaj-okno') return { tryb: raw };
  if (name === 'zawies-proces' || name === 'wznow-proces') return { nazwa: raw };
  if (name === 'zadania-dodaj') {
    // "17:00; pt,pn; skan-bezpieczenstwa" albo "08:30; codziennie; polecenie; komenda"
    const [godzina, dni, akcja, ...rest] = raw.split(';').map((s) => s.trim());
    const dayList = !dni || /^codzien/i.test(dni) ? [] : dni.split(',').map((d) => d.trim());
    const parametry = akcja === 'polecenie' ? { tresc: rest.join(';') } : rest[0] ? { nazwa: rest[0] } : {};
    return { godzina, dni: dayList, akcja, nazwa: akcja, parametry };
  }
  if (name === 'zadania-usun') return { nazwa: raw };
  if (name === 'kliknij-element') return { nazwa: raw };
  if (name === 'wpisz-w-element') {
    const i = raw.indexOf('=>');
    return i < 0 ? { tekst: raw } : { nazwa: raw.slice(0, i).trim(), tekst: raw.slice(i + 2).trim() };
  }
  if (name === 'analizuj-ekran') return { pytanie: raw };
  return undefined;
}

async function sendTyped(text) {
  window.SFX?.play('send');
  pushSaid('me', text);
  if (tryConsumeConfirmation(text)) return;
  setCoreState('MYSLE');
  const node = pushSaid('jv', '');
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ message: text, location: store.location, ui: window.JarvisUI?.activity?.recent?.(10) }),
    });
    if (!res.ok) throw new Error(`Blad ${res.status}`);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let full = '';
    const done = new Set();
    for (;;) {
      const { done: fin, value } = await reader.read();
      if (fin) break;
      full += dec.decode(value, { stream: true });
      for (const m of full.matchAll(ACT_RE)) {
        if (!done.has(m[1])) {
          done.add(m[1]);
          const [rawName, rawParam] = m[1].split('|').map((s) => s.trim());
          // Do Edith przelaczamy tylko na wyrazna prosbe - model nie moze sam zrywac rozmowy.
          if (rawName === 'pobudka' && !/pobudk|obud|wstawa|back in black/i.test(deaccent(text))) continue;
          // Kamere wlacza tylko wyrazna prosba uzytkownika, nie sam model.
          if (['holo-kamera', 'gesty-dloni'].includes(rawName) && !/kamer|gest|dlon|holo/i.test(deaccent(text))) continue;
          if (rawName === 'wlacz-edith' && !/e+d+[iyj]+[tcdh]|edit|edyt|ochron|bezpiecz|antywir|wirus|zagro[zż]|skan|raport/i.test(deaccent(text))) continue;
          runDeviceAction(rawName, paramsForAction(rawName, rawParam));
        }
      }
      for (const m of full.matchAll(TRYB_RE)) {
        const key = `tryb:${m[1]}`;
        if (!done.has(key)) {
          done.add(key);
          const [trybName, trybArg] = m[1].split('|').map((s) => s.trim());
          api(`/api/routines/${encodeURIComponent(trybName)}`)
            .then((r) => runRoutineSteps(r.steps, trybArg))
            .catch(() => toast(`Nie znam trybu: ${m[1].trim()}`));
        }
      }
      for (const m of full.matchAll(CMD_RE)) {
        const key = `cmd:${m[1]}`;
        if (!done.has(key)) {
          done.add(key);
          runDeviceAction('polecenie', { tresc: m[1].trim() });
        }
      }
      node.textContent = '';
      node.appendChild(el('span', 'who', 'JARVIS'));
      node.appendChild(document.createTextNode(stripActionTags(full)));
      $('#talkFeed').scrollTop = $('#talkFeed').scrollHeight;
    }
    const cadHit = full.match(CAD_RE);
    if (cadHit && !done.has(cadHit[1])) {
      // Marker pojawia sie raz, ale strumien czytamy kawalkami - bez tego
      // straznika model pobieralby sie przy kazdym kolejnym fragmencie.
      done.add(cadHit[1]);
      api(`/api/cad/${cadHit[1]}`)
        .then((model) => {
          lastDesign = model;
          enterOps('cad');
          drawCadInfo(model);
          mountCadView(model);
        })
        .catch(() => {});
    }

    const img = full.match(IMG_RE);
    if (img) {
      const im = el('img');
      im.src = `/api/image/${img[1]}`;
      im.alt = 'Wygenerowany obraz';
      node.appendChild(im);
    }
    for (const m of full.matchAll(PROP_RE)) {
      const [propText, propAction, propParam] = m[1].split('|').map((s) => s.trim());
      if (propText && propAction) window.JarvisUI?.renderProposal?.(node, propText, propAction, propParam);
    }
    speak(stripActionTags(full).trim());
    if (isOwner()) refreshOwnerPanes();
  } catch (err) {
    node.remove();
    toast(err.message);
  }
  setCoreState('GOTOWY');
}

// ---------- Mowa (czat pisany) ----------

async function speak(text) {
  if (!text) return;
  // Tryb "nie przeszkadzac": zadnego glosu (potwierdzenia E.D.I.T.H. tez nie
  // sa wtedy mowione - sa i tak widoczne na ekranie i na telefonie).
  if (window.JarvisUI?.dnd?.active) return;
  // W trakcie rozmowy na zywo mowi tylko model rozmowy. /api/tts to inny silnik i inny glos,
  // ktory wchodzil zaraz po Jarvisie albo na niego. Dziennik pokazuje, co tak przeszlo.
  if (liveWs && store.live && liveWs.readyState === WebSocket.OPEN) {
    logEvent('glos', `komunikat przez rozmowe: ${String(text).slice(0, 80)}`);
    liveWs.send(JSON.stringify({ type: 'speak', text: String(text).slice(0, 500) }));
    return;
  }
  // Wlasny glos (lokalny serwer mowy) - gdy wlaczony, czyta zamiast /api/tts.
  if (window.JarvisUI?.localSpeak && (await window.JarvisUI.localSpeak(text))) return;
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: localStorage.getItem('jarvis.voice') || undefined }),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    // Efekt "filmowy" (extras/voicefx.js) - gdy wlaczony, gra przez Web Audio z obrobka.
    if (window.JarvisUI?.playVoiceBlob) {
      setCoreState('MOWIE');
      store.audioLevel = 0.7;
      const done = await window.JarvisUI.playVoiceBlob(blob);
      if (done) {
        setCoreState('GOTOWY');
        return;
      }
    }
    const audio = new Audio(URL.createObjectURL(blob));
    setCoreState('MOWIE');
    audio.onplay = () => { store.audioLevel = 0.7; };
    audio.ontimeupdate = () => { store.audioLevel = Math.max(store.audioLevel, 0.5); };
    audio.onended = () => setCoreState('GOTOWY');
    await audio.play().catch(() => {});
  } catch {
    /* mowa jest dodatkiem - cisza nie blokuje rozmowy */
  }
}

// ---------- Kanal telemetryczny (magistrala zdarzen -> HUD) ----------
//
// Jedno polaczenie na cala sesje. Kazdy modul dzialajacy w tle (obrona,
// spotkania, IoT, wizja) melduje sie tu tym samym kanalem, wiec dziennik
// zdarzen i stan systemu sa zawsze zgodne z tym, co naprawde robi serwer.
//
// Zrywa sie regularnie (usypianie karty, zmiana sieci), wiec wpiete jest
// wznawianie z narastajaca przerwa - bez tego HUD po nocy pokazywalby
// zamrozony stan sprzed zerwania.

let hudWs = null;
let hudRetry = 0;
let hudTimer = null;

const HUD_LEVEL_KIND = { alert: 'bad', warn: 'bad', ok: 'ok', info: 'info', debug: 'info' };

function hudUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/hud?token=${encodeURIComponent(store.token || '')}`;
}

// Tozsamosc TEGO urzadzenia w rejestrze cross-device (server/devices.js).
// Trzymana w localStorage, nie w store (ktory zeruje sie przy wylogowaniu) -
// to samo urzadzenie ma zostac rozpoznawalne nawet po ponownym zalogowaniu.
function deviceIdentity() {
  let id = localStorage.getItem('jarvis_device_id');
  if (!id) {
    id = `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem('jarvis_device_id', id);
  }
  const deviceType = window.jarvisDesktop ? 'desktop' : isNativeShell() ? 'phone' : 'web';
  const name = deviceType === 'desktop' ? 'Komputer' : deviceType === 'phone' ? 'Telefon' : 'Przegladarka';
  return { deviceId: id, deviceType, name };
}

// Wiadomosc przekazana z innego urzadzenia przez /api/devices/:id/relay albo
// device.relay - jedyna, konkretna rzecz jaka na razie umie zrobic, to
// wykonac akcje z tego samego, zamknietego slownika co [AKCJA: ...] w
// czacie (runDeviceAction) - zadnej dowolnej komendy.
function handleDeviceRelay(payload) {
  if (payload?.type === 'run-action' && payload.action) {
    runDeviceAction(payload.action);
  }
}

// Stan systemu maluje caly interfejs: przy 'threat' motyw robi sie
// alarmowy, przy 'design' chlodny. Trzymamy go na <body>, zeby arkusz
// stylow mogl przestawic zmienne kolorow w jednym miejscu.
function applyPosture(posture) {
  if (!posture) return;
  const prev = store.posture?.level;
  store.posture = posture;
  document.body.dataset.posture = posture.level;
  if (prev && prev !== posture.level) {
    logEvent('rdzen', `stan systemu: ${posture.level}${posture.reason ? ` - ${posture.reason}` : ''}`,
      posture.level === 'threat' ? 'bad' : 'info');
    if (posture.level === 'threat') window.SFX?.play('err');
  }
  const badge = $('#headStatus');
  if (badge && posture.reason) badge.textContent = String(posture.reason).toLowerCase();
}

function handleHudEvent(event) {
  logEvent(event.source, event.message, HUD_LEVEL_KIND[event.level] || 'info');
  if (event.data?.posture) applyPosture(event.data.posture);
  if (event.level === 'alert') toast(event.message, 'bad');
  else if (event.level === 'warn') toast(event.message, 'bad');
  // Zdarzenia oznaczone jako 'speak' Jarvis czyta na glos - tak dziala
  // meldunek o zneutralizowanym zagrozeniu czy gotowym modelu.
  if (event.speak) speak(event.message);
  // Panele, ktore zywia sie zdarzeniami, dostaja je bezposrednio.
  for (const fn of HUD_HOOKS) {
    try {
      fn(event);
    } catch (err) {
      console.error('hud hook', err);
    }
  }
}

// Moduly interfejsu rejestruja tu swoje reakcje na zdarzenia z serwera.
const HUD_HOOKS = new Set();
function onHudEvent(fn) {
  HUD_HOOKS.add(fn);
  return () => HUD_HOOKS.delete(fn);
}

// Panel Perymetru odswieza sie NATYCHMIAST na zdarzenie z magistrali,
// zamiast czekac na kolejne reczne otwarcie zakladki - to wlasnie po to
// jest kanal HUD, nie tylko do dziennika.
onHudEvent((event) => {
  if (event.source === 'perimeter') loadPerimeter();
  if (event.source === 'telemetry') loadMachines();
  if (event.source === 'sentinel') loadSentinel();
});

function hudConnect() {
  if (!isOwner() || !store.token) return;
  if (hudWs && (hudWs.readyState === WebSocket.OPEN || hudWs.readyState === WebSocket.CONNECTING)) return;
  clearTimeout(hudTimer);

  let ws;
  try {
    ws = new WebSocket(hudUrl());
  } catch {
    hudReconnect();
    return;
  }
  hudWs = ws;

  ws.addEventListener('open', () => {
    hudRetry = 0;
    logEvent('telemetria', 'kanal zdarzen otwarty', 'ok');
    ws.send(JSON.stringify({ type: 'device.hello', ...deviceIdentity() }));
  });

  ws.addEventListener('message', (e) => {
    let msg = null;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.type === 'hello') {
      applyPosture(msg.posture);
      // Historia przychodzi od najstarszego; dziennik trzyma najnowsze na
      // gorze, wiec wchodzi w tej samej kolejnosci co na zywo.
      (msg.events || []).forEach(handleHudEvent);
    } else if (msg.type === 'event') {
      handleHudEvent(msg.event);
    } else if (msg.type === 'device.message') {
      handleDeviceRelay(msg.payload);
    }
  });

  ws.addEventListener('close', (e) => {
    hudWs = null;
    // 4003 = serwer odmowil (gosc albo wygasly token). Ponawianie nic tu
    // nie da, wiec nie zasmiecamy dziennika co kilka sekund.
    if (e.code === 4003) return;
    hudReconnect();
  });

  ws.addEventListener('error', () => {
    try {
      ws.close();
    } catch {
      /* zamknie sie samo */
    }
  });
}

function hudReconnect() {
  if (!isOwner()) return;
  hudRetry = Math.min(hudRetry + 1, 6);
  const delay = Math.min(30000, 1000 * 2 ** (hudRetry - 1));
  clearTimeout(hudTimer);
  hudTimer = setTimeout(hudConnect, delay);
}

function hudDisconnect() {
  clearTimeout(hudTimer);
  hudRetry = 0;
  if (hudWs) {
    try {
      hudWs.close();
    } catch {
      /* i tak porzucamy */
    }
    hudWs = null;
  }
}

// ---------- Rozmowa na zywo ----------

let liveWs = null;
let micStream = null;
let micNode = null;
let micCtx = null;
let outCtx = null;
let outAt = 0;
let outSources = [];

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const p = new URLSearchParams();
  if (store.location) {
    p.set('lat', store.location.lat);
    p.set('lon', store.location.lon);
  }
  if (store.token) p.set('token', store.token);
  // Brak wpisu w localStorage = "bez zdania", serwer decyduje sam z .env.
  // Wpis jest tylko wtedy, gdy uzytkownik SWIADOMIE przelaczyl w Ustawieniach.
  const clonePref = localStorage.getItem('jarvis.liveClone');
  if (clonePref != null) p.set('wantClone', clonePref);
  const voicePref = localStorage.getItem('jarvis.voice');
  if (voicePref) p.set('voice', voicePref);
  // Wlasny glos z lokalnego serwera mowy (extras/localvoice.js) - serwer przysyla wtedy tekst.
  if (window.JarvisUI?.localVoiceLive?.()) p.set('localVoice', '1');
  const qs = p.toString();
  return `${proto}//${location.host}/ws/voice${qs ? `?${qs}` : ''}`;
}

function to16k(f32, rate) {
  if (rate === 16000) return f32;
  const ratio = rate / 16000;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const src = i * ratio;
    const lo = Math.floor(src);
    const hi = Math.min(lo + 1, f32.length - 1);
    out[i] = f32[lo] * (1 - (src - lo)) + f32[hi] * (src - lo);
  }
  return out;
}

function toPCM16(f32) {
  const buf = new ArrayBuffer(f32.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

function bufToB64(buf) {
  let bin = '';
  const bytes = new Uint8Array(buf);
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function stopOut() {
  outSources.forEach((s) => {
    try {
      s.stop();
    } catch {
      /* juz zatrzymane */
    }
  });
  outSources = [];
  if (outCtx) outAt = outCtx.currentTime;
  // Odcina tez wszystko, co bylo w drodze do sklonowanego glosu (patrz
  // playEncodedChunk) - inaczej fragment zdania mogl doleciec z opoznieniem
  // i zabrzmiec juz PO tym, jak uzytkownik przerwal Jarvisa.
  resetEncodedQueue();
}

// Kolejka odtwarzania planuje kazdy kawalek TUZ PO poprzednim (outAt), co
// przy plynnym strumieniu daje gladkie audio bez szczelin. Problem: gdy
// przegladarka usypia AudioContext w tle (zmiana karty, ekran wygaszony na
// telefonie), jego zegar (currentTime) ZAMRAZA SIE, a kolejne wiadomosci
// z serwera i tak przychodza i doklejaja sie do outAt. Po wznowieniu
// kontekstu okazuje sie, ze zaplanowalismy dzwiek na czas, ktory juz dawno
// minal wzgledem odswiezonego zegara - i to slychac jako "zacinanie sie" /
// cisze, bo Web Audio API po prostu nie odgrywa zrodel zaplanowanych w
// przeszlosci, tylko je cicho pomija.
//
// Naprawa w dwoch czesciach: (1) upewniamy sie, ze kontekst NAPRAWDE dziala
// TUZ PRZED zaplanowaniem dzwieku, zamiast polegac wylacznie na cyklicznym
// sprawdzaniu co kilka sekund; (2) jesli okaze sie, ze zegar kontekstu
// realnie zdazyl "uciec do przodu" wzgledem naszego planu (bo staly przez
// dluzszy czas), zaczynamy planowanie od nowa od biezacego czasu zamiast
// probowac odtworzyc caly zalegly zapas na raz.
// Fragmenty mowy docieraja od Gemini do serwera i od serwera do
// przegladarki z pewnym jitterem (nierowne odstepy, nie stala predkosc) -
// dotychczasowy plan doklejal kazdy kawalek TUZ PO poprzednim, wiec
// najmniejsza chwila opoznienia miedzy kawalkami slychac jako urwanie/
// zacięcie w polowie zdania. To osobny problem od zamrozonego zegara
// kontekstu w tle (patrz komentarz przy stopOut) - dzieje sie tez na
// pierwszym planie, w trakcie normalnego sluchania. Naprawa: gdy plan
// "dogania" biezacy czas (bufor sie wyczerpal), zaczynamy od nowa z
// niewielkim zapasem do przodu, zamiast dokladnie od teraz - dajemy w ten
// sposob kolejnemu kawalkowi margines na spoznienie, zanim usluchacz to
// uslyszy jako cisze.
const OUT_LOOKAHEAD_S = 0.12;

async function ensureOutRunning() {
  if (!outCtx) return false;
  if (outCtx.state === 'suspended') {
    try {
      await outCtx.resume();
    } catch {
      return false;
    }
  }
  if (!outCtx || outCtx.state !== 'running') return false;
  // Zegar kontekstu wyprzedzil nasz plan o wiecej, niz moglaby to
  // wytlumaczyc zwykla, plynna gra do przodu (kilka ms) - to znak, ze
  // kontekst byl zamrozony (albo bufor po prostu wysechl), a "plan" jest
  // z przeszlosci lub tuz na styk. Zaczynamy od nowa, z zapasem.
  if (outAt < outCtx.currentTime) outAt = outCtx.currentTime + OUT_LOOKAHEAD_S;
  return true;
}

async function playChunk(buf) {
  if (!(await ensureOutRunning())) return;
  const i16 = new Int16Array(buf);
  const f32 = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  const ab = outCtx.createBuffer(1, f32.length, 24000);
  ab.copyToChannel(f32, 0);
  const src = outCtx.createBufferSource();
  src.buffer = ab;
  src.connect(window.JarvisUI?.voiceFx?.(outCtx) || outCtx.destination);
  const at = Math.max(outCtx.currentTime, outAt);
  src.start(at);
  outAt = at + ab.duration;
  outSources.push(src);
  src.onended = () => {
    outSources = outSources.filter((s) => s !== src);
  };
  store.audioLevel = 0.75;
}

// ---------- Odtwarzanie skonczonych fragmentow (klon glosu na zywo) ----------
//
// Tryb natywny przesyla surowy PCM 24kHz i playChunk() zaklada ten format
// na sztywno. Sklonowany glos przychodzi jako calkowicie zakodowany plik
// (WAV/MP3, cokolwiek zwrocil tts.js), wiec dekodujemy go Web Audio API
// zamiast zgadywac format probek.
let encodedQueue = Promise.resolve();
let encodedGen = 0;

function resetEncodedQueue() {
  encodedGen++;
  encodedQueue = Promise.resolve();
}

function playEncodedChunk(base64, mimeType) {
  if (!outCtx) return;
  const gen = encodedGen;
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  // decodeAudioData jest asynchroniczny i rozne kawalki moga skonczyc sie
  // dekodowac w innej kolejnosci, niz przyszly - a zdania musza zabrzmiec
  // w kolejnosci wypowiedzi. Lancuch obietnic wymusza kolejnosc odtwarzania
  // niezaleznie od tego, ktory dekoduje sie szybciej.
  encodedQueue = encodedQueue.then(async () => {
    if (gen !== encodedGen || !outCtx) return; // przerwane w miedzyczasie
    let audioBuffer;
    try {
      audioBuffer = await outCtx.decodeAudioData(bytes.buffer.slice(0));
    } catch (err) {
      console.error('Nie udalo sie zdekodowac fragmentu mowy:', mimeType, err);
      return;
    }
    if (gen !== encodedGen || !outCtx) return;
    if (!(await ensureOutRunning()) || gen !== encodedGen) return;
    const src = outCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(window.JarvisUI?.voiceFx?.(outCtx) || outCtx.destination);
    const at = Math.max(outCtx.currentTime, outAt);
    src.start(at);
    outAt = at + audioBuffer.duration;
    outSources.push(src);
    src.onended = () => {
      outSources = outSources.filter((s) => s !== src);
    };
    store.audioLevel = 0.75;
  });
}

// Pojedyncza bramka chroniaca przed tym, zeby cokolwiek (slowo budzace,
// auto-polaczenie po zerwaniu sieci, powrot z logowania) wskoczylo Jarvisem
// w rozmowe, podczas gdy uzytkownik rozmawia z E.D.I.T.H. - bez tego panel
// Edith byl tylko oprawa, a glos i tak nalezal do Jarvisa.
function edithOpen() {
  const el = $('#edith');
  return Boolean(el && !el.hidden);
}

async function liveStart() {
  if (edithOpen()) return;
  if (store.locked) {
    afterUnlockLive();
    return;
  }
  wakeStop();
  store.live = true;
  window.jarvisDesktop?.setLiveState?.(true);
  $('#micBtn')?.classList.add('on');
  const ml = $('#micLabel');
  if (ml) ml.textContent = 'SLUCHAM';
  setCoreState('LACZE');

  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  } catch {
    // Odmowa mikrofonu to nie usterka polaczenia - ponawianie nic nie da,
    // dopoki uzytkownik nie zmieni zgody. Konczymy uczciwie i mowimy jak
    // wrocic, skoro nie ma juz przycisku startu.
    store.wantLive = false;
    store.live = false;
    window.jarvisDesktop?.setLiveState?.(false);
    $('#micBtn')?.classList.remove('on');
  const ml2 = $('#micLabel');
  if (ml2) ml2.textContent = 'NASLUCH';
    setCoreState('BRAK MIKROFONU');
    toast('Brak dostepu do mikrofonu. Przyznaj zgode i kliknij rdzen.');
    wakeStart();
    return;
  }

  // Dopiero tutaj mikrofon naprawde dziala - przy odmowie zgody wyzej
  // wychodzimy, wiec dzwiek nie zagra "na pusto".
  window.SFX?.play('micOn');

  outCtx = new (window.AudioContext || window.webkitAudioContext)();
  outAt = 0;
  liveWs = new WebSocket(wsUrl());
  liveWs.binaryType = 'arraybuffer';

  liveWs.onopen = async () => {
    micCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = micCtx.createMediaStreamSource(micStream);
    const onFrame = (f32) => {
      if (!store.live || liveWs.readyState !== WebSocket.OPEN) return;
      liveWs.send(toPCM16(to16k(f32, micCtx.sampleRate)));
      store.audioLevel = Math.max(store.audioLevel, 0.28);
    };
    try {
      await micCtx.audioWorklet.addModule('/live-audio-processor.js');
      micNode = new AudioWorkletNode(micCtx, 'live-audio-processor');
      micNode.port.onmessage = (e) => onFrame(e.data);
      src.connect(micNode);
    } catch {
      micNode = micCtx.createScriptProcessor(4096, 1, 1);
      const g = micCtx.createGain();
      g.gain.value = 0;
      src.connect(micNode);
      micNode.connect(g);
      g.connect(micCtx.destination);
      micNode.onaudioprocess = (e) => onFrame(e.inputBuffer.getChannelData(0));
    }
  };

  liveWs.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      playChunk(ev.data);
      setCoreState('MOWIE');
      return;
    }
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.type === 'ready') {
      relinkTries = 0; // udalo sie polaczyc - zerujemy opoznienie ponowien
      setCoreState('SLUCHAM');
      if (m.model) logEvent('glos', `rozmowa na zywo: model ${m.model}, glos ${m.voice || 'wlasny'}`);
      if (m.clonedVoice) logEvent('glos', 'rozmowa na zywo: sklonowany glos aktywny', 'ok');
    }
    else if (m.type === 'ttsChunk') {
      playEncodedChunk(m.data, m.mimeType);
      setCoreState('MOWIE');
    }
    else if (m.type === 'interrupted') {
      stopOut();
      window.JarvisUI?.localSayStop?.();
    } else if (m.type === 'say') {
      window.JarvisUI?.localSay?.(m.text);
      setCoreState('MOWIE');
    }
    else if (m.type === 'turnComplete') {
      if (m.userText) pushSaid('me', m.userText);
      if (m.assistantText) pushSaid('jv', m.assistantText);
      if (isOwner()) refreshOwnerPanes();
      if (store.live) setCoreState('SLUCHAM');
    } else if (m.type === 'showImage') {
      // Jarvis wygenerowal obraz glosem - pokazujemy go w rozmowie.
      const d = pushSaid('jv', ' ');
      const im = el('img');
      im.src = '/api/image/' + m.id;
      d.appendChild(im);
    } else if (m.type === 'showDesign') {
      // Jarvis zaprojektowal cos glosem - pobieramy gotowy model i
      // otwieramy modul, zeby uzytkownik zobaczyl to, o czym slyszy.
      api(`/api/cad/${m.id}`)
        .then((model) => {
          lastDesign = model;
          enterOps('cad');
          drawCadInfo(model);
          mountCadView(model);
          logEvent('cad', `model ${model.id} z polecenia glosowego`);
        })
        .catch(() => {});
    } else if (m.type === 'startCamera') camOn();
    else if (m.type === 'stopCamera') camOff();
    else if (m.type === 'showSearch') showSearch(m.query, m.results || []);
    else if (m.type === 'deviceAction') {
      // Z glosu: najpierw pokazujemy, co zrozumielismy, i dajemy chwile na anulowanie.
      const gate = window.JarvisUI?.voiceGate;
      (gate ? gate(m.action, m.params) : Promise.resolve(true)).then((ok) => ok && runDeviceAction(m.action, m.params));
    } else if (m.type === 'heard') window.JarvisUI?.heard?.(m.text);
    else if (m.type === 'dnd') window.dispatchEvent(new Event('jarvis:dnd'));
    else if (m.type === 'appAction') runAppAction(m.action, m.text);
    else if (m.type === 'runRoutine') runRoutineSteps(m.steps, m.arg);
    else if (m.type === 'fileAction') handleFileAction(m);
    else if (m.type === 'error') {
      toast(`Rozmowa: ${m.message}`);
      liveStop();
      relinkSoon();
    } else if (m.type === 'closed') {
      liveStop();
      relinkSoon();
    }
  };

  liveWs.onerror = () => {
    // Bez halasu - onclose i tak zaraz zadziala i wznowi polaczenie.
  };
  liveWs.onclose = () => {
    if (store.live) liveStop();
    relinkSoon();
  };
}

function liveStop() {
  if (store.live) window.SFX?.play('micOff');
  store.live = false;
  window.jarvisDesktop?.setLiveState?.(false);
  $('#micBtn')?.classList.remove('on');
  const ml2 = $('#micLabel');
  if (ml2) ml2.textContent = 'NASLUCH';
  stopOut();
  camOff();
  if (micNode) {
    micNode.disconnect();
    micNode.onaudioprocess = null;
    if (micNode.port) micNode.port.onmessage = null;
    micNode = null;
  }
  if (micCtx) {
    micCtx.close().catch(() => {});
    micCtx = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  if (outCtx) {
    outCtx.close().catch(() => {});
    outCtx = null;
  }
  if (liveWs) {
    if (liveWs.readyState === WebSocket.OPEN) liveWs.send(JSON.stringify({ type: 'end' }));
    liveWs.close();
    liveWs = null;
  }
  setCoreState('GOTOWY');
  wakeStart();
}

// Rozmowa startuje sama i ma sie NIE konczyc. store.wantLive to intencja
// uzytkownika (wyciszyl czy nie) - oddzielona od stanu polaczenia, ktore
// moze paść z przyczyn sieciowych. Dopoki intencja trwa, wracamy.
function liveToggle() {
  if (store.live) {
    store.wantLive = false;
    liveStop();
    toast('Wyciszony. Kliknij rdzen, zeby wrocic.', 'ok');
  } else {
    store.wantLive = true;
    liveStart();
  }
}

let relinkTimer = null;
let relinkTries = 0;

// Wywolywane, gdy polaczenie padlo, a uzytkownik NIE wyciszyl rozmowy.
function relinkSoon() {
  if (!store.wantLive || relinkTimer) return;
  relinkTries++;
  // Rosnace opoznienie do 30 s i BEZ limitu prob: asystent ma byc ciagle
  // dostepny, wiec po powrocie sieci ma wrocic sam, nawet po dluzszej
  // przerwie. 30 s to kompromis miedzy tym a zuzyciem baterii.
  const delay = Math.min(1000 * relinkTries, 30000);
  setCoreState('WZNAWIAM');
  relinkTimer = setTimeout(async () => {
    relinkTimer = null;
    if (!store.wantLive || store.live) return;
    await liveStart();
  }, delay);
}

// ---------- Slowo budzace ----------

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let wakeRec = null;

// Nasluch slowa "Jarvis" w PRZEGLADARCE jest domyslnie wylaczony, bo
// Web Speech API to mechanizm Google i przegladarka gra przy kazdym jego
// starcie wlasny sygnal, ktorego NIE DA SIE wyciszyc z poziomu strony.
// A restartuje sie co 400 ms, wiec te piknieciа wracaly bez konca.
//
// Nic realnie nie tracimy: rozmowa startuje sama przy wejsciu, a recznie
// wznawia sie klinieciem w rdzen. Aplikacja desktopowa i Android maja
// wlasny nasluch (wakeword.ps1 / plugin) - bez dzwiekow Google - i tych
// dwoch ponizsza flaga nie dotyczy.
// Chcesz wrocic do nasluchu w przegladarce: localStorage.setItem('jarvis.wake','on')
let wakeOn =
  Boolean(SR) &&
  !window.jarvisDesktop &&
  !isNativeShell() &&
  localStorage.getItem('jarvis.wake') === 'on';
let wakeTimer = null;
const WAKE_RE = /\b(d?zarwis|jarwis|jarvis)\b/;

function deaccent(s) {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

function wakeStop() {
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  if (wakeRec) {
    const r = wakeRec;
    wakeRec = null;
    r.onend = r.onerror = r.onresult = null;
    try {
      r.stop();
    } catch {
      /* juz zatrzymane */
    }
  }
  if (isNativeShell() && window.Capacitor.Plugins.WakeWord) {
    window.Capacitor.Plugins.WakeWord.stop().catch(() => {});
  }
}

function wakeStart() {
  if (store.live) return;
  if (isNativeShell() && window.Capacitor.Plugins.WakeWord) {
    window.Capacitor.Plugins.WakeWord.start().catch(() => {});
    return;
  }
  if (!wakeOn || wakeRec) return;

  const r = new SR();
  wakeRec = r;
  r.lang = 'pl-PL';
  r.continuous = true;
  r.interimResults = false;
  r.onresult = (e) => {
    const last = e.results[e.results.length - 1];
    if (last?.[0] && WAKE_RE.test(deaccent(last[0].transcript || ''))) liveStart();
  };
  r.onerror = (e) => {
    if (['network', 'not-allowed', 'service-not-allowed'].includes(e.error)) wakeOn = false;
  };
  r.onend = () => {
    if (wakeRec === r) wakeRec = null;
    if (wakeOn && !store.live) wakeTimer = setTimeout(wakeStart, 400);
  };
  try {
    r.start();
  } catch {
    wakeRec = null;
  }
}

// ---------- Logowanie ----------

function applyRole(role) {
  const changed = store.role !== role;
  store.role = role;
  if (role === 'owner') {
    // Modul wlasciciela zamkniety przy poprzednim wylogowaniu wraca, jesli
    // byl na scenie, gdy zniknal - ta sama zasada co przy zwyklym starcie.
    try {
      const pre = localStorage.getItem(PRELOGOUT_KEY);
      if (pre && moduleById(pre)?.owner) {
        localStorage.removeItem(PRELOGOUT_KEY);
        openWindow(pre);
      }
    } catch {
      /* localStorage moze byc niedostepny */
    }
    refreshOwnerPanes();
    hudConnect();
  } else {
    dropOwnerModules();
    hudDisconnect();
  }
  syncDock();
  refreshHeadStats();
  if (changed) logEvent('auth', role === 'owner' ? 'zalogowano wlasciciela' : 'tryb goscia');
}

// Prawdziwe liczby, nie ozdobniki: rola, ile Jarvis o Tobie pamieta i ile
// zadan czeka. Nic tu nie jest generowane losowo.
function refreshHeadStats() {
  const box = $('#headStats');
  if (!box) return;
  const stats = [
    [store.role === 'owner' ? (store.user || 'WLASCICIEL').toUpperCase() : 'GOSC', 'KONTO'],
    [String(store.factCount ?? '--'), 'PAMIEC'],
    [String(store.todoCount ?? '--'), 'ZADANIA'],
  ];
  box.innerHTML = '';
  stats.forEach(([value, label]) => {
    const d = el('div', 'head-stat');
    d.append(el('b', null, value), el('span', null, label));
    box.appendChild(d);
  });
}

function showAuth() {
  $('#authVeil').hidden = false;
  $('#authError').hidden = true;
  $('#authPassword').value = '';
  setTimeout(() => $('#authPassword').focus(), 60);
}

async function doLogin(password, user) {
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, user }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Blad logowania');
    store.user = (user || '').trim();
    localStorage.setItem('jarvis.token', data.token);
    if (data.session) setSession(data.session);
    else store.token = data.token;
    if (store.user) localStorage.setItem('jarvis.user', store.user);
    applyRole('owner');
    $('#authVeil').hidden = true;
    toast('Zalogowano. Witam ponownie, sir.', 'ok');
    store.wantLive = true;
    liveStart();
  } catch (err) {
    const e = $('#authError');
    e.textContent = err.message;
    e.hidden = false;
  }
}

function doLogout() {
  store.token = null;
  localStorage.removeItem('jarvis.token');
  try {
    sessionStorage.removeItem('jarvis.session');
  } catch {
    /* brak */
  }
  applyRole('guest');
  toast('Wylogowano - tryb goscia.', 'ok');
}

// ---------- Blokada: twarz albo haslo przy kazdym wejsciu ----------

let unlocking = null;
let sessionTimer = null;
function setSession(session) {
  store.token = session;
  try {
    sessionStorage.setItem('jarvis.session', session);
  } catch {
    /* tryb prywatny */
  }
  // Sesja wygasa po dobie: wtedy blokada wraca (ale nie w srodku rozmowy).
  clearTimeout(sessionTimer);
  const exp = Number(String(session).split('.')[1]);
  if (exp) sessionTimer = setTimeout(() => lockNow('wygasla sesja'), Math.max(60000, exp - Date.now() - 60000));
}

/** Pokazuje bramke (twarz/haslo) i czeka na odblokowanie. Jedna bramka naraz. */
function unlockApp() {
  if (unlocking) return unlocking;
  store.locked = true;
  unlocking = (async () => {
    try {
      const r = await window.JarvisFaceLock.gate({ lock: window.__health?.lock || { required: true }, user: store.user });
      if (r?.device) localStorage.setItem('jarvis.token', r.device);
      setSession(r.session);
      store.locked = false;
      applyRole('owner');
      // Stan blokady do nastepnego wejscia (np. twarz wlasnie zarejestrowana).
      fetch('/api/lock/status', { headers: authHeaders() })
        .then((x) => x.json())
        .then((l) => window.__health && (window.__health.lock = l))
        .catch(() => {});
      return true;
    } finally {
      unlocking = null;
    }
  })();
  return unlocking;
}

/** Ponowna blokada (powrot do aplikacji po dluzszej przerwie, koniec sesji). */
function lockNow(reason) {
  if (!window.__health?.lock?.required || !window.JarvisFaceLock || store.locked) return;
  if (store.live) {
    // W trakcie rozmowy nie przerywamy - blokada przy najblizszej okazji.
    setTimeout(() => lockNow(reason), 60000);
    return;
  }
  try {
    sessionStorage.removeItem('jarvis.session');
  } catch {
    /* brak */
  }
  store.token = localStorage.getItem('jarvis.token');
  unlockApp();
}

// Wejscie do aplikacji po co najmniej 5 minutach w tle (okno schowane, telefon w kieszeni) = nowe wejscie.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 5 * 60000 && store.role === 'owner') lockNow('powrot');
});

// ---------- Sekwencja startowa ----------

// Ekran startowy w stylu hologramu: siatka-podloga, czastki unoszace sie w gore, rdzen z obracajacymi
// sie pierscieniami i druciana bryla. Pasek i lista pokazuja PRAWDZIWY postep startu (patrz boot()).
function bootVisual(cv) {
  const ctx = cv.getContext('2d');
  const still = localStorage.getItem('jarvis.motion') === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0;
  let H = 0;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = cv.clientWidth || innerWidth;
    H = cv.clientHeight || innerHeight;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize);
  const parts = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), s: 0.03 + Math.random() * 0.09 }));
  const PHI = (1 + Math.sqrt(5)) / 2;
  const V = [[-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0], [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI], [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1]];
  const E = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (Math.abs(Math.hypot(V[i][0] - V[j][0], V[i][1] - V[j][1], V[i][2] - V[j][2]) - 2) < 0.01) E.push([i, j]);
  const col = (a) => `rgba(51,224,255,${a})`;
  const t0 = performance.now();
  let last = t0;

  const draw = (now) => {
    const bootEl = $('#boot');
    if (!bootEl) {
      window.removeEventListener('resize', resize);
      return;
    }
    if (!still) requestAnimationFrame(draw);
    const dt = Math.min(0.1, (now - last) / 1000) || 0.016;
    last = now;
    const t = (now - t0) / 1000;
    const prog = store.bootProgress || 0;
    ctx.clearRect(0, 0, W, H);

    // podloga w perspektywie
    const hor = H * 0.62;
    const glow = ctx.createLinearGradient(0, hor - H * 0.3, 0, hor);
    glow.addColorStop(0, col(0));
    glow.addColorStop(1, col(0.1));
    ctx.fillStyle = glow;
    ctx.fillRect(0, hor - H * 0.3, W, H * 0.3);
    ctx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const k = (i + ((t * 0.5) % 1)) / 16;
      const y = hor + Math.pow(k, 2.2) * (H - hor);
      ctx.strokeStyle = col(0.04 + k * 0.2);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    for (let i = -14; i <= 14; i++) {
      ctx.strokeStyle = col(i % 7 === 0 ? 0.22 : 0.09);
      ctx.beginPath();
      ctx.moveTo(W / 2 + i * W * 0.012, hor);
      ctx.lineTo(W / 2 + i * W * 0.2, H);
      ctx.stroke();
    }

    // czastki: antygrawitacja
    parts.forEach((p) => {
      p.y -= p.s * dt;
      if (p.y < -0.02) {
        p.y = 1.02;
        p.x = Math.random();
      }
      ctx.fillStyle = col(0.15 + p.z * 0.55);
      const r = 0.6 + p.z * 1.5;
      ctx.fillRect(p.x * W + Math.sin(t * 0.7 + p.z * 20) * 7, p.y * H, r, r);
    });

    // rdzen
    const cx = W / 2;
    const cy = H * 0.36;
    const R = Math.min(W, H) * 0.17;
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.9);
    halo.addColorStop(0, col(0.3 + prog * 0.2));
    halo.addColorStop(0.45, col(0.08));
    halo.addColorStop(1, col(0));
    ctx.fillStyle = halo;
    ctx.fillRect(cx - R * 2, cy - R * 2, R * 4, R * 4);

    const arc = (r, a0, len, w, alpha) => {
      ctx.strokeStyle = col(alpha);
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.arc(cx, cy, r, a0, a0 + len);
      ctx.stroke();
    };
    ctx.lineCap = 'round';
    arc(R, 0, Math.PI * 2, 1, 0.22);
    arc(R, -Math.PI / 2, Math.PI * 2 * prog, 3, 0.95); // pierscien postepu
    for (let i = 0; i < 3; i++) arc(R * 1.18, t * 0.9 + (i * Math.PI * 2) / 3, 1.1, 1.6, 0.55);
    for (let i = 0; i < 4; i++) arc(R * 0.82, -t * 1.4 + (i * Math.PI) / 2, 0.7, 1.4, 0.5);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2 + t * 0.12;
      ctx.strokeStyle = col(i % 6 === 0 ? 0.7 : 0.25);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * R * 1.32, cy + Math.sin(a) * R * 1.32);
      ctx.lineTo(cx + Math.cos(a) * R * (i % 6 === 0 ? 1.42 : 1.37), cy + Math.sin(a) * R * (i % 6 === 0 ? 1.42 : 1.37));
      ctx.stroke();
    }

    // druciana bryla w srodku
    const ay = t * 0.8;
    const ax = t * 0.5;
    const size = R * 0.33 * (1 + 0.03 * Math.sin(t * 3));
    const pts = V.map(([x, y, z]) => {
      const x1 = x * Math.cos(ay) - z * Math.sin(ay);
      const z1 = x * Math.sin(ay) + z * Math.cos(ay);
      const y1 = y * Math.cos(ax) - z1 * Math.sin(ax);
      return [cx + x1 * size, cy + y1 * size];
    });
    ctx.strokeStyle = col(0.75);
    ctx.lineWidth = 1;
    ctx.beginPath();
    E.forEach(([a, b]) => {
      ctx.moveTo(pts[a][0], pts[a][1]);
      ctx.lineTo(pts[b][0], pts[b][1]);
    });
    ctx.stroke();
  };
  requestAnimationFrame(draw);
}

// Napis JARVIS "dekoduje sie" z losowych znakow.
function bootDecode(node) {
  const text = node.textContent;
  const CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%';
  const t0 = performance.now();
  const step = (now) => {
    if (!node.isConnected) return;
    const done = Math.floor((now - t0) / 70);
    node.textContent = [...text].map((c, i) => (i < done || c === '.' ? c : CH[Math.floor(Math.random() * CH.length)])).join('');
    if (done <= text.length) requestAnimationFrame(step);
    else node.textContent = text;
  };
  requestAnimationFrame(step);
}

function bootProgress(pct, status) {
  store.bootProgress = Math.max(store.bootProgress || 0, pct);
  const v = Math.round(store.bootProgress * 100);
  const bar = $('#bootBar');
  if (bar) bar.style.width = `${v}%`;
  const label = $('#bootPct');
  if (label) label.textContent = `${v}%`;
  if (status && $('#bootStatus')) $('#bootStatus').textContent = status;
}

function bootLine(text, state = 'OK', kind = '') {
  const log = $('#bootLog');
  if (!log) return null;
  const row = el('div');
  const flag = el('b', kind, state);
  row.append(el('span', null, text), flag);
  log.appendChild(row);
  while (log.children.length > 4) log.firstChild.remove();
  return flag;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runBoot() {
  bootVisual($('#bootCanvas'));
  bootDecode($('#bootName'));
  const steps = [
    [() => 'Rdzeń', 0.12],
    [() => 'Pamięć podręczna', 0.24],
    [() => 'Interfejs holograficzny', 0.38],
    [() => `Moduły: ${MODULES.length}`, 0.5], // liczone na koncu: dodatki rejestruja sie w trakcie startu
  ];
  for (const [line, pct] of steps) {
    await sleep(170);
    bootLine(line());
    bootProgress(pct, line());
  }
}

// ---------- Start ----------

// Rozmowa zamowiona przy zablokowanej aplikacji: pokazujemy okno (skaner potrzebuje ekranu),
// a po odblokowaniu rozmowa rusza sama; okno schowane wczesniej wraca do zasobnika.
let liveAfterUnlock = false;
async function afterUnlockLive() {
  if (liveAfterUnlock) return;
  liveAfterUnlock = true;
  const wasHidden = document.visibilityState === 'hidden';
  window.jarvisDesktop?.windowCmd?.('show');
  try {
    await (unlocking || unlockApp());
    if (!store.locked) {
      if (wasHidden) window.jarvisDesktop?.windowCmd?.('hide');
      store.wantLive = true;
      liveStart();
    }
  } finally {
    liveAfterUnlock = false;
  }
}

async function boot() {
  const bootDone = runBoot();

  // Darmowy serwer budzi sie nawet pol minuty: pokazujemy, na co czekamy, zamiast udawac postep.
  let serverFlag = null;
  const slow = setTimeout(() => {
    serverFlag = bootLine('Budzę serwer (może potrwać do 30 s)', '...', 'wait');
    bootProgress(0.55, 'Budzę serwer');
  }, 2500);
  try {
    const res = await fetch('/api/health', { headers: authHeaders() });
    const health = await res.json();
    store.cloneVoiceConfigured = Boolean(health.cloneVoiceConfigured);
    store.liveClonedVoiceDefault = Boolean(health.liveClonedVoiceDefault);
    window.__health = health;
    applyRole(health.role || 'guest');
    // Zablokowane od razu, zeby slowo "Jarvis" ani prawy Enter nie zaczely rozmowy przed bramka.
    if (health.lock?.required && health.role !== 'owner') store.locked = true;
    if (!health.authConfigured) {
      toast('Serwer nie ma ustawionego OWNER_PASSWORD - dziala tylko tryb goscia.', 'ok');
    }
    clearTimeout(slow);
    await bootDone;
    if (serverFlag) serverFlag.textContent = 'OK';
    else bootLine('Łącze z serwerem');
    bootProgress(0.8, 'Łącze z serwerem');
    await sleep(120);
    bootLine(`Rola: ${health.role === 'owner' ? 'właściciel' : 'gość'}`);
    bootProgress(0.92, 'Autoryzacja');
  } catch {
    clearTimeout(slow);
    await bootDone;
    if (serverFlag) {
      serverFlag.textContent = 'BŁĄD';
      serverFlag.className = 'bad';
    } else bootLine('Łącze z serwerem', 'BŁĄD', 'bad');
    bootProgress(0.92, 'Bez połączenia');
    toast('Brak polaczenia z serwerem.');
  }

  await sleep(140);
  bootLine('System gotowy');
  bootProgress(1, 'Gotowe');
  await sleep(260);
  $('#boot').classList.add('gone');
  setTimeout(() => $('#boot').remove(), 800);

  // Dwa rdzenie: duzy na ekranie spoczynku i maly w kolumnie rozmowy.
  // Rdzen na ekranie spoczynku jest teraz jedynym miejscem rozmowy - panel
  // "Rozmowa" na mostku jest ukryty (patrz .comms w style.css), wiec drugi
  // rdzen (#sideCore) nigdy nie jest widoczny i nie ma sensu go animowac.
  startCoreVisual($('#coreCanvas'), 42);
  $('#coreHit').addEventListener('click', liveToggle);

  startGalaxy($('#galaxyCanvas'));

  buildDock();
  initTalkWindow();
  restoreBoard();
  refreshHeadStats();
  drawIdleCards();
  window.dispatchEvent(new CustomEvent('jarvis:ready', { detail: window.__health || {} }));

  tickClock();
  setInterval(refreshLink, 60000);
  setInterval(drawIdleCards, 30000);
  wakeStart();

  const lock = window.__health?.lock;
  if (store.role !== 'owner' && lock?.required && window.JarvisFaceLock) {
    await unlockApp();
  }
  if (store.role !== 'owner') {
    showAuth();
  } else {
    checkBubbleLaunch();
    // Rozmowa startuje sama razem z aplikacja - bez szukania przycisku.
    // Jesli przegladarka nie ma jeszcze zgody na mikrofon, liveStart sam
    // to zglosi i uzytkownik przyzna ja raz. Wyjatek: cichy tryb aplikacji
    // desktopowej, w ktorym Jarvis czeka na prawy Enter.
    if (!window.jarvisDesktop?.launchInfo?.silent) {
      store.wantLive = true;
      liveStart();
    }
  }
}


$('#authForm').addEventListener('submit', (e) => {
  e.preventDefault();
  doLogin($('#authPassword').value, $('#authUser').value);
});
$('#authGuestBtn').addEventListener('click', () => {
  $('#authVeil').hidden = true;
});

// --- Przejscia miedzy ekranem spoczynku a centrum ---
$('#idleEnter').addEventListener('click', () => enterOps());
$('#brandBtn').addEventListener('click', exitOps);
$('#exitBtn').addEventListener('click', exitOps);
$('#micBtn').addEventListener('click', liveToggle);
$('#paletteBtn').addEventListener('click', openPalette);

// --- Rozmowa w prawej kolumnie ---
$('#talkForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#talkInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  sendTyped(text);
});

// --- Paleta polecen ---
$('#paletteInput').addEventListener('input', (e) => drawPalette(e.target.value));
$('#palette').addEventListener('click', (e) => {
  if (e.target.id === 'palette') closePalette();
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('#palette').hidden ? openPalette() : closePalette();
    return;
  }
  if ($('#palette').hidden) {
    // Escape poza paleta cofa z centrum na ekran spoczynku.
    if (e.key === 'Escape' && opsVisible() && $('#authVeil').hidden) exitOps();
    return;
  }
  if (e.key === 'Escape') closePalette();
  else if (e.key === 'ArrowDown') {
    e.preventDefault();
    movePalette(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    movePalette(-1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    document.querySelectorAll('.palette-item')[paletteSel]?.click();
  }
});

// Dzwiek klikniecia podpinamy w JEDNYM miejscu, na pointerdown - reagowanie
// dopiero na 'click' slychac jako opoznienie. Zakladki dostaja inny sygnal
// niz zwykle przyciski.
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  // Rdzen pomijamy - ma wlasny sygnal wlaczenia/wylaczenia mikrofonu i
  // "tap" tuz przed nim brzmialby jak zacinka.
  if (b.id === 'coreHit') return;
  window.SFX?.play(b.classList.contains('nav-btn') ? 'swap' : 'tap');
});

window.addEventListener('online', refreshLink);
window.addEventListener('offline', refreshLink);
document.addEventListener('click', wakeStart, { once: true });

if (isNativeShell() && window.Capacitor.Plugins.WakeWord) {
  window.Capacitor.Plugins.WakeWord.addListener('wake', () => {
    if (!store.live) liveStart();
  });
}
if (window.jarvisDesktop?.onWakeWord) {
  window.jarvisDesktop.onWakeWord(() => {
    if (!store.live) liveStart();
  });
}
// Prawy Enter w aplikacji desktopowej (talkKey.js): krotkie nacisniecie zaczyna albo konczy rozmowe,
// przytrzymanie dziala jak krotkofalowka (mowisz, puszczasz i rozmowa sie konczy).
if (window.jarvisDesktop?.onCommand) {
  let startedByKey = false;
  window.jarvisDesktop.onCommand((c) => {
    if (c?.type !== 'talk-key') return;
    if (c.phase === 'down') {
      if (store.live) {
        startedByKey = false;
        store.wantLive = false;
        liveStop();
      } else {
        startedByKey = true;
        store.wantLive = true; // zerwane polaczenie wznawia sie samo, jak przy przycisku
        liveStart();
      }
    } else if (c.phase === 'up') {
      // Przytrzymanie: koniec po puszczeniu (cicho, bez komunikatu "Wyciszony").
      if (startedByKey && Number(c.heldMs) > 700 && store.live) {
        store.wantLive = false;
        liveStop();
      }
      startedByKey = false;
    }
  });
}

// Dotkniecie dymka otwiera aplikacje i od razu zaczyna rozmowe - bez tego
// trzeba by jeszcze raz siegac po przycisk, co niweczy sens skrotu.
async function checkBubbleLaunch() {
  if (!isNativeShell() || !window.Capacitor.Plugins.Bubble) return;
  try {
    const { fromBubble } = await window.Capacitor.Plugins.Bubble.consumeLaunchFlag();
    if (fromBubble && !store.live) liveStart();
  } catch {
    /* plugin niedostepny - dymek po prostu otworzy apke bez rozmowy */
  }
}
// Gdy aplikacja schodzi w tlo (np. zostaje sam dymek), przegladarka
// potrafi uspic konteksty audio - a wtedy rozmowa milknie mimo dzialajacej
// uslugi. Wznawiamy je jawnie w obie strony.
async function keepAudioAlive() {
  if (!store.live) return;
  for (const ctx of [micCtx, outCtx]) {
    if (ctx && ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        /* nie da sie wznowic - rozmowa i tak zostanie zerwana widocznie */
      }
    }
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    hudConnect();
    checkBubbleLaunch();
    refreshBubble();
    refreshGrip();
  }
  keepAudioAlive();
});

// W tle zdarzenia bywaja rzadsze, wiec dokladamy okresowe sprawdzenie.
// Mikrofonu nie da sie "obudzic w momencie uzycia" tak jak wyjscia
// (playChunk/playEncodedChunk maja teraz wlasny, natychmiastowy resume -
// patrz ensureOutRunning) - AudioWorklet dziala na wlasnym watku audio i
// po prostu nie woła onFrame, dopoki kontekst jest zawieszony. Krotszy
// odstep to jedyny sposob, zeby skrocic okno, w ktorym slowa uzytkownika
// wypowiedziane tuz po zawieszeniu w ogole nie docieraja do serwera -
// z zewnatrz wyglada to jak "Jarvis przestal odpowiadac".
setInterval(keepAudioAlive, 1500);

if (isNativeShell() && window.Capacitor.Plugins.Geolocation) {
  window.Capacitor.Plugins.Geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 8000 })
    .then((pos) => {
      store.location = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    })
    .catch(() => {});
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// ---------- API rozszerzen ----------
//
// Nowe funkcje (public/extras/*.js) dolaczaja sie do interfejsu przez ten
// obiekt zamiast edytowac app.js. Skrypty rozszerzen laduja sie PO app.js,
// ale boot() buduje dok dopiero po animacji startowej - wiec register()
// wywolane synchronicznie przy ladowaniu zdaza dopisac modul do docka.
window.JarvisUI = {
  $, el, api, toast, authHeaders, store, isOwner, logEvent, speak, pushSaid,
  setCoreState, openWindow, runDeviceAction, deaccent, sendTyped,
  toggleListening: () => liveToggle(),
  // Start rozmowy bez przelaczania (slowo budzace nie moze jej przypadkiem wylaczyc).
  startListening: () => {
    if (!store.live) liveStart();
  },
  runRoutine: (steps, arg) => runRoutineSteps(steps, arg),
  // Z WNETRZA akcji klienckiej (clientActions) uzywaj tego, nie runDeviceAction - ta
  // druga ustawia sie w kolejce ZA akcja, ktora wlasnie trwa.
  runDeviceActionNow: (name, params, options) => runDeviceActionNow(name, params, options),
  events: () => EVENTS,
  // Rozmowa na zywo: czy trwa i wysylka wiadomosci (klatka obrazu, cichy dopisek).
  isLive: () => Boolean(store.live && liveWs && liveWs.readyState === WebSocket.OPEN),
  liveSend(obj) {
    if (!store.live || !liveWs || liveWs.readyState !== WebSocket.OPEN) return false;
    liveWs.send(JSON.stringify(obj));
    return true;
  },
  paramsForAction: (name, raw) => paramsForAction(name, raw),
  // Podmienia liste paneli modulu (np. nowy Pulpit z widzetami zamiast starych kart).
  setPanels(moduleId, panels) {
    const mod = MODULES.find((m) => m.id === moduleId);
    if (mod) mod.panels = panels.filter((p) => PANEL_DEFS[p]);
  },
  setGroup(moduleId, group) {
    MODULE_GROUP[moduleId] = group;
  },
  // Dodaje caly nowy modul: { id, title, sub, icon, owner, panels: { id: panelDef } }
  // Akcje po stronie klienta: { nazwa: async (params) => ... } - patrz runDeviceActionNow.
  clientActions: {},
  register(def) {
    if (MODULES.some((m) => m.id === def.id)) return;
    const panelIds = Object.keys(def.panels || {});
    MODULES.push({ id: def.id, title: def.title, sub: def.sub || '', owner: Boolean(def.owner), panels: panelIds });
    if (def.group) MODULE_GROUP[def.id] = def.group;
    MODULE_ICONS[def.id] = def.icon || '◇';
    Object.assign(PANEL_DEFS, def.panels || {});
  },
  // Dopisuje panele do ISTNIEJACEGO modulu (np. kopia zapasowa w Ustawieniach).
  extend(moduleId, panels, opts = {}) {
    const mod = MODULES.find((m) => m.id === moduleId);
    if (!mod) return;
    for (const [pid, def] of Object.entries(panels)) {
      if (!mod.panels.includes(pid)) mod.panels[opts.first ? 'unshift' : 'push'](pid);
      PANEL_DEFS[pid] = def;
    }
  },
};

boot();
