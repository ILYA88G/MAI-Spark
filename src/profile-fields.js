import {descriptionLimit} from '../public/auth-requirements.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readJsonBody(request, maxBytes = 16_384, requireJson = false) {
  if (!request.body || (requireJson && !/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))) {
    throw new ApiError(400, 'Не удалось прочитать данные формы.');
  }
  if (Number(request.headers.get('Content-Length')) > maxBytes) {
    throw new ApiError(413, 'Данные формы слишком велики.');
  }

  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  let value;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, 'Данные формы слишком велики.');
      }
      bytes.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
    value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, length)));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'Не удалось прочитать данные формы.');
  } finally {
    reader.releaseLock();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'Нужны данные формы.');
  }
  return value;
}

export function storedAvatarKey(path) {
  const pattern = /^\/avatars\/[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.(?:jpg|webp)$/;
  return typeof path === 'string' && pattern.test(path) ? path.slice(1) : null;
}

export function stringField(value, label, max, min = 0) {
  if (value == null && min === 0) return '';
  if (typeof value !== 'string') {
    throw new ApiError(400, `Заполните поле «${label}».`);
  }

  const result = value.trim();
  if (result.length < min) {
    throw new ApiError(400, `В поле «${label}» нужно указать не менее ${min} символов.`);
  }
  if (result.length > max) {
    throw new ApiError(400, `В поле «${label}» можно указать до ${max} символов.`);
  }
  return result;
}

export function listField(value, label, maxItems, maxCharacters, required = false) {
  if (value == null && !required) return [];
  if (!Array.isArray(value) || (required && value.length === 0)) {
    throw new ApiError(400, `Укажите хотя бы один вариант в поле «${label}».`);
  }
  if (value.length > maxItems) {
    throw new ApiError(400, `В поле «${label}» можно выбрать до ${maxItems} вариантов.`);
  }

  const unique = new Map();
  for (const item of value) {
    const entry = stringField(item, label, maxCharacters, 1);
    const key = entry.toLocaleLowerCase('ru');
    if (!unique.has(key)) unique.set(key, entry);
  }
  return [...unique.values()];
}

function telegramField(value) {
  const telegram = stringField(value, 'Telegram', 64)
    .replace(/^https?:\/\/t\.me\//i, '')
    .replace(/^@/, '')
    .replace(/\/$/, '');
  if (telegram && !/^[a-z][a-z\d_]{4,31}$/i.test(telegram)) {
    throw new ApiError(400, 'Укажите корректное имя пользователя Telegram.');
  }
  return telegram;
}

function avatarField(value, requestUrl, currentAvatar) {
  const avatar = stringField(value, 'Аватар', 500);
  if (storedAvatarKey(avatar)) {
    if (avatar !== currentAvatar) throw new ApiError(400, 'Выберите изображение для своего профиля.');
    return avatar;
  }
  if (!/^(?:https?:|[a-z][a-z\d+.-]*:\/\/|(?:blob|data|file|javascript):|\/\/)/i.test(avatar)) {
    return stringField(avatar, 'Аватар', 40);
  }

  const message = 'Укажите HTTPS-ссылку на изображение на другом сайте.';
  if (!/^https:\/\/[^/\\]/i.test(avatar)) throw new ApiError(400, message);

  let url;
  try {
    url = new URL(avatar);
  } catch {
    throw new ApiError(400, message);
  }

  const hostname = url.hostname.replace(/\.$/, '');
  const labels = hostname.split('.');
  const domain = labels.at(-1);
  const siteHostname = new URL(requestUrl).hostname.replace(/\.$/, '');
  const publicHostname = hostname.length <= 253 && labels.length >= 2 &&
    labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)) &&
    /^(?:[a-z]{2,63}|xn--[a-z\d-]{2,59})$/i.test(domain) &&
    !['localhost', 'local', 'test', 'invalid', 'example', 'internal', 'home', 'lan'].includes(domain);

  if (url.username || url.password || !publicHostname || hostname === siteHostname ||
      url.href.length > 500) {
    throw new ApiError(400, message);
  }
  return url.href;
}

export function descriptionField(value, label, currentDescription) {
  if (typeof value === 'string' && currentDescription?.length > descriptionLimit &&
      value.trim().replace(/\r\n?/g, '\n') === currentDescription.trim().replace(/\r\n?/g, '\n')) {
    return currentDescription;
  }
  return stringField(value, label, descriptionLimit);
}

export function getProfileValues(values, requestUrl, current) {
  const nickname = stringField(values.nickname, 'Ник', 32, 2);
  const avatar = avatarField(values.avatar, requestUrl, current?.avatar);
  const description = descriptionField(values.description, 'О себе', current?.description);
  const roles = listField(values.roles, 'Роли', 6, 72, true);
  const skills = listField(values.skills, 'Софт-скиллы', 10, 40);
  const telegram = telegramField(values.telegram);
  const shareTelegram = Boolean(telegram) && values.shareTelegram === true;
  return {nickname, avatar, description, roles, skills, telegram, shareTelegram};
}