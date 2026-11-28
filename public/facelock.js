// J.A.R.V.I.S. - logowanie twarza przy kazdym wejsciu (albo haslem).
//
// Rozpoznawanie: biblioteka Human (MIT, vladmandic) w przegladarce - wykrycie twarzy, siatka 468
// punktow, "odcisk" twarzy (faceres) oraz dwa modele przeciw oszustwom: antispoof (zdjecie, ekran)
// i liveness (zywa osoba). Do tego losowe polecenia od serwera (mrugnij + obroc glowe albo otworz
// usta), ktorych zdjecie nie wykona. O tym, czy to wlasciciel, decyduje SERWER (porownanie odciskow
// z zarejestrowanymi); dopiero on wydaje token sesji.
//
// window.JarvisFaceLock.gate({ lock, user }) -> Promise<{ session, device }>
// window.JarvisFaceLock.enroll(sessionToken) -> Promise<boolean>
(() => {
  const HUMAN_VER = '3.3.6';
  const HUMAN_URL = `https://cdn.jsdelivr.net/npm/@vladmandic/human@${HUMAN_VER}/dist/human.esm.js`;
  const MODELS = `https://cdn.jsdelivr.net/npm/@vladmandic/human@${HUMAN_VER}/models/`;
  // Antyspoofing odcina tylko oczywiste falszerstwa (modele bywaja kapryszne); przed zdjeciem chronia
  // polecenia: mrugniecie i losowy ruch.
  const LIVE_MIN = 0.25;
  const SCAN_MS = 35000;

  const sfx = (n) => {
    try {
      window.SFX?.play(n);
    } catch {
      /* bez dzwieku */
    }
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const median = (xs) => {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // ---------- Human (ladowany raz, na zadanie) ----------
  let humanP = null;
  function loadHuman(onStep) {
    if (!humanP) {
      humanP = (async () => {
        onStep?.('Moduł rozpoznawania');
        const H = await import(HUMAN_URL);
        const human = new H.Human({
          modelBasePath: MODELS,
          // Siatka liczy sie w kazdej klatce, a ciezkie modele (odcisk, antyspoofing, zywosc) co kilkaset
          // ms z pamieci biblioteki - zmierzone: 42 klatki/s zamiast 14.
          cacheSensitivity: 0.7,
          debug: false,
          filter: { enabled: true, equalization: false },
          face: {
            enabled: true,
            detector: { rotation: false, maxDetected: 2, return: false, skipFrames: 99, skipTime: 1500 },
            mesh: { enabled: true },
            iris: { enabled: false },
            description: { enabled: true, skipFrames: 99, skipTime: 300 },
            emotion: { enabled: false },
            antispoof: { enabled: true, skipFrames: 99, skipTime: 400 },
            liveness: { enabled: true, skipFrames: 99, skipTime: 400 },
          },
          body: { enabled: false },
          hand: { enabled: false },
          object: { enabled: false },
          segmentation: { enabled: false },
          gesture: { enabled: true },
        });
        onStep?.('Sieci neuronowe twarzy');
        await human.load();
        return human;
      })().catch((e) => {
        humanP = null;
        throw e;
      });
    }
    return humanP;
  }

  // ---------- kontury siatki (indeksy MediaPipe) ----------
  const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10];
  const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 33];
  const EYE_R = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466, 263];
  const LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61];
  const BROW_L = [70, 63, 105, 66, 107];
  const BROW_R = [336, 296, 334, 293, 300];
  const NOSE = [168, 6, 197, 195, 5, 4, 1];
  const CONTOURS = [OVAL, EYE_L, EYE_R, LIPS, BROW_L, BROW_R, NOSE];

  const STEP_TEXT = {
    mrugnij: ['MRUGNIJ', 'Mrugnij naturalnie, jeden raz'],
    obrot: ['OBRÓĆ GŁOWĘ', 'Obróć głowę w bok i wróć do obiektywu'],
    usta: ['OTWÓRZ USTA', 'Otwórz szerzej usta i zamknij'],
  };

  // ---------- style ----------
  const CSS = `
  .fl-root{position:fixed;inset:0;z-index:2147483000;background:#01070b;color:#bff3ff;font-family:'JetBrains Mono','Consolas',monospace;overflow:hidden;opacity:0;transition:opacity .5s ease,transform .9s cubic-bezier(.2,.7,.2,1),filter .9s}
  .fl-root.fl-in{opacity:1}
  .fl-root.fl-out{opacity:0;transform:scale(1.08);filter:blur(6px)}
  .fl-root::before{content:'';position:absolute;inset:0;background:radial-gradient(ellipse at 50% 45%,rgba(20,90,120,.28),rgba(0,0,0,0) 60%),repeating-linear-gradient(0deg,rgba(80,220,255,.035) 0 1px,transparent 1px 4px);pointer-events:none}
  .fl-root::after{content:'';position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 55%,rgba(0,0,0,.75));pointer-events:none}
  .fl-cv{position:absolute;inset:0;width:100%;height:100%;z-index:1}
  .fl-video{position:absolute;z-index:0;border-radius:50%;object-fit:cover;transform:scaleX(-1);filter:grayscale(.85) sepia(.35) hue-rotate(150deg) saturate(1.4) brightness(.85) contrast(1.12);opacity:0;transition:opacity .8s}
  .fl-video.on{opacity:.95}
  .fl-top{position:absolute;top:22px;left:0;right:0;text-align:center;letter-spacing:6px;font-size:12px;color:#5fd8f5;z-index:2}
  .fl-top b{display:block;font-size:11px;letter-spacing:4px;color:#2f8fb0;margin-top:6px;font-weight:400}
  .fl-bottom{position:absolute;left:0;right:0;bottom:7vh;text-align:center;z-index:2;padding:0 16px}
  .fl-big{font-size:clamp(20px,3.2vw,34px);letter-spacing:.42em;color:#e8fbff;text-shadow:0 0 18px rgba(80,220,255,.9),0 0 2px #fff;min-height:1.3em;font-weight:600}
  .fl-sub{margin-top:10px;font-size:13px;letter-spacing:2px;color:#7fd8f0;min-height:1.2em}
  .fl-btns{margin-top:18px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
  .fl-btn{background:rgba(10,40,55,.55);border:1px solid rgba(90,220,255,.55);color:#cff6ff;font:12px 'JetBrains Mono',monospace;letter-spacing:3px;padding:10px 18px;cursor:pointer;text-transform:uppercase;clip-path:polygon(8px 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%,0 8px)}
  .fl-btn:hover{background:rgba(30,90,120,.7);color:#fff}
  .fl-btn.ghost{border-color:rgba(90,220,255,.25);color:#7fc6da}
  .fl-form{display:flex;flex-direction:column;gap:10px;align-items:center;margin-top:16px}
  .fl-form input{width:min(300px,80vw);background:rgba(0,20,30,.75);border:1px solid rgba(90,220,255,.45);color:#e8fbff;font:15px 'JetBrains Mono',monospace;letter-spacing:2px;padding:11px 14px;outline:none;text-align:center}
  .fl-form input:focus{border-color:#7fe8ff;box-shadow:0 0 18px rgba(80,220,255,.35)}
  .fl-root.fl-deny .fl-big{color:#ffd6d6;text-shadow:0 0 18px rgba(255,60,60,.95),0 0 2px #fff}
  .fl-root.fl-deny .fl-video{filter:grayscale(1) sepia(1) hue-rotate(-40deg) saturate(3) brightness(.7) contrast(1.3)}
  .fl-root.fl-shake{animation:flshake .45s linear}
  @keyframes flshake{0%,100%{transform:translate(0)}20%{transform:translate(-9px,2px)}40%{transform:translate(8px,-3px)}60%{transform:translate(-5px,1px)}80%{transform:translate(4px,0)}}
  .fl-type{display:inline-block;overflow:hidden;white-space:nowrap;animation:fltype .7s steps(24) both}
  @keyframes fltype{from{max-width:0}to{max-width:100%}}
  @media (max-width:640px){.fl-top{font-size:10px;letter-spacing:3px}.fl-bottom{bottom:5vh}}
  `;

  // ---------- nakladka z rysowaniem ----------
  function makeOverlay() {
    if (!document.getElementById('fl-style')) {
      const st = document.createElement('style');
      st.id = 'fl-style';
      st.textContent = CSS;
      document.head.append(st);
    }
    const root = document.createElement('div');
    root.className = 'fl-root';
    root.innerHTML = `<canvas class="fl-cv"></canvas><video class="fl-video" playsinline muted></video>
      <div class="fl-top">J.A.R.V.I.S. · IDENTYFIKACJA BIOMETRYCZNA<b>PROTOKÓŁ DOSTĘPU · POZIOM WŁAŚCICIELA</b></div>
      <div class="fl-bottom"><div class="fl-big"></div><div class="fl-sub"></div><div class="fl-slot"></div></div>`;
    document.body.append(root);
    document.body.classList.add('fl-lock'); // rdzen, galaktyka i nasluch "Jarvis" pauzuja na czas skanu
    requestAnimationFrame(() => root.classList.add('fl-in'));
    const cv = root.querySelector('.fl-cv');
    const ctx = cv.getContext('2d');
    const video = root.querySelector('.fl-video');
    const big = root.querySelector('.fl-big');
    const sub = root.querySelector('.fl-sub');
    const slot = root.querySelector('.fl-slot');

    // Stan rysowany w kazdej klatce (ustawiany przez logike skanu).
    const S = {
      mode: 'boot', // boot | scan | verify | granted | denied | password
      face: null, // ostatni wynik Human (face)
      faces: 0,
      vw: 0,
      vh: 0,
      progress: 0, // 0..1 postep etapu
      steps: [], // [{ key, label, state: 'wait'|'now'|'ok' }]
      readouts: {}, // etykieta -> wartosc
      loading: [], // linie ladowania
      flash: 0, // rozblysk przy wyniku
      warn: '', // ostrzezenie (np. antyspoofing)
    };
    let raf = 0;
    let t = 0;
    let last = performance.now();
    const hexes = Array.from({ length: 26 }, (_, i) => ({ x: i, off: Math.random() * 1000, sp: 20 + Math.random() * 40 }));

    const say = (a, b = '') => {
      big.innerHTML = a ? `<span class="fl-type">${a}</span>` : '';
      sub.textContent = b;
    };

    function lensGeom(w, h) {
      // Przy hasle soczewka mniejsza i wyzej, zeby formularz jej nie zaslanial.
      if (S.mode === 'password') return { D: Math.min(w * 0.5, h * 0.34, 300), cx: w / 2, cy: h * 0.33 };
      const D = Math.min(w * 0.62, h * 0.5, 420);
      return { D, cx: w / 2, cy: h * 0.44 };
    }

    // Punkt z obrazu kamery (piksele) na ekran: obraz w kole (object-fit: cover), odbity lustrzanie.
    function mapPt(x, y, g) {
      const sc = Math.max(g.D / S.vw, g.D / S.vh);
      const ox = (g.D - S.vw * sc) / 2;
      const oy = (g.D - S.vh * sc) / 2;
      return [g.cx - g.D / 2 + (g.D - (ox + x * sc)), g.cy - g.D / 2 + oy + y * sc];
    }

    function draw() {
      raf = requestAnimationFrame(draw);
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t += dt;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = root.clientWidth;
      const h = root.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const g = lensGeom(w, h);
      // Pozycja wideo pod kolem soczewki.
      video.style.width = video.style.height = `${g.D}px`;
      video.style.left = `${g.cx - g.D / 2}px`;
      video.style.top = `${g.cy - g.D / 2}px`;

      const deny = S.mode === 'denied';
      const C = (a) => (deny ? `rgba(255,70,70,${a})` : `rgba(70,220,255,${a})`);
      const W = (a) => (deny ? `rgba(255,210,210,${a})` : `rgba(225,250,255,${a})`);
      S.flash = Math.max(0, S.flash - dt * 0.9);

      // Strumienie danych przy krawedziach.
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      hexes.forEach((hx, i) => {
        const left = i % 2 === 0;
        const col = left ? 18 + (i >> 1) * 13 : w - 18 - (i >> 1) * 13;
        if ((left && col > w * 0.16) || (!left && col < w * 0.84)) return;
        for (let k = 0; k < 18; k++) {
          const y = ((hx.off + t * hx.sp + k * 15) % (h + 40)) - 20;
          const v = ((Math.floor(hx.off + t * 3 + k * 7) * 2654435761) >>> 0) % 16;
          ctx.fillStyle = C(0.06 + (k === 17 ? 0.25 : 0) + (k / 18) * 0.08);
          ctx.fillText(v.toString(16).toUpperCase(), col, y);
        }
      });

      // Poswiata za soczewka.
      const glow = ctx.createRadialGradient(g.cx, g.cy, g.D * 0.3, g.cx, g.cy, g.D * 0.95);
      glow.addColorStop(0, C(0.1 + S.flash * 0.4));
      glow.addColorStop(1, C(0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(g.cx, g.cy, g.D * 0.95, 0, Math.PI * 2);
      ctx.fill();

      // Pierscienie wokol soczewki.
      const R = g.D / 2;
      ctx.lineCap = 'butt';
      const ring = (r, a0, len, lw, a, n = 1) => {
        for (let i = 0; i < n; i++) {
          ctx.beginPath();
          ctx.arc(g.cx, g.cy, r, a0 + (i * Math.PI * 2) / n, a0 + (i * Math.PI * 2) / n + len);
          ctx.strokeStyle = C(a);
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      };
      ring(R + 6, 0, Math.PI * 2, 1.5, 0.5);
      ring(R + 16, t * 0.4, 1.1, 2.5, 0.55, 3);
      ring(R + 28, -t * 0.25, 0.35, 1.2, 0.35, 8);
      ring(R + 42, t * 0.12, 2.4, 1, 0.18, 2);
      // Podzialka.
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * Math.PI * 2;
        const major = i % 10 === 0;
        const r0 = R + 50;
        const r1 = r0 + (major ? 9 : 4);
        ctx.beginPath();
        ctx.moveTo(g.cx + Math.cos(a) * r0, g.cy + Math.sin(a) * r0);
        ctx.lineTo(g.cx + Math.cos(a) * r1, g.cy + Math.sin(a) * r1);
        ctx.strokeStyle = C(major ? 0.45 : 0.15);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // Pasek postepu na zewnatrz.
      if (S.progress > 0) {
        ctx.beginPath();
        ctx.arc(g.cx, g.cy, R + 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, S.progress));
        ctx.strokeStyle = W(0.9);
        ctx.lineWidth = 3;
        ctx.shadowColor = C(1);
        ctx.shadowBlur = 14;
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      // Soczewka bez kamery (ladowanie, haslo): wirujaca siatka.
      if (S.mode === 'boot' || S.mode === 'password' || !S.vw) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(g.cx, g.cy, R, 0, Math.PI * 2);
        ctx.clip();
        for (let i = -6; i <= 6; i++) {
          const y = g.cy + i * (R / 6);
          const k = Math.sqrt(Math.max(0, 1 - (i / 6) ** 2));
          ctx.beginPath();
          ctx.ellipse(g.cx, y, R * k, R * k * 0.18, 0, 0, Math.PI * 2);
          ctx.strokeStyle = C(0.08);
          ctx.stroke();
        }
        for (let i = 0; i < 8; i++) {
          ctx.beginPath();
          ctx.ellipse(g.cx, g.cy, Math.abs(Math.cos(t * 0.5 + (i * Math.PI) / 8)) * R, R, 0, 0, Math.PI * 2);
          ctx.strokeStyle = C(0.07);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Promien skanujacy w soczewce.
      if (S.mode !== 'granted') {
        const sy = g.cy + Math.sin(t * (S.mode === 'verify' ? 4 : 1.6)) * R * 0.92;
        const half = Math.sqrt(Math.max(0, R * R - (sy - g.cy) ** 2));
        const beam = ctx.createLinearGradient(0, sy - 26, 0, sy + 2);
        beam.addColorStop(0, C(0));
        beam.addColorStop(1, C(0.35));
        ctx.fillStyle = beam;
        ctx.fillRect(g.cx - half, sy - 26, half * 2, 28);
        ctx.beginPath();
        ctx.moveTo(g.cx - half, sy);
        ctx.lineTo(g.cx + half, sy);
        ctx.strokeStyle = W(0.85);
        ctx.lineWidth = 1.5;
        ctx.shadowColor = C(1);
        ctx.shadowBlur = 16;
        ctx.stroke();
        ctx.shadowBlur = 0;
        S.beamY = sy;
      }

      // Siatka twarzy: punkty zapalaja sie, gdy mija je promien; kontury jako linie.
      const f = S.face;
      if (f && f.mesh?.length && S.vw) {
        // Wygladzanie: punkty doganiaja wynik detekcji w ~40 ms, rysowane w kazdej klatce ekranu.
        const target = f.mesh.map(([x, y]) => mapPt(x, y, g));
        const k = 1 - Math.exp(-dt * 30);
        if (!S.smooth || S.smooth.length !== target.length) S.smooth = target.map((p) => [...p]);
        else S.smooth.forEach((p, i) => {
          p[0] += (target[i][0] - p[0]) * k;
          p[1] += (target[i][1] - p[1]) * k;
        });
        const pts = S.smooth;
        ctx.save();
        ctx.beginPath();
        ctx.arc(g.cx, g.cy, R, 0, Math.PI * 2);
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        // Delikatna siatka trojkatow (jak hologram), potem wyrazne kontury.
        const tri = S.tri;
        if (tri?.length) {
          ctx.beginPath();
          for (let i = 0; i + 2 < tri.length; i += 3) {
            const a = pts[tri[i]], b = pts[tri[i + 1]], c = pts[tri[i + 2]];
            if (!a || !b || !c) continue;
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
            ctx.lineTo(c[0], c[1]);
          }
          ctx.strokeStyle = C(0.13);
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
        ctx.shadowColor = C(1);
        ctx.shadowBlur = 6;
        CONTOURS.forEach((c) => {
          ctx.beginPath();
          c.forEach((idx, i) => {
            const p = pts[idx];
            if (!p) return;
            if (i) ctx.lineTo(p[0], p[1]);
            else ctx.moveTo(p[0], p[1]);
          });
          ctx.strokeStyle = C(0.75);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        });
        ctx.shadowBlur = 0;
        // Punkty zapalaja sie tylko tam, gdzie wlasnie przechodzi promien.
        for (let i = 0; i < pts.length; i += 1) {
          const [x, y] = pts[i];
          const near = Math.max(0, 1 - Math.abs(y - (S.beamY || 0)) / 26);
          if (near < 0.05) continue;
          ctx.fillStyle = W(0.3 + near * 0.7);
          ctx.fillRect(x - 0.8 - near, y - 0.8 - near, 1.6 + near * 2, 1.6 + near * 2);
        }
        ctx.restore();
        // Celownik na twarzy (narozniki zbiegaja sie do ramki twarzy).
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const [x, y] of pts) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        const pad = 10 + Math.sin(t * 5) * 3;
        const L = Math.min(26, (x1 - x0) * 0.2);
        ctx.strokeStyle = W(0.9);
        ctx.lineWidth = 2;
        [[x0 - pad, y0 - pad, 1, 1], [x1 + pad, y0 - pad, -1, 1], [x0 - pad, y1 + pad, 1, -1], [x1 + pad, y1 + pad, -1, -1]].forEach(([x, y, sx, sy]) => {
          ctx.beginPath();
          ctx.moveTo(x, y + sy * L);
          ctx.lineTo(x, y);
          ctx.lineTo(x + sx * L, y);
          ctx.stroke();
        });
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillStyle = C(0.8);
        ctx.fillText(`CEL 01 · ${Math.round((f.faceScore || f.score || 0) * 100)}%`, x0 - pad, y0 - pad - 6);
      }

      // Panele odczytow po bokach (na waskim ekranie pod soczewka).
      const narrow = w < 760;
      const panel = (x, y, title, rows, align) => {
        ctx.textAlign = align;
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.fillStyle = C(0.85);
        ctx.fillText(title, x, y);
        ctx.font = '11px "JetBrains Mono", monospace';
        rows.forEach(([k, v, hot], i) => {
          ctx.fillStyle = hot === 'ok' ? W(0.95) : hot === 'bad' ? 'rgba(255,120,120,.95)' : C(0.6);
          ctx.fillText(align === 'left' ? `${k.padEnd(14, '.')} ${v}` : `${v} ${k.padStart(14, '.')}`, x, y + 20 + i * 17);
        });
      };
      const rd = Object.entries(S.readouts);
      const stepRows = S.steps.map((s) => [s.label, s.state === 'ok' ? '✓' : s.state === 'now' ? '◉' : '○', s.state === 'ok' ? 'ok' : '']);
      if (!narrow) {
        if (rd.length) panel(g.cx - R - 90, g.cy - 60, 'BIOMETRIA', rd.map(([k, v]) => [k, v[0], v[1]]), 'right');
        if (stepRows.length) panel(g.cx + R + 90, g.cy - 60, 'WERYFIKACJA', stepRows, 'left');
        if (S.loading.length) panel(g.cx + R + 90, g.cy - 60, 'INICJALIZACJA', S.loading.map((l) => [l[0], l[1] ? 'OK' : '...', l[1] ? 'ok' : '']), 'left');
      }
      if (S.diag && S.mode === 'denied') {
        ctx.textAlign = 'center';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(255,200,200,.75)';
        ctx.fillText(S.diag, g.cx, h - 14);
      }
      if (S.warn) {
        ctx.textAlign = 'center';
        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.fillStyle = `rgba(255,140,110,${0.6 + Math.sin(t * 8) * 0.35})`;
        ctx.fillText(S.warn, g.cx, g.cy + R + 78);
      }

      // Wynik: rozblysk i rozchodzace sie pierscienie.
      if (S.mode === 'granted' || S.mode === 'denied') {
        const k = 1 - S.flash;
        for (let i = 0; i < 3; i++) {
          const rr = R + k * (R * 1.6) + i * 28;
          ctx.beginPath();
          ctx.arc(g.cx, g.cy, rr, 0, Math.PI * 2);
          ctx.strokeStyle = C(Math.max(0, 0.6 * S.flash - i * 0.12));
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (S.flash > 0.6) {
          ctx.fillStyle = W((S.flash - 0.6) * 0.5);
          ctx.fillRect(0, 0, w, h);
        }
      }
    }
    raf = requestAnimationFrame(draw);

    return {
      root,
      video,
      S,
      say,
      slot,
      setMode(m) {
        S.mode = m;
        if (m !== 'denied') S.diag = '';
        root.classList.toggle('fl-deny', m === 'denied');
        if (m === 'denied' || m === 'granted') S.warn = '';
        if (m === 'denied') {
          root.classList.remove('fl-shake');
          void root.offsetWidth;
          root.classList.add('fl-shake');
        }
      },
      buttons(list) {
        slot.innerHTML = '';
        if (!list.length) return;
        const box = document.createElement('div');
        box.className = 'fl-btns';
        list.forEach(([label, fn, ghost]) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `fl-btn${ghost ? ' ghost' : ''}`;
          b.textContent = label;
          b.onclick = fn;
          box.append(b);
        });
        slot.append(box);
      },
      async close() {
        root.classList.add('fl-out');
        await sleep(900);
        cancelAnimationFrame(raf);
        root.remove();
        if (!document.querySelector('.fl-root')) document.body.classList.remove('fl-lock');
      },
    };
  }

  // ---------- kamera ----------
  async function startCamera(ov) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } });
    ov.video.srcObject = stream;
    await new Promise((r) => (ov.video.readyState >= 2 ? r() : (ov.video.onloadeddata = r)));
    await ov.video.play().catch(() => {});
    ov.S.vw = ov.video.videoWidth;
    ov.S.vh = ov.video.videoHeight;
    ov.video.classList.add('on');
    return () => {
      stream.getTracks().forEach((tr) => tr.stop());
      ov.video.srcObject = null;
      ov.video.classList.remove('on');
      ov.S.vw = 0;
      ov.S.face = null;
      ov.S.smooth = null;
    };
  }

  // Otwarcie oka z siatki: odleglosc powieki gornej od dolnej do szerokosci oka.
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function eyeOpen(m) {
    const l = dist(m[159], m[145]) / (dist(m[33], m[133]) || 1);
    const r = dist(m[386], m[374]) / (dist(m[263], m[362]) || 1);
    return (l + r) / 2;
  }
  // Otwarcie ust jak w Human (procent wysokosci twarzy).
  const mouthPct = (m) => (500 * Math.abs(m[13][1] - m[14][1])) / (Math.abs(m[10][1] - m[152][1]) || 1);

  /**
   * Petla skanu. need: polecenia (mrugnij/obrot/usta) - zaliczane w dowolnej kolejnosci;
   * collect: ile roznych ujec twarzy zebrac; frames(face, yaw, pitch) - czy klatka nadaje sie do
   * odcisku (domyslnie: twarz mniej wiecej na wprost).
   * Zwraca { descriptors, real, live, steps } albo rzuca blad z czytelnym komunikatem.
   */
  async function scanLoop(ov, human, { need, collect, frames, onStepLabel }) {
    const S = ov.S;
    const done = new Set();
    const descs = [];
    const seen = new Set();
    const reals = [];
    const lives = [];
    const opens = []; // ostatnie otwarcia oczu (linia bazowa tej osoby)
    let blinkAt = 0;
    let turned = false;
    let mouthWide = false;
    let lastSpoofT = -1;
    const t0 = performance.now();
    // Diagnostyka (pokazywana przy odmowie): ile klatek/s, jak nisko spadly oczy, jak daleko glowa, usta.
    const diag = { frames: 0, eyeMin: 1, yawMax: 0, mouthMax: 0 };
    const diagText = () =>
      `klatki ${Math.round(diag.frames / ((performance.now() - t0) / 1000))}/s · oczy min ${Math.round(diag.eyeMin * 100)}% · obrót ${diag.yawMax}° · usta ${diag.mouthMax}% · antyspoof ${Math.round(median(reals) * 100)}% · żywość ${Math.round(median(lives) * 100)}% · ujęcia ${descs.length}`;
    const failWith = (msg) => Object.assign(new Error(msg), { diag: diagText() });
    S.steps = need.map((k) => ({ key: k, label: STEP_TEXT[k][0], state: 'now' }));
    const current = () => need.find((k) => !done.has(k));
    const showStep = () => {
      const c = current();
      S.steps.forEach((s) => (s.state = done.has(s.key) ? 'ok' : s.key === c ? 'now' : 'wait'));
      if (c) ov.say(...(onStepLabel?.(c) || STEP_TEXT[c]));
    };
    const pass = (k) => {
      if (!need.includes(k) || done.has(k)) return;
      done.add(k);
      sfx('tap');
      showStep();
    };
    showStep();
    while (performance.now() - t0 < SCAN_MS) {
      if (!S.vw) throw new Error('Kamera została wyłączona.');
      const res = await human.detect(ov.video);
      const faces = res.face || [];
      const f = faces[0] || null;
      S.face = f;
      if (faces.length > 1) {
        S.warn = 'WYKRYTO WIĘCEJ NIŻ JEDNĄ TWARZ';
        continue;
      }
      if (!f || !f.mesh?.length) {
        S.warn = '';
        if (!current()) ov.say('SZUKAM TWARZY', 'Spójrz w obiektyw');
        await sleep(16);
        continue;
      }
      const m = f.mesh;
      diag.frames++;
      const ang = f.rotation?.angle || {};
      const yaw = ang.yaw || 0;
      const pitch = ang.pitch || 0;
      // Antyspoofing i zywosc licza sie co kilkaset ms (pamiec biblioteki) - nowa wartosc tylko gdy sie zmienila.
      const spoofT = `${f.real}|${f.live}`;
      if (typeof f.real === 'number' && spoofT !== lastSpoofT) {
        reals.push(f.real);
        lives.push(f.live ?? 0);
        lastSpoofT = spoofT;
      }
      const realM = median(reals);
      const liveM = median(lives);
      const size = (f.box?.[2] || 0) / S.vw;
      S.warn = size < 0.14 ? 'PODEJDŹ BLIŻEJ' : size > 0.85 ? 'ODSUŃ SIĘ OD KAMERY' : reals.length >= 4 && (realM < 0.45 || liveM < 0.45) ? 'SŁABY ANTYSPOOFING · WIĘCEJ ŚWIATŁA NA TWARZ' : '';

      // Mrugniecie: oczy ponizej 60% Twojego zwyklego otwarcia i z powrotem (wykrywane w kazdej klatce).
      const eo = eyeOpen(m);
      const base = opens.length >= 5 ? median(opens) : eo;
      if (opens.length >= 5) diag.eyeMin = Math.min(diag.eyeMin, eo / (base || 1));
      diag.yawMax = Math.max(diag.yawMax, Math.round((Math.abs(yaw) * 180) / Math.PI));
      const closed = eo < base * 0.6;
      if (!closed) {
        opens.push(eo);
        if (opens.length > 30) opens.shift();
      }
      const now = performance.now();
      if (closed && opens.length >= 5 && !blinkAt) blinkAt = now;
      if (!closed && blinkAt) {
        if (now - blinkAt < 1200 && eo > base * 0.8) pass('mrugnij');
        if (eo > base * 0.8 || now - blinkAt > 1200) blinkAt = 0;
      }
      if (Math.abs(yaw) > 0.26) turned = true;
      if (turned && Math.abs(yaw) < 0.16) pass('obrot');
      const mp = mouthPct(m);
      diag.mouthMax = Math.max(diag.mouthMax, Math.round(mp));
      if (mp > 18) mouthWide = true;
      if (mouthWide && mp < 9) pass('usta');

      // Ujecia do odcisku: rozne (biblioteka liczy odcisk co ~300 ms), bez mrugniecia, pewna twarz.
      const okFrame = frames ? frames(f, yaw, pitch) : Math.abs(yaw) < 0.3 && Math.abs(pitch) < 0.32;
      const key = f.embedding?.length ? `${f.embedding[0]}|${f.embedding[7]}|${f.embedding[300]}` : '';
      if (okFrame && !closed && !blinkAt && key && !seen.has(key) && (f.faceScore || f.score || 0) > 0.55 && descs.length < collect && size >= 0.14) {
        seen.add(key);
        descs.push(Array.from(f.embedding));
      }
      S.readouts = {
        'PUNKTY SIATKI': [String(m.length)],
        'PEWNOŚĆ': [`${Math.round((f.faceScore || f.score || 0) * 100)}%`],
        ANTYSPOOFING: [reals.length ? `${Math.round(realM * 100)}%` : '…', reals.length >= 3 ? (realM >= LIVE_MIN ? 'ok' : 'bad') : ''],
        'ŻYWOŚĆ': [lives.length ? `${Math.round(liveM * 100)}%` : '…', lives.length >= 3 ? (liveM >= LIVE_MIN ? 'ok' : 'bad') : ''],
        'KĄT': [`${Math.round((yaw * 180) / Math.PI)}° / ${Math.round((pitch * 180) / Math.PI)}°`],
        OCZY: [`${Math.round((eo / (base || 1)) * 100)}%`, closed ? 'ok' : ''],
        UJĘCIA: [`${descs.length}/${collect}`, descs.length >= collect ? 'ok' : ''],
      };
      S.progress = (done.size + Math.min(1, descs.length / collect)) / (need.length + 1);
      if (!current() && descs.length >= collect && reals.length >= 3 && realM >= LIVE_MIN && liveM >= LIVE_MIN) {
        console.info('[skaner]', diagText());
        return { descriptors: descs, real: Math.round(realM * 100) / 100, live: Math.round(liveM * 100) / 100, steps: [...done], diag: diagText() };
      }
      if (!current()) ov.say('PATRZ W OBIEKTYW', descs.length < collect ? 'Zbieram ujęcia twarzy' : 'Sprawdzam, czy to żywa twarz');
    }
    if (reals.length >= 4 && (median(reals) < LIVE_MIN || median(lives) < LIVE_MIN)) throw failWith(`To nie wygląda na żywą twarz (antyspoofing ${Math.round(median(reals) * 100)}%). Więcej światła na twarz albo użyj hasła.`);
    throw failWith(current() ? `Nie wykryto: ${STEP_TEXT[current()][0].toLowerCase()}.` : 'Nie udało się zebrać ujęć twarzy.');
  }

  async function api(path, body, token) {
    const r = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `Błąd ${r.status}`), { status: r.status, data: j });
    return j;
  }

  const visible = () =>
    document.visibilityState === 'visible'
      ? Promise.resolve()
      : new Promise((r) => {
          const on = () => {
            if (document.visibilityState === 'visible') {
              document.removeEventListener('visibilitychange', on);
              r();
            }
          };
          document.addEventListener('visibilitychange', on);
        });

  async function bootLines(ov) {
    ov.S.mode = 'boot';
    ov.say('INICJALIZACJA', 'Ładuję sieci rozpoznawania twarzy');
    const lines = [];
    ov.S.loading = lines;
    let lastLine = null;
    const human = await loadHuman((name) => {
      if (lastLine) lastLine[1] = true;
      lastLine = [name, false];
      lines.push(lastLine);
      ov.S.progress = lines.length / 4;
    });
    if (lastLine) lastLine[1] = true;
    ov.S.progress = 0;
    ov.S.tri = human.faceTriangulation;
    ov.S.loading = [];
    return human;
  }

  // ---------- ekrany ----------
  function passwordForm(ov, user) {
    return new Promise((resolve) => {
      ov.setMode('password');
      ov.S.steps = [];
      ov.S.readouts = {};
      ov.say('PODAJ HASŁO', 'Logowanie hasłem właściciela');
      ov.slot.innerHTML = '';
      const form = document.createElement('form');
      form.className = 'fl-form';
      form.innerHTML = `<input name="u" type="text" autocomplete="username" placeholder="UŻYTKOWNIK" spellcheck="false"><input name="p" type="password" autocomplete="current-password" placeholder="HASŁO">`;
      const btns = document.createElement('div');
      btns.className = 'fl-btns';
      btns.innerHTML = '<button class="fl-btn" type="submit">ODBLOKUJ</button>';
      form.append(btns);
      ov.slot.append(form);
      const u = form.elements.u;
      const p = form.elements.p;
      u.value = user || localStorage.getItem('jarvis.user') || '';
      setTimeout(() => (u.value ? p : u).focus(), 80);
      form.onsubmit = async (e) => {
        e.preventDefault();
        ov.say('WERYFIKACJA', 'Sprawdzam hasło');
        try {
          const j = await api('/api/login', { user: u.value.trim(), password: p.value });
          if (u.value.trim()) localStorage.setItem('jarvis.user', u.value.trim());
          resolve({ session: j.session || j.token, device: j.token });
        } catch (err) {
          ov.setMode('denied');
          ov.S.flash = 1;
          sfx('err');
          ov.say('ODMOWA DOSTĘPU', err.message);
          p.value = '';
          setTimeout(() => {
            ov.setMode('password');
            p.focus();
          }, 900);
        }
      };
    });
  }

  async function faceUnlock(ov, device) {
    await visible();
    // Modele, wyzwanie od serwera i kamera rownolegle - skaner rusza, gdy wszystkie trzy gotowe.
    const camP = startCamera(ov);
    let stop = () => {};
    camP.then((s) => (stop = s)).catch(() => {});
    let human;
    let ch;
    try {
      [human, ch] = await Promise.all([bootLines(ov), api('/api/lock/challenge', {}, device), camP]);
    } catch (e) {
      await camP.then((s) => s()).catch(() => {});
      throw e;
    }
    sfx('wake');
    try {
      ov.setMode('scan');
      const got = await scanLoop(ov, human, { need: ch.steps, collect: 3 });
      ov.setMode('verify');
      ov.S.steps.forEach((s) => (s.state = 'ok'));
      ov.say('WERYFIKACJA TOŻSAMOŚCI', 'Porównuję odcisk twarzy');
      const [r] = await Promise.all([
        api('/api/lock/face', { nonce: ch.nonce, descriptors: got.descriptors, real: got.real, live: got.live, steps: got.steps }, device).catch((e) => {
          const sc = e.data?.score != null ? ` · zgodność ${Math.round(e.data.score * 100)}% (próg ${Math.round(e.data.threshold * 100)}%)` : '';
          throw Object.assign(e, { diag: got.diag + sc });
        }),
        sleep(700),
      ]);
      ov.S.readouts['ZGODNOŚĆ'] = [`${Math.round(r.score * 100)}%`, 'ok'];
      return r.session;
    } finally {
      stop();
    }
  }

  async function granted(ov, text = 'Witaj ponownie, sir.') {
    ov.setMode('granted');
    ov.S.flash = 1;
    ov.S.progress = 1;
    ov.S.warn = '';
    ov.buttons([]);
    sfx('ok');
    ov.say('DOSTĘP PRZYZNANY', text);
    await sleep(1500);
  }

  /** Bramka przy wejsciu. lock: { required, device, enrolled, faceBlocked } z /api/health. */
  async function gate({ lock, user } = {}) {
    const ov = makeOverlay();
    let device = localStorage.getItem('jarvis.token');
    const canFace = () => lock?.enrolled && device && !lock.faceBlocked && navigator.mediaDevices?.getUserMedia;
    let result = null;
    // Twarz (gdy zarejestrowana i to urzadzenie juz logowalo sie haslem), w razie bledu ponow/haslo.
    while (!result) {
      if (canFace()) {
        try {
          const session = await faceUnlock(ov, device);
          await granted(ov);
          result = { session, device };
          break;
        } catch (err) {
          ov.setMode('denied');
          ov.S.flash = 1;
          sfx('err');
          ov.say('ODMOWA DOSTĘPU', err.message || 'Nie rozpoznano twarzy.');
          if (err.diag) console.warn('[skaner]', err.diag);
          window.JarvisFaceLock.lastDiag = err.diag || '';
          ov.S.diag = err.diag || '';
          if (err.status === 429) lock.faceBlocked = true;
          const choice = await new Promise((r) => ov.buttons([...(err.status === 429 ? [] : [['Skanuj ponownie', () => r('retry')]]), ['Użyj hasła', () => r('password'), true]]));
          ov.buttons([]);
          if (choice === 'retry') {
            ov.setMode('boot');
            continue;
          }
        }
      }
      const pw = await passwordForm(ov, user);
      device = pw.device || device;
      if (pw.device) localStorage.setItem('jarvis.token', pw.device);
      await granted(ov, lock?.enrolled ? 'Witaj ponownie, sir.' : 'Hasło przyjęte.');
      result = pw;
      // Pierwsze logowanie bez zarejestrowanej twarzy: od razu propozycja rejestracji.
      if (!lock?.enrolled && navigator.mediaDevices?.getUserMedia) {
        ov.setMode('boot');
        ov.say('LOGOWANIE TWARZĄ', 'Zarejestrować twarz? Następnym razem wejdziesz bez hasła.');
        const want = await new Promise((r) => ov.buttons([['Zarejestruj twarz', () => r(true)], ['Później', () => r(false), true]]));
        ov.buttons([]);
        if (want) await enrollIn(ov, pw.session).catch(() => {});
      }
    }
    await ov.close();
    return result;
  }

  /** Rejestracja twarzy w podanej nakladce. */
  async function enrollIn(ov, session) {
    await visible();
    const camP = startCamera(ov);
    let human;
    let stop;
    try {
      [human, stop] = await Promise.all([bootLines(ov), camP]);
    } catch (e) {
      await camP.then((s) => s()).catch(() => {});
      throw e;
    }
    sfx('wake');
    try {
      ov.setMode('scan');
      // Jeden przebieg: mrugniecie i obrot glowy, 6 ujec na wprost i lekko z boku.
      const got = await scanLoop(ov, human, { need: ['mrugnij', 'obrot'], collect: 6 });
      ov.setMode('verify');
      ov.say('ZAPISUJĘ ODCISK TWARZY', 'Na serwerze zostaje tylko odcisk, bez zdjęcia');
      const r = await api('/api/lock/enroll', { descriptors: got.descriptors, real: got.real, live: got.live }, session);
      ov.S.readouts['PRÓG ZGODNOŚCI'] = [`${Math.round(r.threshold * 100)}%`, 'ok'];
      await granted(ov, `Twarz zarejestrowana (${r.samples} ujęć).`);
      return true;
    } catch (err) {
      ov.setMode('denied');
      ov.S.flash = 1;
      sfx('err');
      ov.say('REJESTRACJA PRZERWANA', err.message);
      ov.S.diag = err.diag || '';
      await new Promise((r) => ov.buttons([['Zamknij', () => r(), true]]));
      ov.buttons([]);
      return false;
    } finally {
      stop();
    }
  }

  async function enroll(session) {
    const ov = makeOverlay();
    try {
      return await enrollIn(ov, session);
    } finally {
      await ov.close();
    }
  }

  // Modele wczytujemy w tle od razu po starcie strony (zanim skończy się animacja startowa).
  try {
    if (localStorage.getItem('jarvis.token') && navigator.mediaDevices?.getUserMedia) setTimeout(() => loadHuman().catch(() => {}), 50);
  } catch {
    /* brak localStorage */
  }

  window.JarvisFaceLock = { gate, enroll, _scan: { median } };
})();
