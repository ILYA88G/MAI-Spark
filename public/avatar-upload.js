const sourceByteLimit = 15 * 1024 * 1024;
const encodedByteLimit = 200 * 1024;
const storedAvatarPattern = /^\/avatars\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:webp|jpg)$/;
const heicBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
export const defaultAvatarPath = '/assets/default-avatar.webp';

export function isUploadedAvatar(value) {
  return typeof value === 'string' && storedAvatarPattern.test(value);
}

async function sourceFormat(file) {
  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const matches = (offset, bytes) => bytes.every((byte, index) => header[offset + index] === byte);
  const text = (offset) => String.fromCharCode(...header.subarray(offset, offset + 4));
  if (matches(0, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (matches(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (text(0) === 'RIFF' && text(8) === 'WEBP') return 'webp';
  if (header.length < 16 || text(4) !== 'ftyp') return null;

  const boxEnd = Math.min(new DataView(header.buffer).getUint32(0), header.length);
  if (boxEnd < 16) return null;
  if (heicBrands.has(text(8))) return 'heic';
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    if (heicBrands.has(text(offset))) return 'heic';
  }
  return null;
}

async function loadImage(url) {
  const image = new Image();
  if (typeof image.decode === 'function') {
    image.src = url;
    await image.decode();
  } else {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
  }
  return image;
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function fileDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Не удалось подготовить фото.'));
    reader.readAsDataURL(blob);
  });
}

export async function prepareAvatarFile(file) {
  if (file.size > sourceByteLimit) throw new Error('Выберите фото размером до 15 МБ.');
  const format = await sourceFormat(file);
  if (!format) throw new Error('Выберите файл JPG, PNG, WebP или HEIC.');

  const expectedType = format === 'heic' && file.type === 'image/heif' ? file.type : 'image/' + format;
  const source = file.type === expectedType ? file : file.slice(0, file.size, expectedType);
  const url = URL.createObjectURL(source);
  try {
    const image = await loadImage(url).catch(() => {
      if (format === 'heic') {
        throw new Error('Браузер не смог открыть HEIC. Сохраните фото в JPG, PNG или WebP и загрузите снова.');
      }
      throw new Error('Не удалось открыть фото. Попробуйте другой файл.');
    });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error('Не удалось открыть фото.');
    const canvas = document.createElement('canvas');
    const sizes = new Set([512, 384, 256].map((size) => Math.min(side, size)));
    for (const size of sizes) {
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Не удалось подготовить фото в этом браузере.');
      context.imageSmoothingQuality = 'high';
      context.fillStyle = '#eef2eb';
      context.fillRect(0, 0, size, size);
      context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);

      for (const type of ['image/webp', 'image/jpeg']) {
        for (const quality of [0.9, 0.75, 0.6]) {
          const blob = await canvasBlob(canvas, type, quality);
          if (blob?.type !== type) break;
          if (blob.size && blob.size <= encodedByteLimit) return await fileDataUrl(blob);
        }
      }
    }
    throw new Error('Не удалось уменьшить фото до 200 КБ. Попробуйте другой файл.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function avatarUploadControls(hasStoredPhoto) {
  return `<div class="avatar-upload">
    <div class="avatar-upload-actions">
      <input class="avatar-file-input" data-avatar-file id="avatar-photo-input" type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif" aria-describedby="avatar-file-hint">
      <label class="button button-secondary avatar-file-label" for="avatar-photo-input">${hasStoredPhoto ? 'Заменить фото' : 'Загрузить фото'}</label>
      <button class="text-button avatar-clear" type="button" data-action="remove-avatar-photo" ${hasStoredPhoto ? '' : 'hidden'}>Удалить фото</button>
    </div>
    <p class="form-hint avatar-upload-hint" id="avatar-file-hint">JPG, PNG или WebP до 15 МБ. HEIC зависит от поддержки браузера.</p>
    <div class="avatar-upload-preview" data-avatar-preview hidden>
      <button class="avatar-choice" type="button" data-avatar="new-photo" data-avatar-draft aria-pressed="false" aria-label="Выбрать новое фото">
        <span class="avatar" aria-hidden="true"><img alt=""></span>
      </button>
      <span class="form-hint">Новое фото</span>
    </div>
    <p class="form-hint avatar-upload-status" data-avatar-status role="status" tabindex="-1"></p>
    <p class="form-error avatar-upload-error" id="avatar-file-error" data-avatar-error role="alert" hidden></p>
  </div>`;
}

export function createAvatarUpload(selectAvatar) {
  const drafts = new WeakMap();

  function getDraft(field) {
    if (!drafts.has(field)) {
      const draft = { image: '', pending: null };
      drafts.set(field, draft);
      field.addEventListener('keydown', (event) => handleEnter(event, field, draft));
    }
    return drafts.get(field);
  }

  function selectedAvatar(field) {
    return field.querySelector('[data-avatar][aria-pressed="true"]');
  }

  function submitAvatar(field) {
    const form = field.closest('form[data-avatar-enter-save]');
    if (!form || !field.closest('dialog')?.open) return;
    const submit = form.querySelector('button[type="submit"]');
    if (submit && !submit.disabled) form.requestSubmit(submit);
  }

  function handleEnter(event, field, draft) {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    const preview = target.closest('[data-avatar-draft]');
    const editing = field.closest('form[data-avatar-enter-save]');
    if (draft.pending && (preview || target.matches('[data-avatar-file], [data-avatar-status]'))) {
      event.preventDefault();
      if (!editing || event.repeat) return;
      draft.pending.saveWhenReady = true;
      field.querySelector('[data-avatar-status]').textContent = 'Фото будет сохранено после подготовки.';
      return;
    }
    if (!editing || !preview || !draft.image) return;
    event.preventDefault();
    if (event.repeat) return;
    selectAvatar(preview);
    submitAvatar(field);
  }

  function updateControls(field, draft) {
    const hasPhoto = draft.image || field.querySelector('[data-avatar-stored]');
    const clear = field.querySelector('[data-action="remove-avatar-photo"]');
    clear.hidden = !hasPhoto && !draft.pending;
    clear.textContent = draft.pending ? 'Отменить подготовку' : 'Удалить фото';
    field.querySelector('.avatar-file-label').textContent = hasPhoto ? 'Заменить фото' : 'Загрузить фото';
  }

  function showFileError(field, message = '') {
    const input = field.querySelector('[data-avatar-file]');
    const error = field.querySelector('[data-avatar-error]');
    error.textContent = message;
    error.hidden = !message;
    input.setAttribute('aria-invalid', String(Boolean(message)));
    input.setAttribute('aria-describedby', message ? 'avatar-file-hint avatar-file-error' : 'avatar-file-hint');
  }

  async function chooseFile(input) {
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    const field = input.closest('[data-avatar-field]');
    const draft = getDraft(field);
    const selection = selectedAvatar(field);
    const status = field.querySelector('[data-avatar-status]');
    const request = {};
    draft.pending = request;
    showFileError(field);
    status.textContent = 'Подготавливаем фото…';
    updateControls(field, draft);
    if (field.ownerDocument.activeElement === input) status.focus({ preventScroll: true });
    let saveWhenReady = false;
    try {
      const image = await prepareAvatarFile(file);
      if (draft.pending !== request || !field.isConnected || !field.closest('dialog')?.open) return;
      draft.image = image;
      const preview = field.querySelector('[data-avatar-preview]');
      preview.querySelector('img').src = image;
      preview.hidden = false;
      if (selectedAvatar(field) === selection) {
        const choice = preview.querySelector('[data-avatar-draft]');
        selectAvatar(choice);
        choice.focus();
        saveWhenReady = Boolean(request.saveWhenReady);
      }
      status.textContent = field.closest('form[data-avatar-enter-save]') && selectedAvatar(field)?.hasAttribute('data-avatar-draft')
        ? 'Фото готово. Нажмите Enter, чтобы сохранить анкету.'
        : 'Фото готово к сохранению.';
    } catch (error) {
      if (draft.pending !== request) return;
      status.textContent = '';
      showFileError(field, error.message || 'Не удалось подготовить фото.');
      if (field.ownerDocument.activeElement === status) input.focus({ preventScroll: true });
    } finally {
      if (draft.pending === request) {
        draft.pending = null;
        updateControls(field, draft);
      }
    }
    if (saveWhenReady) submitAvatar(field);
  }

  function removePhoto(button) {
    const field = button.closest('[data-avatar-field]');
    const draft = getDraft(field);
    const status = field.querySelector('[data-avatar-status]');
    const selection = selectedAvatar(field);
    showFileError(field);
    if (draft.pending) {
      draft.pending = null;
      status.textContent = 'Подготовка фото отменена.';
      updateControls(field, draft);
      if (button.hidden) field.querySelector('[data-avatar-file]').focus();
      return;
    }

    const stored = field.querySelector('[data-avatar-stored]');
    const preview = field.querySelector('[data-avatar-preview]');
    if (selection === stored || selection?.hasAttribute('data-avatar-draft')) {
      selectAvatar(field.querySelector('[data-avatar=""]'));
    }
    draft.image = '';
    preview.hidden = true;
    preview.querySelector('img').removeAttribute('src');
    stored?.remove();
    status.textContent = stored ? 'Фото будет удалено после сохранения.' : 'Новое фото удалено.';
    updateControls(field, draft);
    selectedAvatar(field)?.focus();
  }

  function submission(form) {
    const field = form.querySelector('[data-avatar-field]');
    const draft = getDraft(field);
    if (draft.pending) throw new Error('Дождитесь окончания подготовки фото или отмените её.');
    const choice = selectedAvatar(field);
    if (draft.image && choice?.hasAttribute('data-avatar-draft')) return { avatar: '', avatarImage: draft.image };
    return { avatar: choice?.dataset.avatar || '' };
  }

  return { chooseFile, removePhoto, submission };
}