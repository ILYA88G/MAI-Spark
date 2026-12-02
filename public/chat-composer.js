const draftKey = 'mai-spark-chat-drafts-v1:';
const images = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const videos = new Set(['video/mp4', 'video/webm']);
export const attachmentAccept = [...images, ...videos, '.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm'].join(',');

function storageKey(scope) {
  return draftKey + encodeURIComponent(scope);
}

export function newChatDraft(text = '', attempt = null) {
  return { text, attempt, revision: 0, attachment: null, pending: false, error: '' };
}

export function readChatDrafts(scope) {
  const drafts = new Map();
  let thread = '';
  if (!scope) return { drafts, thread };
  try {
    const snapshot = JSON.parse(sessionStorage.getItem(storageKey(scope)));
    thread = typeof snapshot?.thread === 'string' ? snapshot.thread : '';
    for (const [key, value] of snapshot?.drafts || []) {
      if (typeof key !== 'string' || !/^(?:thread|post|profile):/.test(key)) continue;
      const text = typeof value?.text === 'string' ? value.text : '';
      const attempt = typeof value?.attempt?.text === 'string' && typeof value.attempt.clientId === 'string'
        ? { text: value.attempt.text, clientId: value.attempt.clientId, file: null } : null;
      drafts.set(key, newChatDraft(text, attempt));
    }
  } catch {
    // This browser may restrict tab storage.
  }
  return { drafts, thread };
}

export function storeChatDrafts(scope, drafts, thread) {
  if (!scope) return;
  const values = [...drafts].flatMap(([key, draft]) => {
    const attempt = draft.attempt && !draft.attempt.file
      ? {text: draft.attempt.text, clientId: draft.attempt.clientId} : null;
    return draft.text || attempt ? [[key, {text: draft.text, attempt}]] : [];
  });
  try {
    if (!values.length && !thread) sessionStorage.removeItem(storageKey(scope));
    else sessionStorage.setItem(storageKey(scope), JSON.stringify({ drafts: values, thread }));
  } catch {
    // Drafts are still available in memory.
  }
}

export function clearChatDrafts(scope) {
  if (!scope) return;
  try { sessionStorage.removeItem(storageKey(scope)); } catch {}
}

export function attachmentKind(contentType) {
  if (images.has(contentType)) return 'image';
  if (videos.has(contentType)) return 'video';
  return '';
}

export function setAttachment(file) {
  const kind = attachmentKind(file.type);
  if (!kind || !file.size) throw new Error('Выберите фото JPG, PNG, WebP, GIF или видео MP4, WebM.');
  const maxMiB = kind === 'image' ? 8 : 20;
  if (file.size > maxMiB * 1024 * 1024) {
    throw new Error(kind === 'image' ? 'Фото должно быть не больше 8 МБ.' : 'Видео должно быть не больше 20 МБ.');
  }
  return { file, kind, url: URL.createObjectURL(file) };
}

export function releaseAttachment(attachment) {
  if (attachment) URL.revokeObjectURL(attachment.url);
}

export function mediaMarkup(attachment, conversationId, messageId) {
  const kind = attachmentKind(attachment?.contentType);
  const path = `/api/messages/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(messageId)}`;
  if (!kind || attachment.url !== path) return '';
  if (kind === 'video') {
    return `<video class="message-attachment" controls playsinline preload="metadata" src="${path}" aria-label="Видео в сообщении"></video>`;
  }
  return `<a class="message-attachment" href="${path}" target="_blank" rel="noopener noreferrer" aria-label="Открыть фото">
    <img src="${path}" loading="lazy" decoding="async" alt="Фото в сообщении"></a>`;
}

export function makeChatBody({ text, clientId, file }, postId) {
  if (!file) return { text, clientId, ...(postId ? { postId } : {}) };
  const body = new FormData();
  body.set('text', text);
  body.set('clientId', clientId);
  if (postId) body.set('postId', postId);
  body.set('attachment', file, file.name);
  return body;
}