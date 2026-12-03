import {ApiError, getProfileValues, readJsonBody, stringField} from './profile-fields.js';
import {cleanUpFailedAvatarWrite, profileBodyMaxBytes, readAvatarImage, uploadAvatar} from './avatar-storage.js';
import {descriptionLimit, hasMinimumRegistrationAge, minimumRegistrationAge, moscowToday} from '../public/auth-requirements.js';

const cookieName = '__Host-mai-spark';
const sessionSeconds = 30 * 24 * 60 * 60;
const tokenPattern = /^[a-zA-Z\d_-]{43}$/;
const encoder = new TextEncoder();
const authUnavailable = 'Вход временно недоступен.';
const invalidCredentials = 'Проверьте почту, ник и пароль и попробуйте ещё раз.';

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function fail(status, message, code) {
  const error = new ApiError(status, message);
  error.code = code;
  throw error;
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...headers},
  });
}

function randomToken(size = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function authKey(env) {
  if (typeof env.MAI_AUTH_SECRET !== 'string' || encoder.encode(env.MAI_AUTH_SECRET).length < 32) {
    fail(503, authUnavailable);
  }
  return crypto.subtle.importKey('raw', encoder.encode(env.MAI_AUTH_SECRET), {
    name: 'HMAC', hash: 'SHA-256',
  }, false, ['sign']);
}

async function signed(key, scope, value) {
  return crypto.subtle.sign('HMAC', key, encoder.encode(`mai-spark:${scope}:v1\0${value}`));
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function digest(key, scope, value) {
  return toHex(await signed(key, scope, value));
}

async function passwordHash(key, salt, password) {
  let value = await signed(key, 'password-pepper', password);
  // Workerd caps PBKDF2 at 100,000 iterations per call. Each call depends on the
  // previous result and uses its own salt domain, requiring all six rounds.
  for (let round = 1; round <= 6; round += 1) {
    const material = await crypto.subtle.importKey('raw', value, 'PBKDF2', false, ['deriveBits']);
    value = await crypto.subtle.deriveBits({
      name: 'PBKDF2', hash: 'SHA-256', iterations: 100_000,
      salt: encoder.encode(`mai-spark:password:v1:${round}:${salt}`),
    }, material, 256);
  }
  return toHex(value);
}

function equalHash(left, right) {
  if (left.length !== right.length) return false;
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(encoder.encode(left), encoder.encode(right));
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export function normalizeAccountNickname(value) {
  return value.trim().normalize('NFKC').toLocaleLowerCase('ru');
}

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const invalid = () => fail(400, 'Проверьте адрес электронной почты.');
  const parts = email.split('@');
  if (email.length > 254 || parts.length !== 2) invalid();
  const [local, domain] = parts;
  if (local.length > 64 || !/^[a-z\d!#$%&'*+/=?^_`{|}~.-]+$/.test(local) ||
      /(?:^\.|\.$|\.\.)/.test(local) || !domain || /[:/?#@%\\\s]/.test(domain)) invalid();

  let host;
  try {
    host = new URL('https://' + domain).hostname;
  } catch {
    invalid();
  }
  const labels = host.split('.');
  if (labels.length < 2 || !/^(?:[a-z]{2,63}|xn--[a-z\d-]{2,59})$/.test(labels.at(-1)) ||
      !labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label)) ||
      local.length + 1 + host.length > 254) invalid();
  return local + '@' + host;
}

function birthDate(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const date = local ? `${local[3]}-${local[2]}-${local[1]}` : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    fail(400, 'Укажите дату рождения в формате ДД.ММ.ГГГГ.');
  }
  const parsed = new Date(date + 'T00:00:00Z');
  const todayMoscow = moscowToday();
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date || date > todayMoscow) {
    fail(400, 'Проверьте дату рождения. Она должна существовать и не быть в будущем.');
  }
  if (!hasMinimumRegistrationAge(date, todayMoscow)) {
    fail(400, `Зарегистрироваться можно с ${minimumRegistrationAge} лет.`, 'minimum_age');
  }
  return date;
}

function readPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    fail(400, 'Пароль должен содержать от 8 до 128 символов.');
  }
  return value;
}

function checkOrigin(request) {
  const origin = request.headers.get('Origin');
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    fail(403, 'Откройте MAI Spark, чтобы продолжить.');
  }
}

