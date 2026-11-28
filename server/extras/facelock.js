// Logowanie twarza (blokada przy kazdym wejsciu).
//
// Przegladarka (biblioteka Human, modele faceres + antispoof + liveness) liczy "odcisk" twarzy
// (wektor 1024 liczb) i sprawdza, czy przed kamera jest zywa osoba: modele antyspoofingu
// (zdjecie, ekran telefonu) i zywosci, a do tego losowe polecenia od serwera (mrugniecie,
// obrot glowy), ktorych zdjecie nie wykona. Porownanie z zarejestrowana twarza robi SERWER -
// przegladarka nie moze sama powiedziec "to on". Dopiero wtedy serwer wydaje token sesji.
//
// Odciski twarzy zostaja na serwerze (jak reszta pamieci), nigdy zdjecia.

import express from 'express';
import crypto from 'crypto';
import { requireOwner, isDeviceToken, bearerFrom, issueSessionToken, lockRequired } from '../core/auth.js';
import { snapshotRead, snapshotWrite } from '../core/store.js';
import * as bus from '../core/bus.js';

const SNAP = () => process.env.FACE_SNAPSHOT || 'face-id';
const DIM = 1024; // faceres
const MIN_ENROLL = 5;
// Prog zgodnosci: ujecia z rejestracji sa prawie identyczne (zebrane w 2 s), a inne swiatlo innego
// dnia daje nizsze podobienstwo - stad zapas 0.25 i granice 0.52..0.62 (Human: 0.5 = ta sama osoba).
const FLOOR = 0.52;
const CEIL = 0.62;
// Modele antispoof/liveness sa kapryszne (zywa twarz w slabym swietle potrafi miec 0.4, a zdjecie 0.54),
// wiec odcinaja tylko oczywiste falszerstwa; przed zdjeciem chronia przede wszystkim polecenia
// (mrugniecie + losowy ruch), ktorych zdjecie nie wykona.
const LIVE_MIN = 0.25;
const MAX_TEMPLATES = 24; // ujecia z rejestracji + nauczone z kolejnych wejsc
const MAX_FAILS = 5; // potem twarz zablokowana na 15 min, zostaje haslo
const FAIL_WINDOW = 15 * 60000;
const CHALLENGE_MS = 90000;

// ---------- matematyka (ta sama co human.match.similarity dla faceres) ----------
/** Podobienstwo dwoch odciskow 0..1 (order 2, multiplier 25, zakres 0.2..0.8 jak w Human). */
export function similarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  const dist = Math.round(100 * 25 * sum) / 100;
  if (dist === 0) return 1;
  const norm = (1 - Math.sqrt(dist) / 100 - 0.2) / 0.6;
  return Math.round(100 * Math.max(0, Math.min(1, norm))) / 100;
}

const median = (xs) => {
  const s = [...xs].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Srednie podobienstwo probek miedzy soba - jak "zgodna ze soba" jest dana twarz. */
export function selfSimilarity(list) {
  const sims = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) sims.push(similarity(list[i], list[j]));
  return sims.length ? sims.reduce((x, y) => x + y, 0) / sims.length : 0;
}

/** Prog dla tej twarzy: troche ponizej zgodnosci probek miedzy soba, w granicach FLOOR..CEIL. */
export const thresholdFor = (self) => Math.round(100 * Math.max(FLOOR, Math.min(CEIL, self - 0.25))) / 100;

/** Wynik weryfikacji: mediana (po klatkach) najlepszego dopasowania do zarejestrowanych probek. */
export function scoreAgainst(enrolled, probes) {
  const best = probes.map((p) => Math.max(...enrolled.map((e) => similarity(p, e))));
  return Math.round(100 * median(best)) / 100;
}

const cleanVec = (v) =>
  Array.isArray(v) && v.length === DIM && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 100)
    ? v.map((x) => Math.round(x * 10000) / 10000)
    : null;

