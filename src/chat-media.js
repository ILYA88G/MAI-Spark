import {ApiError} from './profile-fields.js';

const photoLimit = 8 * 1024 * 1024;
const videoLimit = 20 * 1024 * 1024;
const requestLimit = videoLimit + 64 * 1024;
const contentTypes = new Map([
  ['image/jpeg', photoLimit],
  ['image/png', photoLimit],
  ['image/webp', photoLimit],
  ['image/gif', photoLimit],
  ['video/mp4', videoLimit],
  ['video/webm', videoLimit],
]);
const invalidFile = 'Выберите фото JPEG, PNG, WebP, GIF или видео MP4, WebM.';
const invalidForm = 'Не удалось прочитать вложение.';
const fileTooLarge = 'Фото должно занимать не более 8 МБ, видео — не более 20 МБ.';
const mediaUnavailable = 'Хранилище вложений временно недоступно.';
const missingMedia = 'Вложение не найдено.';
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

export function isChatMediaForm(request) {
  return /^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '');
}

async function readLimitedForm(request) {
  if (!request.body) throw new ApiError(400, invalidForm);
  if (Number(request.headers.get('Content-Length')) > requestLimit) {
    throw new ApiError(413, fileTooLarge);
  }
  let received = 0;
  let exceeded = false;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > requestLimit) {
        exceeded = true;
        controller.error(new ApiError(413, fileTooLarge));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const limited = request.body.pipeThrough(limiter, {preventCancel: true});
  try {
    return await new Response(limited, {
      headers: {'Content-Type': request.headers.get('Content-Type')},
    }).formData();
  } catch {
    throw exceeded ? new ApiError(413, fileTooLarge) : new ApiError(400, invalidForm);
  }
}

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function hasBytes(bytes, signature, offset = 0) {
  return signature.every((part, index) => bytes[offset + index] === part);
}

async function endsWithBytes(file, signature) {
  const end = new Uint8Array(await file.slice(-signature.length).arrayBuffer());
  return hasBytes(end, signature);
}

function mp4Signature(bytes, view, fileSize) {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return false;
  const length = view.getUint32(0);
  if (length < 16 || length > fileSize || length % 4 !== 0) return false;

  const compatible = /^(?:iso[m0-9]|mp4[12]|avc1|dash|M4V |MSNV|cmf[cfsv]|hvc1|hev1|av01)$/;
  if (compatible.test(ascii(bytes, 8, 4))) return true;
  for (let offset = 16; offset + 4 <= Math.min(length, bytes.length); offset += 4) {
    if (compatible.test(ascii(bytes, offset, 4))) return true;
  }
  return false;
}

function webmSignature(bytes) {
  if (!hasBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return false;
  // EBML DocType 0x4282, with a four-byte value containing the WebM format name.
  for (let offset = 5; offset + 7 <= bytes.length; offset += 1) {
    if (hasBytes(bytes, [0x42, 0x82, 0x84], offset) && ascii(bytes, offset + 3, 4) === 'webm') return true;
  }
  return false;
}

async function matchesFileSignature(file, contentType) {
  const bytes = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  const view = new DataView(bytes.buffer);
  switch (contentType) {
    case 'image/jpeg':
      return hasBytes(bytes, [0xff, 0xd8, 0xff]) && await endsWithBytes(file, [0xff, 0xd9]);
    case 'image/png':
      return bytes.length >= 33 && hasBytes(bytes, [137, 80, 78, 71, 13, 10, 26, 10]) &&
        view.getUint32(8) === 13 && ascii(bytes, 12, 4) === 'IHDR' &&
        await endsWithBytes(file, [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
    case 'image/webp':
      return bytes.length >= 20 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP' &&
        view.getUint32(4, true) + 8 === file.size &&
        ['VP8 ', 'VP8L', 'VP8X'].includes(ascii(bytes, 12, 4));
    case 'image/gif':
      return bytes.length >= 14 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6)) && await endsWithBytes(file, [0x3b]);
    case 'video/mp4':
      return mp4Signature(bytes, view, file.size);
    case 'video/webm':
      return webmSignature(bytes);
    default:
      return false;
  }
}

export async function readChatMediaForm(request) {
  const form = await readLimitedForm(request);
  const files = form.getAll('attachment');
  if (files.length !== 1 || !(files[0] instanceof Blob)) throw new ApiError(400, invalidFile);

  const file = files[0];
  const contentType = file.type.toLowerCase();
  const limit = contentTypes.get(contentType);
  if (!limit || !file.size) throw new ApiError(400, invalidFile);
  if (file.size > limit) throw new ApiError(413, fileTooLarge);
  if (!(await matchesFileSignature(file, contentType))) throw new ApiError(400, invalidFile);

  return {
    clientId: form.get('clientId'),
    text: form.get('text'),
    postId: form.get('postId'),
    attachment: {file, contentType, size: file.size},
  };
}

function objectKey(messageId) {
  return 'chat-media/' + messageId;
}

export async function storeChatMedia(env, messageId, attachment) {
  if (!env.BUCKET) throw new ApiError(503, mediaUnavailable);
  try {
    const stored = await env.BUCKET.put(objectKey(messageId), attachment.file, {
      onlyIf: new Headers({'If-None-Match': '*'}),
      httpMetadata: {contentType: attachment.contentType},
    });
    if (!stored) throw new Error('Chat media ID is already stored');
  } catch (error) {
    console.warn('MAI Spark chat media upload failed', error?.name);
    throw new ApiError(503, mediaUnavailable);
  }
}

export async function discardChatMedia(env, messageId) {
  if (!env.BUCKET) return;
  try {
    await env.BUCKET.delete(objectKey(messageId));
  } catch (error) {
    console.warn('MAI Spark chat media cleanup failed', error?.name);
  }
}

function requestedRange(value, size) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!parts || (!parts[1] && !parts[2])) return null;
  if (!parts[1]) {
    const length = Math.min(Number(parts[2]), size);
    return length ? {offset: size - length, length} : null;
  }

  const offset = Number(parts[1]);
  const end = parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1;
  return offset <= end ? {offset, length: end - offset + 1} : null;
}

export async function serveChatMedia(request, env, messageId, contentType, size) {
  const limit = contentTypes.get(contentType);
  if (!limit || !Number.isSafeInteger(size) || size <= 0 || size > limit) {
    throw new ApiError(404, missingMedia);
  }
  if (!env.BUCKET) throw new ApiError(503, mediaUnavailable);

  const headers = new Headers({
    ...privateHeaders,
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    ETag: '"' + messageId + '"',
  });
  const isHead = request.method === 'HEAD';
  const rangeHeader = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  let range;
  if (!isHead && rangeHeader && /^bytes\s*=/i.test(rangeHeader.trim()) &&
      (!ifRange || ifRange === headers.get('ETag'))) {
    range = requestedRange(rangeHeader, size);
    if (!range) {
      headers.set('Content-Range', 'bytes */' + size);
      return new Response(null, {status: 416, headers});
    }
  }

  let object;
  try {
    const key = objectKey(messageId);
    object = isHead ? await env.BUCKET.head(key) : await env.BUCKET.get(key, range ? {range} : undefined);
  } catch (error) {
    console.warn('MAI Spark chat media read failed', error?.name);
    throw new ApiError(503, mediaUnavailable);
  }
  if (!object || (!isHead && !object.body)) throw new ApiError(404, missingMedia);

  headers.set('Content-Length', String(range ? range.length : size));
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response(isHead ? null : object.body, {status: range ? 206 : 200, headers});
}