async function rateLimit(db, key, scope, identity, limit, seconds) {
  const now = nowSeconds();
  const rateKey = await digest(key, 'rate', scope + '\0' + identity);
  const row = await db.prepare(`
    INSERT INTO mai_auth_limits (rate_key, expires_at, count) VALUES (?, ?, 1)
    ON CONFLICT(rate_key) DO UPDATE SET
      count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING count
  `).bind(rateKey, now + seconds, now, now).first();
  if (row.count > limit) fail(429, 'Слишком много попыток. Попробуйте позже.', 'rate_limited');

  // Sample cleanup requests so expired counters and sessions don't accumulate.
  if (rateKey.startsWith('00') && row.count === 1) {
    await db.batch([
      db.prepare('DELETE FROM mai_auth_limits WHERE rate_key IN (SELECT rate_key FROM mai_auth_limits WHERE expires_at <= ? LIMIT 100)').bind(now),
      db.prepare('DELETE FROM mai_account_sessions WHERE session_key IN (SELECT session_key FROM mai_account_sessions WHERE expires_at <= ? LIMIT 100)').bind(now),
    ]);
  }
}

function limitClient(request, db, key, scope, limit, seconds) {
  const address = request.headers.get('CF-Connecting-IP');
  if (!address || address === '2a06:98c0:3600::103') {
    return rateLimit(db, key, scope, 'shared-address', limit * 10, seconds);
  }
  return rateLimit(db, key, scope, address, limit, seconds);
}

async function register(request, env, key, data) {
  const email = normalizeEmail(data.email);
  const password = readPassword(data.password);
  const date = birthDate(data.birthDate);
  const image = readAvatarImage(data.avatarImage);
  const profile = getProfileValues(image ? {...data, avatar: ''} : data, request.url);
  stringField(profile.description, 'О себе', descriptionLimit, 1);
  const nicknameKey = normalizeAccountNickname(profile.nickname);
  const now = nowSeconds();
  const db = env.DB;

  await limitClient(request, db, key, 'register-ip', 8, 3600);
  await rateLimit(db, key, 'register-email', email, 5, 3600);

  const id = 'mai-account:' + crypto.randomUUID();
  const salt = randomToken(16);
  const [hash, session] = await Promise.all([
    passwordHash(key, salt, password), prepareSession(db, key, id),
  ]);
  const uploadedAvatar = await uploadAvatar(env, image);
  const avatar = uploadedAvatar ?? profile.avatar;

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO mai_profiles (user_id, nickname, avatar, description, roles_json, skills_json, telegram, share_telegram, public_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, lower(hex(randomblob(16))))
      `).bind(id, profile.nickname, avatar, profile.description, JSON.stringify(profile.roles),
        JSON.stringify(profile.skills), profile.telegram, Number(profile.shareTelegram)),
      db.prepare(`
        INSERT INTO mai_accounts
          (id, email, nickname_key, birth_date, password_salt, password_hash, created_at, activated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, email, nicknameKey, date, salt, hash, now, now),
      session.insert,
    ]);
  } catch (error) {
    await cleanUpFailedAvatarWrite(env, uploadedAvatar, error);
    if (/UNIQUE constraint failed:\s*mai_accounts\.nickname_key/i.test(error.message + ' ' + error.cause?.message)) {
      fail(409, 'Этот ник уже используется. Выберите другой или войдите.', 'nickname_taken');
    }
    throw error;
  }

  return json({ok: true}, 201, {'Set-Cookie': session.cookie});
}

function accountActive(account) {
  return account.activated_at != null || account.verified_at != null;
}

async function accountWithPassword(request, db, key, data) {
  const email = normalizeEmail(data.email);
  const password = readPassword(data.password);
  const nickname = typeof data.nickname === 'string' ? data.nickname.trim() : '';
  if (nickname.length > 32) fail(400, 'Ник может содержать до 32 символов.');

  await limitClient(request, db, key, 'login-ip', 30, 900);
  await rateLimit(db, key, 'login-email', email, 12, 900);

  const active = '(activated_at IS NOT NULL OR verified_at IS NOT NULL)';
  const query = `SELECT id, password_salt, password_hash, activated_at, verified_at FROM mai_accounts
    WHERE email = ?`;
  const rows = nickname
    ? await db.prepare(`${query} AND nickname_key = ?`)
      .bind(email, normalizeAccountNickname(nickname)).all()
    : await db.prepare(`${query} ORDER BY ${active} DESC LIMIT 2`).bind(email).all();

  // Pending registrations on a shared address must not interrupt a single existing account's normal login.
  const activeMatches = !nickname ? rows.results.filter(accountActive) : [];
  const matches = activeMatches.length ? activeMatches : rows.results;
  const account = matches.length === 1 ? matches[0] : null;
  const candidate = await passwordHash(key, account?.password_salt || 'absent-account', password);
  if (!equalHash(candidate, account?.password_hash || '0'.repeat(64)) || !account) {
    if (!nickname) {
      fail(409, 'Проверьте данные. Если с этой почтой связано несколько аккаунтов, укажите ник.', 'nickname_required');
    }
    fail(401, invalidCredentials, 'invalid_credentials');
  }
  return account;
}

