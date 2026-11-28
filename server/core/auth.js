// Konta: wlasciciel (Milosz) vs gosc.
//
// Wlasciciel loguje sie haslem i dostaje podpisany token sesji. Dopiero
// wtedy Jarvis ma dostep do rzeczy wrazliwych: pamieci o uzytkowniku,
// zadan, przypomnien, kamery i sterowania urzadzeniem. Gosc (bez hasla)
// moze normalnie rozmawiac, pytac o pogode i szukac w sieci - ale nie
// dotknie danych ani urzadzenia.
//
// Blokada jest po stronie SERWERA (model dostaje tylko te narzedzia, do
// ktorych rola ma prawo, a wrazliwe endpointy odrzucaja gosci) - blokada
// w interfejsie to tylko wygoda, nie zabezpieczenie.

import crypto from 'crypto';

const OWNER_PASSWORD = process.env.OWNER_PASSWORD || '';
// Nazwa uzytkownika jest DODATKIEM do hasla, nie zamiast niego. Gdy nie jest
// ustawiona, pole w interfejsie dziala informacyjnie i logowanie opiera sie
// na samym hasle - tak jak dotad, wiec stare sesje nie przestaja dzialac.
const OWNER_USER = process.env.OWNER_USER || '';
const SESSION_SECRET =
  process.env.SESSION_SECRET || crypto.createHash('sha256').update(`jarvis:${OWNER_PASSWORD}`).digest('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 dni
const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // sesja po rozpoznaniu twarzy albo hasle

// Blokada przy kazdym wejsciu: token z logowania haslem (30 dni) to tylko "klucz urzadzenia" -
// sam nie daje dostepu. Dostep daje token SESJI, wydawany po rozpoznaniu twarzy albo po hasle.
// Wylaczenie: FACE_LOCK=off (wtedy klucz urzadzenia dziala jak dawniej).
export const lockRequired = () => process.env.FACE_LOCK !== 'off' && isAuthConfigured();

export function isAuthConfigured() {
  return OWNER_PASSWORD.length > 0;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyPassword(password) {
  if (!isAuthConfigured()) return false;
  return safeEqual(password || '', OWNER_PASSWORD);
}

// Nazwa uzytkownika sprawdzana bez rozroznienia wielkosci liter i bialych
// znakow - to wygoda, nie sekret. Sekretem pozostaje haslo.
export function verifyUser(user) {
  if (!OWNER_USER) return true;
  return String(user || '').trim().toLowerCase() === OWNER_USER.trim().toLowerCase();
}

export function ownerUserName() {
  return OWNER_USER;
}

function sign(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
}

export function issueToken() {
  const expires = Date.now() + TOKEN_TTL_MS;
  const payload = `owner.${expires}`;
  return `${payload}.${sign(payload)}`;
}

/** Token sesji (24 h) - po rozpoznaniu twarzy albo hasle. */
export function issueSessionToken() {
  const payload = `session.${Date.now() + SESSION_TTL_MS}`;
  return `${payload}.${sign(payload)}`;
}

function tokenKind(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [role, expiresRaw, signature] = parts;
  if (role !== 'owner' && role !== 'session') return null;
  const expires = Number(expiresRaw);
  if (!Number.isFinite(expires) || Date.now() > expires) return null;
  return safeEqual(signature, sign(`${role}.${expiresRaw}`)) ? role : null;
}

/** Klucz urzadzenia: to urzadzenie logowalo sie kiedys haslem (warunek odblokowania twarza). */
export const isDeviceToken = (token) => tokenKind(token) === 'owner';

export function isOwnerToken(token) {
  const kind = tokenKind(token);
  return kind === 'session' || (kind === 'owner' && !lockRequired());
}

export function bearerFrom(req) {
  const header = req.headers?.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

// Token moze przyjsc naglowkiem (zwykle zapytania) albo parametrem URL
// (WebSocket, ktory nie pozwala ustawic wlasnych naglowkow w przegladarce).
export function roleFromRequest(req) {
  const header = req.headers?.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  const queryToken = req.query?.token || null;
  return isOwnerToken(bearer) || isOwnerToken(queryToken) ? 'owner' : 'guest';
}

export function requireOwner(req, res, next) {
  if (roleFromRequest(req) !== 'owner') {
    return res.status(403).json({ error: 'Funkcja tylko dla zalogowanego wlasciciela.' });
  }
  next();
}
