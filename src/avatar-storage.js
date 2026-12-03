import {ApiError, storedAvatarKey} from './profile-fields.js';

export const profileBodyMaxBytes = 300 * 1024;
const avatarMaxBytes = 200 * 1024;
const avatarMaxEncodedLength = Math.ceil(avatarMaxBytes / 3) * 4;
const avatarMaxDimension = 512;
const invalidImage = 'Выберите изображение в формате JPEG или WebP.';

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function jpegDimensions(bytes, data) {
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return null;

  for (let offset = 2; offset + 3 < bytes.length;) {
    if (bytes[offset++] !== 255) return null;
    while (bytes[offset] === 255) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0 || marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return null;
    const length = data.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return length >= 8 ? [data.getUint16(offset + 5), data.getUint16(offset + 3)] : null;
    }
    offset += length;
  }
  return null;
}

function webpFrameDimensions(bytes, data, chunk, start, length) {
  if (chunk === 'VP8L' && length >= 5 && bytes[start] === 0x2f) {
    const bits = data.getUint32(start + 1, true);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (chunk === 'VP8 ' && length >= 10 && (bytes[start] & 1) === 0 &&
      bytes[start + 3] === 0x9d && bytes[start + 4] === 1 && bytes[start + 5] === 0x2a) {
    return [data.getUint16(start + 6, true) & 0x3fff, data.getUint16(start + 8, true) & 0x3fff];
  }
  return null;
}

function webpDimensions(bytes, data) {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP' ||
      data.getUint32(4, true) + 8 !== bytes.length) return null;

  let canvas;
  let frame;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunk = ascii(bytes, offset, 4);
    const length = data.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + length + (length % 2);
    if (end > bytes.length || chunk === 'ANIM' || chunk === 'ANMF') return null;

    if (chunk === 'VP8X') {
      if (offset !== 12 || length !== 10 || (bytes[start] & 2) !== 0) return null;
      const width = 1 + bytes[start + 4] + (bytes[start + 5] << 8) + (bytes[start + 6] << 16);
      const height = 1 + bytes[start + 7] + (bytes[start + 8] << 8) + (bytes[start + 9] << 16);
      canvas = [width, height];
    } else if (chunk === 'VP8 ' || chunk === 'VP8L') {
      if (frame) return null;
      frame = webpFrameDimensions(bytes, data, chunk, start, length);
      if (!frame) return null;
    }
    offset = end;
  }
  if (offset !== bytes.length || !frame || (canvas && canvas.some((size, index) => size !== frame[index]))) return null;
  return frame;
}

export function readAvatarImage(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new ApiError(400, invalidImage);

  const header = /^data:image\/(jpeg|webp);base64,/.exec(value);
  if (!header) throw new ApiError(400, invalidImage);
  if (value.length - header[0].length > avatarMaxEncodedLength) {
    throw new ApiError(413, 'Фотография должна занимать не более 200 КБ.');
  }

  const encoded = value.slice(header[0].length);
  if (encoded.length % 4 !== 0 || !/^[a-zA-Z\d+/]+={0,2}$/.test(encoded)) {
    throw new ApiError(400, invalidImage);
  }
  let decoded;
  try {
    decoded = atob(encoded);
  } catch {
    throw new ApiError(400, invalidImage);
  }
  if (decoded.length > avatarMaxBytes) throw new ApiError(413, 'Фотография должна занимать не более 200 КБ.');

  const format = header[1];
  const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
  const data = new DataView(bytes.buffer);
  const dimensions = format === 'jpeg' ? jpegDimensions(bytes, data) : webpDimensions(bytes, data);
  if (!dimensions || dimensions.some(size => size < 1)) throw new ApiError(400, invalidImage);
  if (dimensions.some(size => size > avatarMaxDimension)) throw new ApiError(400, 'Уменьшите фотографию до 512 × 512 пикселей.');

  return {bytes, extension: format === 'jpeg' ? 'jpg' : 'webp', contentType: 'image/' + format};
}

export async function uploadAvatar(env, image) {
  if (!image) return null;
  const unavailable = 'Не удалось сохранить фотографию. Попробуйте чуть позже.';
  if (!env.BUCKET) throw new ApiError(503, unavailable);

  const key = 'avatars/' + crypto.randomUUID() + '.' + image.extension;
  try {
    const stored = await env.BUCKET.put(key, image.bytes, {
      httpMetadata: {contentType: image.contentType},
      onlyIf: new Headers({'If-None-Match': '*'}),
    });
    if (stored === null) throw new Error('Avatar ID is already stored');
  } catch (error) {
    console.warn('MAI Spark avatar upload failed', error?.name);
    throw new ApiError(503, unavailable);
  }
  return '/' + key;
}

export async function discardUnreferencedAvatar(env, path) {
  const key = storedAvatarKey(path);
  if (!key || !env.BUCKET) return;

  try {
    const reference = await env.DB.prepare('SELECT 1 FROM mai_profiles WHERE avatar = ? LIMIT 1').bind(path).first();
    if (!reference) await env.BUCKET.delete(key);
  } catch (error) {
    console.warn('MAI Spark avatar cleanup failed', error?.name);
  }
}

export async function cleanUpFailedAvatarWrite(env, uploadedAvatar, error) {
  // A transport failure can hide a committed update. Remove only after known database rejection.
  const reason = (error?.message || '') + ' ' + (error?.cause?.message || '');
  if (/SQLITE_CONSTRAINT|constraint failed/i.test(reason)) {
    await discardUnreferencedAvatar(env, uploadedAvatar);
  }
}

export async function serveAvatar(request, env) {
  const method = request.method;
  const key = storedAvatarKey(new URL(request.url).pathname);
  const noCache = {'Cache-Control': 'no-store'};
  if (!key || (method !== 'GET' && method !== 'HEAD')) return new Response(null, {status: 404, headers: noCache});
  if (!env.BUCKET) return new Response(null, {status: 503, headers: noCache});

  let object;
  try {
    object = method === 'HEAD' ? await env.BUCKET.head(key) : await env.BUCKET.get(key);
  } catch (error) {
    console.warn('MAI Spark avatar read failed', error?.name);
    return new Response(null, {status: 503, headers: noCache});
  }
  if (!object) return new Response(null, {status: 404, headers: noCache});

  const headers = new Headers({
    'Cache-Control': 'public, max-age=86400, immutable',
    'Content-Type': key.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (object.httpEtag) headers.set('ETag', object.httpEtag);
  const etag = request.headers.get('If-None-Match');
  if (etag === '*' || (etag && etag === object.httpEtag)) {
    await object.body?.cancel?.().catch(() => undefined);
    return new Response(null, {status: 304, headers});
  }
  if (Number.isInteger(object.size)) headers.set('Content-Length', String(object.size));
  return new Response(method === 'HEAD' ? null : object.body, {headers});
}