const maximumDigits = 8;
const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;
const displayedDate = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/;

function digitsOf(value) {
  return value.normalize('NFKC').replace(/[^\d]/g, '');
}

function dateDigits(value) {
  let parts = isoDate.exec(value);
  if (parts) return parts[3] + parts[2] + parts[1];
  parts = displayedDate.exec(value);
  if (parts) return parts[1].padStart(2, '0') + parts[2].padStart(2, '0') + parts[3];
  return digitsOf(value);
}

function formatDigits(digits) {
  return digits.slice(0, 2) + (digits.length >= 2 ? '/' : '')
    + digits.slice(2, 4) + (digits.length >= 4 ? '/' : '') + digits.slice(4);
}

export function formatDateInput(value) {
  return formatDigits(dateDigits(String(value ?? '').trim().normalize('NFKC')).slice(0, maximumDigits));
}

export function parseDateInput(value) {
  const source = String(value ?? '').trim().normalize('NFKC');
  if (!isoDate.test(source) && !displayedDate.test(source) && !/^\d{8}$/.test(source)) return '';
  const digits = dateDigits(source);
  const date = `${digits.slice(4)}-${digits.slice(2, 4)}-${digits.slice(0, 2)}`;
  if (date.startsWith('0000')) return '';
  const normalized = new Date(date + 'T00:00:00Z');
  return !Number.isNaN(normalized.valueOf()) && normalized.toISOString().slice(0, 10) === date ? date : '';
}

function caretFor(value, digits) {
  let index = 0;
  while (index < value.length && digits > 0) {
    if (value[index] !== '/') digits -= 1;
    index += 1;
  }
  while (value[index] === '/') index += 1;
  return index;
}

function editDate(input, operation, text = '') {
  const value = input.value;
  const digits = digitsOf(value);
  const from = input.selectionStart ?? value.length;
  const to = input.selectionEnd ?? from;
  let start = digitsOf(value.slice(0, from)).length;
  let end = digitsOf(value.slice(0, to)).length;
  let inserted = '';

  if (operation === 'insert') {
    inserted = dateDigits(text.trim().normalize('NFKC'));
    if (!inserted) return { value, caret: from, selectionEnd: to };
    if (from === to && digits.length === maximumDigits) end = Math.min(maximumDigits, start + inserted.length);
    inserted = inserted.slice(0, Math.max(0, maximumDigits - (digits.length - end + start)));
  } else if (from === to) {
    if (operation === 'backward') start = Math.max(0, start - 1);
    else if (operation === 'forward') end = Math.min(digits.length, end + 1);
  }

  const formatted = formatDigits(digits.slice(0, start) + inserted + digits.slice(end));
  return { value: formatted, caret: caretFor(formatted, start + inserted.length) };
}

export function bindDateInput(input) {
  let deferred = null;

  function apply(edit, notify = true) {
    const changed = input.value !== edit.value;
    if (changed) input.value = edit.value;
    input.setSelectionRange(edit.caret, edit.selectionEnd ?? edit.caret);
    if (changed && notify) input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
  }

  function edit(event, operation, text) {
    const result = editDate(input, operation, text);
    deferred = null;
    if (event.cancelable) {
      event.preventDefault();
      apply(result);
    } else deferred = { inputType: event.inputType, result };
  }

  function normalize() {
    const value = formatDateInput(input.value);
    if (value === input.value) return;
    const selection = input.selectionStart ?? input.value.length;
    const digits = digitsOf(input.value.slice(0, selection)).length;
    apply({ value, caret: selection === input.value.length ? value.length : caretFor(value, digits) }, false);
  }

  input.value = formatDateInput(input.value);
  input.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Backspace') edit(event, 'backward');
    else if (event.key === 'Delete' && !event.shiftKey) edit(event, 'forward');
    else if (/^\d$/.test(event.key)) edit(event, 'insert', event.key);
  });
  input.addEventListener('beforeinput', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.inputType === 'deleteContentBackward') edit(event, 'backward');
    else if (event.inputType === 'deleteContentForward') edit(event, 'forward');
    else if (event.inputType === 'deleteByCut' || event.inputType === 'deleteByDrag') edit(event, 'range');
    else if (event.inputType === 'insertText' || event.inputType === 'insertReplacementText' || event.inputType === 'insertFromPaste') {
      const text = event.data ?? event.dataTransfer?.getData('text/plain');
      if (typeof text === 'string') edit(event, 'insert', text);
    }
  });
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain');
    if (typeof text === 'string') edit(event, 'insert', text);
  });
  input.addEventListener('input', (event) => {
    if (event.isComposing) return;
    const fallback = deferred;
    deferred = null;
    if (fallback && fallback.inputType === event.inputType) apply(fallback.result, false);
    else normalize();
  });
  input.addEventListener('compositionend', () => {
    deferred = null;
    normalize();
  });
}