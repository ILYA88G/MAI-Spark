import { descriptionLimit, hasMinimumRegistrationAge, minimumRegistrationAge, moscowToday } from './auth-requirements.js';
import { bindDateInput, parseDateInput } from './date-input.js?v=1';

const passwordMinimum = 8;
const passwordMaximum = 128;

function checkedNickname(nickname, required) {
  if ((required || nickname) && (nickname.length < 2 || nickname.length > 32)) {
    throw new Error('Укажите ник длиной от 2 до 32 символов.');
  }
  return nickname;
}

function checkedEmail(form) {
  const email = form.elements.email.value.trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Укажите корректный адрес электронной почты.');
  }
  return email;
}

function checkedPassword(password) {
  if (password.length < passwordMinimum || password.length > passwordMaximum) {
    throw new Error(`Укажите пароль длиной от ${passwordMinimum} до ${passwordMaximum} символов.`);
  }
  return password;
}

function credentialsFrom(form, needsNickname = false) {
  const nickname = checkedNickname(form.elements.nickname.value.trim(), needsNickname);
  return { nickname, email: checkedEmail(form), password: checkedPassword(form.elements.password.value) };
}

export function createAuthUi({
  dialog, api, escapeHtml, openDialog, dialogActions, submitForm,
  choiceField, fieldValues, avatarField, roleCatalog, roleLengthLimit, skillOptions,
  avatarSubmission, telegramFields, telegramSubmission,
  onAuthenticated,
}) {
  const find = (selector, root = dialog) => root.querySelector(selector);
  let pending = false;
  const isCurrent = (form) => dialog.open && form.isConnected && dialog.contains(form);

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.querySelectorAll('form input[name="password"]').forEach((field) => {
      field.value = '';
    });
  });

  function authFields(prefill, { register = false } = {}) {
    const passwordId = register ? 'register-password' : 'login-password';
    const passwordInput = `<input id="${passwordId}" class="form-input" name="password" type="password" minlength="${passwordMinimum}" maxlength="${passwordMaximum}" autocomplete="${register ? 'new-password' : 'current-password'}" required>`;
    return `<div class="auth-fields">
      <label class="form-field"><span class="form-label">Ник ${register ? '*' : ''}</span>
        <input class="form-input" name="nickname" type="text" value="${escapeHtml(prefill.nickname)}" maxlength="32" autocomplete="nickname" ${register ? 'required' : 'aria-describedby="login-nickname-hint"'}>
        ${register ? '' : '<small class="form-hint" id="login-nickname-hint">Укажите ник, если на эту почту зарегистрировано несколько аккаунтов.</small>'}
      </label>
      ${register ? `<label class="form-field"><span class="form-label">Дата рождения *</span>
        <input class="form-input" name="birthDate" type="text" inputmode="numeric" autocomplete="bday" placeholder="ДД/ММ/ГГГГ" required>
        <small class="form-hint">Регистрация с ${minimumRegistrationAge} лет.</small>
      </label>` : ''}
      <label class="form-field"><span class="form-label">Электронная почта *</span>
        <input class="form-input" name="email" type="email" value="${escapeHtml(prefill.email)}" maxlength="254" autocomplete="email" required>
        ${register ? '<small class="form-hint">Подойдут Gmail, Яндекс Почта, Mail.ru и другие сервисы. Адрес виден только вам.</small>' : ''}
      </label>
      <div class="form-field"><label class="form-label" for="${passwordId}">Пароль *</label>
        ${register ? `${passwordInput}<small class="form-hint">От ${passwordMinimum} символов. Запомните или сохраните пароль. Восстановление по почте недоступно.</small>` : `
          <div class="password-input-wrap">${passwordInput}
            <button type="button" class="password-toggle" data-password-toggle aria-label="Показать пароль" aria-pressed="false" aria-controls="${passwordId}" title="Показать пароль">
              <svg aria-hidden="true" focusable="false"><use href="#i-eye"></use></svg>
            </button>
          </div>`}
      </div>
    </div>`;
  }

  function bindSubmit(form, run) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (pending || !isCurrent(form)) return;
      submitForm(form, async () => {
        pending = true;
        try {
          await run(form);
        } finally {
          pending = false;
        }
      });
    });
  }

  function signUp(prefill = {}) {
    if (pending) return;
    openDialog('Создать аккаунт', `<form data-register-form novalidate>
      ${authFields(prefill, { register: true })}
      ${choiceField('Роли *', 'roles', 6, roleLengthLimit, roleCatalog, [])}
      ${avatarField({ nickname: prefill.nickname })}
      <label class="form-field"><span class="form-label">О себе *</span><textarea class="form-input" name="description" maxlength="${descriptionLimit}" rows="3" placeholder="Чем занимаетесь и что хотите попробовать?" required></textarea><small class="form-hint">До ${descriptionLimit} символов.</small></label>
      ${choiceField('Личностные качества', 'skills', 10, 40, skillOptions, [])}
      ${telegramFields()}
      ${dialogActions('Зарегистрироваться')}
      <div class="auth-switch"><span>Уже есть аккаунт?</span> <button type="button" class="text-button" data-auth-switch>Войти</button></div>
    </form>`, { wide: true, dismissOnBackdrop: false });
    const form = find('[data-register-form]');
    find('[data-auth-switch]', form).addEventListener('click', () => signIn(readIdentity(form)));
    bindDateInput(form.elements.birthDate);
    bindSubmit(form, async (form) => {
      const identity = credentialsFrom(form, true);
      const birthDate = parseDateInput(form.elements.birthDate.value);
      if (!birthDate || birthDate > moscowToday()) throw new Error('Укажите существующую дату рождения в формате ДД/ММ/ГГГГ. Будущая дата недопустима.');
      if (!hasMinimumRegistrationAge(birthDate)) throw new Error(`Зарегистрироваться можно с ${minimumRegistrationAge} лет.`);
      const roles = fieldValues(form, 'roles');
      if (!roles.length) throw new Error('Выберите или добавьте хотя бы одну роль.');
      const description = form.elements.description.value.trim();
      if (!description) throw new Error('Добавьте короткое описание профиля.');
      const body = {
        ...identity,
        birthDate,
        roles,
        skills: fieldValues(form, 'skills'),
        description,
        ...avatarSubmission(form),
        ...telegramSubmission(form),
      };
      await api('auth/register', { method: 'POST', body });
      form.elements.password.value = '';
      await onAuthenticated(form);
    });
  }

  function readIdentity(form) {
    return { nickname: form.elements.nickname.value.trim(), email: form.elements.email.value.trim() };
  }

  function signIn(prefill = {}) {
    if (pending) return;
    openDialog('Войти в MAI Spark', `<form data-login-form novalidate>
      ${authFields(prefill)}
      ${dialogActions('Войти')}
      <div class="auth-switch"><span>Впервые в MAI Spark?</span> <button type="button" class="text-button" data-auth-switch>Создать аккаунт</button></div>
    </form>`);
    const form = find('[data-login-form]');
    find('[data-auth-switch]', form).addEventListener('click', () => signUp(readIdentity(form)));
    const password = form.elements.password;
    const toggle = find('[data-password-toggle]', form);
    toggle.addEventListener('mousedown', (event) => {
      if (event.button === 0 && password.ownerDocument.activeElement === password) event.preventDefault();
    });
    toggle.addEventListener('click', () => {
      const visible = password.type === 'password';
      const { selectionStart, selectionEnd, selectionDirection } = password;
      password.type = visible ? 'text' : 'password';
      password.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      toggle.setAttribute('aria-pressed', String(visible));
      toggle.title = visible ? 'Скрыть пароль' : 'Показать пароль';
      find('use', toggle).setAttribute('href', visible ? '#i-eye-off' : '#i-eye');
    });
    bindSubmit(form, async () => {
      const body = credentialsFrom(form, form.elements.nickname.required);
      try {
        await api('auth/login', { method: 'POST', body });
      } catch (error) {
        if (error.code === 'nickname_required') {
          form.elements.nickname.required = true;
          find('#login-nickname-hint', form).textContent = 'Для входа укажите ник вместе с почтой и паролем.';
        }
        throw error;
      }
      form.elements.password.value = '';
      await onAuthenticated(form);
    });
  }

  return { signUp, signIn };
}