// ---------- stan ----------
let record = null; // { descriptors, self, threshold, at }
let loaded = null;
const load = () => {
  if (!loaded) {
    loaded = snapshotRead(SNAP())
      .then((r) => {
        record = r && Array.isArray(r.descriptors) && r.descriptors.length ? r : null;
        if (record) record.threshold = thresholdFor(record.self ?? 0.9); // prog zawsze wg aktualnych zasad
        return record;
      })
      .catch(() => null);
  }
  return loaded;
};
/** Do testow. */
export function _reset() {
  record = null;
  loaded = null;
  pending = null;
  challenges.clear();
  fails.length = 0;
}
export const isEnrolled = async () => (await load(), Boolean(record));

const challenges = new Map(); // nonce -> { steps, until }
// Ujecia z nieudanej proby twarza: gdy zaraz potem wlasciciel zaloguje sie haslem, staja sie
// nowym wzorcem (inne swiatlo, okulary) - nastepnym razem twarz przejdzie.
let pending = null;

/** Dopisuje ujecia do wzorcow (najstarsze nauczone wypadaja, te z rejestracji zostaja). */
async function learn(probes) {
  if (!record || !probes?.length) return;
  const base = record.descriptors.slice(0, record.enrolled || MIN_ENROLL);
  const learned = [...record.descriptors.slice(base.length), ...probes].slice(-(MAX_TEMPLATES - base.length));
  record.descriptors = [...base, ...learned];
  record.enrolled = base.length;
  await snapshotWrite(SNAP(), record).catch(() => {});
}

/** Wolane po udanym logowaniu haslem: ostatnia nieudana proba twarza (do 3 min) uczy wzorzec. */
export async function learnFromPassword() {
  const p = pending;
  pending = null;
  if (!p || Date.now() - p.at > 3 * 60000) return false;
  await learn(p.probes);
  return true;
}
const fails = [];
const failCount = () => {
  const now = Date.now();
  while (fails.length && now - fails[0] > FAIL_WINDOW) fails.shift();
  return fails.length;
};

/** Losowe polecenia: zawsze mrugniecie i jedno z (obrot glowy, otwarcie ust), w losowej kolejnosci. */
export function pickSteps(rnd = Math.random) {
  const other = rnd() < 0.5 ? 'obrot' : 'usta';
  return rnd() < 0.5 ? ['mrugnij', other] : [other, 'mrugnij'];
}

export async function lockStatus(req) {
  await load();
  return { required: lockRequired(), device: isDeviceToken(bearerFrom(req)), enrolled: Boolean(record), faceBlocked: failCount() >= MAX_FAILS };
}

// ---------- trasy ----------
const router = express.Router();
const needDevice = (req, res, next) => (isDeviceToken(bearerFrom(req)) ? next() : res.status(401).json({ error: 'To urządzenie nie jest zalogowane. Zaloguj się hasłem.' }));

router.get('/api/lock/status', async (req, res) => res.json(await lockStatus(req)));

router.post('/api/lock/challenge', needDevice, async (req, res) => {
  await load();
  if (!record) return res.status(409).json({ error: 'Twarz nie jest zarejestrowana.' });
  if (failCount() >= MAX_FAILS) return res.status(429).json({ error: 'Za dużo nieudanych prób twarzą. Użyj hasła.' });
  const nonce = crypto.randomBytes(16).toString('hex');
  const steps = pickSteps();
  challenges.set(nonce, { steps, until: Date.now() + CHALLENGE_MS });
  for (const [k, v] of challenges) if (v.until < Date.now()) challenges.delete(k);
  res.json({ nonce, steps });
});