async function login(request, env, key, data) {
  const db = env.DB;
  const account = await accountWithPassword(request, db, key, data);
  const session = await prepareSession(db, key, account.id, account.password_hash);
  let inserted;
  if (accountActive(account)) {
    inserted = await session.insert.run();
  } else {
    // Only the original password can activate a previously pending account.
    [, inserted] = await db.batch([
      db.prepare(`
        UPDATE mai_accounts SET activated_at = ?, registration_key = NULL,
          registration_expires_at = NULL, registration_sent_at = NULL
        WHERE id = ? AND password_hash = ? AND activated_at IS NULL AND verified_at IS NULL
      `).bind(nowSeconds(), account.id, account.password_hash),
      session.insert,
    ]);
  }
  if (inserted.meta.changes !== 1) fail(401, invalidCredentials, 'invalid_credentials');
  return json({ok: true}, 200, {'Set-Cookie': session.cookie});
}

function sessionCookie(token, maxAge) {
  return `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

async function prepareSession(db, key, userId, expectedPasswordHash) {
  const token = randomToken();
  const sessionKey = await digest(key, 'session', token);
  const now = nowSeconds();
  const values = [sessionKey, userId, now + sessionSeconds, now];
  const insert = expectedPasswordHash
    ? db.prepare(`
        INSERT INTO mai_account_sessions (session_key, account_id, expires_at, created_at)
        SELECT ?, id, ?, ? FROM mai_accounts WHERE id = ? AND password_hash = ?
          AND (activated_at IS NOT NULL OR verified_at IS NOT NULL)
      `).bind(sessionKey, now + sessionSeconds, now, userId, expectedPasswordHash)
    : db.prepare(`
        INSERT INTO mai_account_sessions (session_key, account_id, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `).bind(...values);
  return {insert, cookie: sessionCookie(token, sessionSeconds)};
}

function readSessionToken(request) {
  const cookie = request.headers.get('Cookie')?.split(';')
    .map(value => value.trim()).find(value => value.startsWith(cookieName + '='));
  const token = cookie?.slice(cookieName.length + 1);
  return token && tokenPattern.test(token) ? token : null;
}

export async function getAccountSession(request, env) {
  const token = readSessionToken(request);
  if (!token || typeof env.MAI_AUTH_SECRET !== 'string' || encoder.encode(env.MAI_AUTH_SECRET).length < 32) return null;
  const key = await authKey(env);
  const sessionKey = await digest(key, 'session', token);
  const row = await env.DB.prepare(`
    SELECT account.id, account.email, account.birth_date FROM mai_account_sessions AS session
    JOIN mai_accounts AS account ON account.id = session.account_id
    WHERE session.session_key = ? AND session.expires_at > ?
      AND (account.activated_at IS NOT NULL OR account.verified_at IS NOT NULL)
  `).bind(sessionKey, nowSeconds()).first();
  return row ? {userId: row.id, email: row.email, birthDate: row.birth_date} : null;
}

async function logout(request, env) {
  const token = readSessionToken(request);
  if (token && typeof env.MAI_AUTH_SECRET === 'string' && encoder.encode(env.MAI_AUTH_SECRET).length >= 32) {
    const key = await authKey(env);
    const sessionKey = await digest(key, 'session', token);
    await env.DB.prepare('DELETE FROM mai_account_sessions WHERE session_key = ?').bind(sessionKey).run();
  }
  return json({ok: true}, 200, {'Set-Cookie': sessionCookie('', 0)});
}

export async function handleAuth(request, env) {
  const path = new URL(request.url).pathname;
  try {
    if (request.method !== 'POST' || !['/api/auth/register', '/api/auth/login', '/api/auth/logout'].includes(path)) {
      return json({error: 'Этот адрес не найден.'}, 404);
    }
    checkOrigin(request);
    if (path === '/api/auth/logout') return await logout(request, env);
    const key = await authKey(env);
    const isRegistration = path === '/api/auth/register';
    const data = await readJsonBody(request, isRegistration ? profileBodyMaxBytes : undefined, true);
    return isRegistration
      ? await register(request, env, key, data)
      : await login(request, env, key, data);
  } catch (error) {
    if (error instanceof ApiError) {
      return json({error: error.message, ...(error.code ? {code: error.code} : {})}, error.status);
    }
    console.error('MAI Spark account request failed', path, error?.name);
    return json({error: 'Не удалось выполнить запрос. Попробуйте чуть позже.'}, 500);
  }
}