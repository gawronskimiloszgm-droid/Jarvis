import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

process.env.OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'test-haslo';
process.env.FACE_SNAPSHOT = `face-test-${process.pid}`;
const A = await import('../server/core/auth.js');
const F = await import('../server/extras/facelock.js');

// Odciski twarzy: "osoba" = staly wektor bazowy + maly szum ujecia (jak rozne klatki z kamery).
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const person = () => Array.from({ length: 1024 }, () => (rnd() < 0.5 ? 0 : rnd() * 1.4));
const shot = (base, noise = 0.06) => base.map((x) => Math.max(0, x + (rnd() - 0.5) * noise));
const ME = person();
const OTHER = person();

const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(F.default);
import http from 'node:http';
// Serwer z unref (nie trzyma procesu testow), zapytania bez keep-alive.
const server = app.listen(0);
server.unref();
await new Promise((r) => server.once('listening', r));
const port = server.address().port;
const cleanup = () => {
  for (const dir of ['data', path.join('data', 'snapshots')]) {
    try {
      for (const f of fs.readdirSync(dir)) if (f.includes(process.env.FACE_SNAPSHOT)) fs.rmSync(path.join(dir, f));
    } catch {
      /* brak katalogu */
    }
  }
};
const call = (method, p, token, body) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...(token && { Authorization: `Bearer ${token}` }) } }, (res) => {
      let txt = '';
      res.on('data', (c) => (txt += c));
      res.on('end', () => resolve({ status: res.statusCode, body: txt ? JSON.parse(txt) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });

test('tokeny: klucz urzadzenia sam nie daje dostepu, sesja daje; FACE_LOCK=off przywraca dawne dzialanie', () => {
  const device = A.issueToken();
  const session = A.issueSessionToken();
  assert.equal(A.lockRequired(), true);
  assert.equal(A.isOwnerToken(device), false);
  assert.equal(A.isDeviceToken(device), true);
  assert.equal(A.isOwnerToken(session), true);
  assert.equal(A.isDeviceToken(session), false, 'sesja nie jest kluczem urzadzenia');
  assert.equal(A.isOwnerToken(`${session.slice(0, -2)}00`), false, 'podrobiony podpis');
  assert.equal(A.isOwnerToken('session.99999999999999.abc'), false);
  process.env.FACE_LOCK = 'off';
  try {
    assert.equal(A.isOwnerToken(device), true);
  } finally {
    delete process.env.FACE_LOCK;
  }
});

test('podobienstwo jak w Human: ta sama osoba wysoko, inna nisko; prog z probek w granicach', () => {
  assert.equal(F.similarity(ME, ME), 1);
  assert.ok(F.similarity(shot(ME), shot(ME)) > 0.75);
  assert.ok(F.similarity(shot(ME), shot(OTHER)) < 0.3);
  assert.equal(F.thresholdFor(0.95), 0.62);
  assert.equal(F.thresholdFor(0.6), 0.52);
  assert.equal(F.thresholdFor(0.8), 0.55);
  for (let i = 0; i < 20; i++) assert.deepEqual([...F.pickSteps()].sort(), ['obrot', 'usta']);
});

test('rejestracja i logowanie twarza: dobra twarz wchodzi, inna osoba, zdjecie i powtorka nie', async () => {
  F._reset();
  const device = A.issueToken();
  const session = A.issueSessionToken();
  assert.deepEqual((await call('GET', '/api/lock/status', device)).body, { required: true, device: true, enrolled: false, faceBlocked: false });
  // Rejestracja wymaga sesji (po hasle), nie samego klucza urzadzenia.
  assert.equal((await call('POST', '/api/lock/enroll', device, {})).status, 403);
  const samples = Array.from({ length: 6 }, () => shot(ME));
  assert.equal((await call('POST', '/api/lock/enroll', session, { descriptors: samples, real: 0.1, live: 0.9 })).status, 400, 'nie z ekranu/zdjecia');
  const mixed = [...samples.slice(0, 3), ...Array.from({ length: 3 }, () => shot(OTHER))];
  assert.equal((await call('POST', '/api/lock/enroll', session, { descriptors: mixed, real: 0.9, live: 0.9 })).status, 400, 'dwie osoby');
  const en = await call('POST', '/api/lock/enroll', session, { descriptors: samples, real: 0.95, live: 0.9 });
  assert.equal(en.status, 200, JSON.stringify(en.body));
  assert.ok(en.body.threshold >= 0.52 && en.body.threshold <= 0.62);

  // Bez klucza urzadzenia nie ma nawet skanu (nowe urzadzenie loguje sie haslem).
  assert.equal((await call('POST', '/api/lock/challenge', null)).status, 401);

  const attempt = async (probes, extra = {}) => {
    const ch = (await call('POST', '/api/lock/challenge', device)).body;
    return { ch, r: await call('POST', '/api/lock/face', device, { nonce: ch.nonce, steps: ch.steps, real: 0.93, live: 0.88, descriptors: probes, ...extra }) };
  };
  const ok = await attempt(Array.from({ length: 4 }, () => shot(ME)));
  assert.equal(ok.r.status, 200, JSON.stringify(ok.r.body));
  assert.equal(A.isOwnerToken(ok.r.body.session), true);
  // Ten sam nonce drugi raz: odrzucony (powtorka nagranego zapytania).
  assert.equal((await call('POST', '/api/lock/face', device, { nonce: ok.ch.nonce, steps: ok.ch.steps, real: 0.9, live: 0.9, descriptors: [shot(ME), shot(ME), shot(ME)] })).status, 400);

  const other = await attempt(Array.from({ length: 4 }, () => shot(OTHER)));
  assert.equal(other.r.status, 403);
  assert.match(other.r.body.error, /nie pasuje/);
  assert.equal(other.r.body.session, undefined);
  const photo = await attempt(Array.from({ length: 4 }, () => shot(ME)), { real: 0.1 });
  assert.match(photo.r.body.error, /żywą twarz/, 'zdjecie wlasciciela przed kamera');
  const lazy = await attempt(Array.from({ length: 4 }, () => shot(ME)), { steps: [] });
  assert.match(lazy.r.body.error, /poleceń/, 'bez mrugniecia i obrotu glowy');
  const swap = await attempt([shot(ME), shot(ME), shot(OTHER), shot(OTHER)]);
  assert.equal(swap.r.status, 403, 'podmiana twarzy w trakcie skanu');
  // Piata porazka blokuje twarz na 15 min - zostaje haslo.
  await attempt([shot(OTHER), shot(OTHER), shot(OTHER)]);
  assert.equal((await call('POST', '/api/lock/challenge', device)).status, 429);
  assert.equal((await call('GET', '/api/lock/status', device)).body.faceBlocked, true);
});

test('nauka: inne swiatlo nie pasuje, ale po hasle te ujecia staja sie wzorcem i nastepnym razem twarz wchodzi', async () => {
  F._reset();
  const device = A.issueToken();
  const session = A.issueSessionToken();
  await call('POST', '/api/lock/enroll', session, { descriptors: Array.from({ length: 6 }, () => shot(ME, 0.02)), real: 0.9, live: 0.9 });
  // "Wieczorne swiatlo": ta sama osoba, ale wyraznie przesuniety odcisk.
  const shift = ME.map((x, i) => (i % 3 === 0 ? x + 0.6 : x));
  const evening = () => shot(shift, 0.02);
  const tryFace = async () => {
    const ch = (await call('POST', '/api/lock/challenge', device)).body;
    return call('POST', '/api/lock/face', device, { nonce: ch.nonce, steps: ch.steps, real: 0.5, live: 0.5, descriptors: [evening(), evening(), evening()] });
  };
  const first = await tryFace();
  assert.equal(first.status, 403, JSON.stringify(first.body));
  assert.ok(first.body.score >= 0.3 && first.body.score < first.body.threshold, JSON.stringify(first.body));
  assert.equal(await F.learnFromPassword(), true, 'haslo po nieudanej probie uczy wzorzec');
  assert.equal(await F.learnFromPassword(), false, 'tylko raz');
  const second = await tryFace();
  assert.equal(second.status, 200, JSON.stringify(second.body));
  // Obca twarz (podobienstwo < 0.3) nie trafia do nauki nawet po hasle.
  const ch = (await call('POST', '/api/lock/challenge', device)).body;
  await call('POST', '/api/lock/face', device, { nonce: ch.nonce, steps: ch.steps, real: 0.9, live: 0.9, descriptors: [shot(OTHER), shot(OTHER), shot(OTHER)] });
  assert.equal(await F.learnFromPassword(), false);
});

test('usuniecie twarzy: tylko z sesji, potem logowanie twarza niemozliwe', async () => {
  F._reset();
  const session = A.issueSessionToken();
  await call('POST', '/api/lock/enroll', session, { descriptors: Array.from({ length: 5 }, () => shot(ME)), real: 0.9, live: 0.9 });
  assert.equal((await call('DELETE', '/api/lock/enroll', A.issueToken())).status, 403);
  assert.equal((await call('DELETE', '/api/lock/enroll', session)).status, 200);
  F._reset();
  assert.equal((await call('POST', '/api/lock/challenge', A.issueToken())).status, 409);
  cleanup();
});