router.post('/api/lock/face', needDevice, async (req, res) => {
  await load();
  if (!record) return res.status(409).json({ error: 'Twarz nie jest zarejestrowana.' });
  if (failCount() >= MAX_FAILS) return res.status(429).json({ error: 'Za dużo nieudanych prób twarzą. Użyj hasła.' });
  const b = req.body || {};
  const ch = challenges.get(String(b.nonce || ''));
  challenges.delete(String(b.nonce || '')); // jednorazowe
  if (!ch || ch.until < Date.now()) return res.status(400).json({ error: 'Skan wygasł. Spróbuj jeszcze raz.' });
  const fail = (why, extra = {}) => {
    fails.push(Date.now());
    bus.publish('auth', 'face.failed', `nieudane logowanie twarza: ${why}`, { level: 'warn', data: { ip: req.ip, ...extra } });
    res.status(403).json({ error: why, left: Math.max(0, MAX_FAILS - failCount()), ...extra });
  };
  const done = Array.isArray(b.steps) ? b.steps.map(String) : [];
  if (ch.steps.some((s) => !done.includes(s))) return fail('Nie wykonano poleceń skanera.');
  const real = Number(b.real);
  const live = Number(b.live);
  if (!(real >= LIVE_MIN) || !(live >= LIVE_MIN)) return fail('To nie wygląda na żywą twarz (zdjęcie albo ekran).');
  const probes = (Array.isArray(b.descriptors) ? b.descriptors : []).slice(0, 8).map(cleanVec).filter(Boolean);
  if (probes.length < 3) return fail('Za mało ujęć twarzy.');
  // Klatki z jednego skanu musza pokazywac te sama osobe (nie podmieniona w trakcie).
  if (selfSimilarity(probes) < 0.45) return fail('Ujęcia nie pasują do siebie.');
  const score = scoreAgainst(record.descriptors, probes);
  if (score < record.threshold) {
    // Ta sama osoba w innym swietle zwykle ma >= 0.3; obca twarz nie zostanie nauczona bez hasla.
    if (score >= 0.3) pending = { probes, at: Date.now() };
    return fail('Twarz nie pasuje.', { score, threshold: record.threshold });
  }
  fails.length = 0;
  // Pewne rozpoznanie: ujecia z tego wejscia dopisane do wzorca (twarz "dojrzewa" ze swiatlem i pora dnia).
  if (score >= record.threshold + 0.05) learn(probes.slice(0, 2));
  bus.publish('auth', 'owner.login', 'wlasciciel rozpoznany po twarzy', { level: 'ok' });
  res.json({ ok: true, score, threshold: record.threshold, session: issueSessionToken() });
});

router.post('/api/lock/enroll', requireOwner, async (req, res) => {
  const b = req.body || {};
  const list = (Array.isArray(b.descriptors) ? b.descriptors : []).slice(0, 12).map(cleanVec).filter(Boolean);
  if (list.length < MIN_ENROLL) return res.status(400).json({ error: `Potrzeba co najmniej ${MIN_ENROLL} ujęć twarzy.` });
  if (!(Number(b.real) >= LIVE_MIN) || !(Number(b.live) >= LIVE_MIN)) return res.status(400).json({ error: 'Rejestracja tylko z żywej twarzy przed kamerą.' });
  const self = selfSimilarity(list);
  if (self < 0.5) return res.status(400).json({ error: 'Ujęcia są niespójne (inne osoby albo złe światło). Spróbuj jeszcze raz.' });
  record = { v: 1, descriptors: list, enrolled: list.length, self: Math.round(self * 100) / 100, threshold: thresholdFor(self), at: Date.now() };
  pending = null;
  loaded = Promise.resolve(record);
  await snapshotWrite(SNAP(), record);
  bus.publish('auth', 'face.enrolled', 'zarejestrowano twarz wlasciciela', { level: 'ok' });
  res.json({ ok: true, samples: list.length, self: record.self, threshold: record.threshold });
});

router.delete('/api/lock/enroll', requireOwner, async (req, res) => {
  record = null;
  loaded = Promise.resolve(null);
  await snapshotWrite(SNAP(), { v: 1, descriptors: [] });
  bus.publish('auth', 'face.removed', 'usunieto twarz wlasciciela', { level: 'warn' });
  res.json({ ok: true });
});

export default router;
