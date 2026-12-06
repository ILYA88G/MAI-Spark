import { createAuthUi } from './auth-ui.js?v=7';
import { descriptionLimit } from './auth-requirements.js';
import { avatarUploadControls, createAvatarUpload, defaultAvatarPath, isUploadedAvatar } from './avatar-upload.js?v=3';
import { createMessages } from './messages.js?v=10';
import { roleCatalog } from './role-catalog.js';
import { createFeed } from './feed.js?v=2';
import { createTeamRoleFilter } from './team-role-filter.js?v=2';
import { createPeopleSearch } from './people.js?v=1';
import { createPortfolio } from './portfolio.js?v=2';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const normalize = (value) => String(value ?? '').trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');

const roleLengthLimit = 60;
const skillOptions = ['Ответственность', 'Коммуникабельность', 'Терпеливость', 'Трудолюбие', 'Инициативность', 'Внимательность'];
const avatarOptions = {
  orbit: { icon: '✦', name: 'Орбита' },
  bolt: { icon: 'ϟ', name: 'Молния' },
  plane: { icon: '✈︎', name: 'Самолёт' },
  star: { icon: '✧', name: 'Звезда' },
  code: { icon: '</>', name: 'Код' },
  rocket: { icon: '🚀', name: 'Ракета' },
};
const postTypes = {
  seeks_team: { label: 'Ищет команду', option: 'Ищу команду', className: 'type-team' },
  seeks_members: { label: 'Ищет участников', option: 'Ищу участников', className: 'type-members' },
};
const demos = [
  {
    id: 'demo-telemetry',
    type: 'seeks_team',
    author: { name: 'Лера Соколова', nickname: 'lera_orbit', avatar: 'orbit' },
    goal: 'Собрать команду для учебного пет-проекта',
    title: 'Визуализация полётной телеметрии',
    roles: ['Аналитик данных'],
    description: 'Хочу показать, как полётная телеметрия меняется от взлёта до посадки. Построим интерактивные графики высоты и скорости. Могу подготовить открытые данные для прототипа.',
  },
  {
    id: 'demo-runway',
    type: 'seeks_members',
    typeLabel: 'Ищет участника',
    author: { name: 'Илья Крылов', nickname: 'krylov_lab', avatar: 'plane' },
    goal: 'Найти участника для учебного прототипа',
    title: 'Тренажёр распознавания разметки ВПП',
    roles: ['Computer Vision'],
    capacity: 1,
    description: 'Делаю тренажёр по компьютерному зрению. Он будет выделять разметку взлётно-посадочной полосы на синтетических кадрах. Нужен человек, который поможет подготовить данные и сравнить способы распознавания.',
  },
].map((post) => ({ ...post, demo: true }));

const state = {
  view: 'feed',
  feedFilter: 'all',
  teamFilter: 'all',
  profile: null,
  status: 'loading',
  posts: [],
  postsStatus: 'loading',
  authMethod: null,
  sessionScope: null,
};
const publishIntentKey = 'mai-spark-publish-until';
let pendingPublish = false;
let pendingMessage = null;
let profileRequest;
let publicProfileRequest;

const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' });
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ru', { granularity: 'grapheme' }) : null;
const characters = (value) => graphemes ? Array.from(graphemes.segment(value), ({ segment }) => segment) : Array.from(value);
const firstCharacters = (value, count) => characters(value).slice(0, count).join('');
const sidebar = $('[data-sidebar-teams]');
const demoSidebar = sidebar?.innerHTML;
let postsVersion = 0;

function initials(nickname) {
  return firstCharacters(String(nickname || 'МАИ').replace(/^@/, ''), 2).toLocaleUpperCase('ru');
}

function avatarAppearance(avatar, nickname) {
  if (avatar === 'initials') return initials(nickname);
  const preset = Object.hasOwn(avatarOptions, avatar) ? avatarOptions[avatar] : null;
  return preset?.icon || firstCharacters(String(avatar || '').trim(), 3) || initials(nickname);
}

function avatarImageUrl(value) {
  if (typeof value !== 'string' || value.length > 500 || !/^https:\/\/[^/\\]/i.test(value)) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/\.$/, '');
    const labels = hostname.split('.');
    const domain = labels.at(-1);
    const publicHostname = hostname.length <= 253 && labels.length >= 2
      && labels.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
      && /^(?:[a-z]{2,63}|xn--[a-z\d-]{2,59})$/i.test(domain)
      && !['localhost', 'local', 'test', 'invalid', 'example', 'internal', 'home', 'lan'].includes(domain);
    if (!publicHostname || url.username || url.password || url.href.length > 500 || hostname === location.hostname.replace(/\.$/, '')) return null;
    return url.href;
  } catch {
    return null;
  }
}

function avatarSource(avatar) {
  if (!avatar) return defaultAvatarPath;
  if (avatar === '/assets/iluha-4k.webp' || isUploadedAvatar(avatar)) return avatar;
  return avatarImageUrl(avatar);
}

function avatarMarkup(avatar, nickname, extraClass = '') {
  const image = avatarSource(avatar);
  const content = image
    ? `<img data-avatar-image alt="" crossorigin="anonymous" referrerpolicy="no-referrer" src="${escapeHtml(image)}"><span hidden>${escapeHtml(initials(nickname))}</span>`
    : escapeHtml(avatarAppearance(avatar, nickname));
  return `<span class="avatar ${extraClass}" aria-hidden="true">${content}</span>`;
}

function tagList(terms) {
  return (terms || []).map((term) => `<span class="tag">${escapeHtml(term)}</span>`).join('');
}

function postTypeLabel(post) {
  return post.typeLabel || postTypes[post.type].label;
}

function typeBadge(post) {
  return `<span class="type-badge ${postTypes[post.type].className}">${escapeHtml(postTypeLabel(post))}</span>`;
}

function postTitle(post) {
  return post.openToProjects ? 'Ищу команду для любого проекта' : post.title;
}

function emptyState(title, message, action, label) {
  return `<div class="empty-state"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p>${
    action && label ? `<button class="button button-secondary" type="button" data-action="${action}">${label}</button>` : ''
  }</div>`;
}

function postMeta(post) {
  if (post.demo) return '<span class="team-card-date">Демо-объявление</span>';
  const date = new Date(post.createdAt);
  return Number.isNaN(date.valueOf()) ? '' : `<time class="team-card-date" datetime="${escapeHtml(post.createdAt)}">${dateFormat.format(date)}</time>`;
}

function postAuthorLabel(post) {
  return post.demo ? `${post.author.name} · ${post.author.nickname}` : post.author.nickname;
}

const publicProfileIdPattern = /^[a-f0-9]{32}$/;

function publicProfileUrl(publicId) {
  return publicProfileIdPattern.test(publicId || '') ? `#profile/${publicId}` : '';
}

function postAuthor(post) {
  const label = escapeHtml(postAuthorLabel(post));
  const url = publicProfileUrl(post.author.publicId);
  return `<div class="team-author">${avatarMarkup(post.author.avatar, post.author.nickname)}${url
    ? `<a class="team-author-name profile-author-link" href="${url}">${label}</a>`
    : `<strong class="team-author-name">${label}</strong>`}</div>`;
}

function recruitmentStatus(post) {
  if (post.type !== 'seeks_members') return '';
  const accepted = Number(post.acceptedCount) || 0;
  const capacity = Number.isInteger(post.capacity) && post.capacity > 0 ? post.capacity : null;
  const pending = Number(post.pendingCount) || 0;
  const label = capacity ? `Набрано ${accepted} из ${capacity}` : `Принято участников: ${accepted}`;
  return `<div class="recruitment-status${post.recruitmentClosed ? ' recruitment-closed' : ''}">
    <div><strong>${label}</strong>${post.recruitmentClosed ? '<span>Набор закрыт</span>' : ''}</div>
    ${capacity ? `<progress class="recruitment-progress" value="${Math.min(accepted, capacity)}" max="${capacity}" aria-label="${label}">${label}</progress>` : ''}
    ${pending ? `<small>Откликов на рассмотрении: ${pending}</small>` : ''}
  </div>`;
}

function postCard(post) {
  return `<article class="team-card">
    <header class="team-card-header">
      ${postAuthor(post)}
      ${typeBadge(post)}
    </header>
    <h3>${escapeHtml(postTitle(post))}</h3>
    ${post.openToProjects ? '' : `<p class="team-card-goal">${escapeHtml(post.goal)}</p>`}
    <div class="team-card-roles">${tagList(post.roles)}</div>
    ${recruitmentStatus(post)}
    <footer class="team-card-footer">${postMeta(post)}<div class="team-card-actions">
      <button type="button" class="text-button" data-post="${escapeHtml(post.id)}">Подробнее</button>
      ${post.owned ? `<button type="button" class="text-button team-delete-button" data-delete-post="${escapeHtml(post.id)}"
        aria-label="Удалить объявление «${escapeHtml(postTitle(post))}»">Удалить</button>` : ''}
    </div></footer>
  </article>`;
}

async function api(path, options = {}) {
  const isForm = options.body instanceof FormData;
  const response = await fetch(`/api/${path}`, {
    method: options.method || 'GET',
    headers: options.body && !isForm ? { 'Content-Type': 'application/json' } : {},
    body: isForm ? options.body : options.body ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
    signal: options.signal,
  }).catch((error) => {
    if (error.name === 'AbortError') throw error;
    throw new Error('Не удалось подключиться. Проверьте интернет и повторите.');
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) {
    const message = payload.error || 'Сервис временно недоступен. Попробуйте ещё раз.';
    const error = new Error(message);
    error.code = payload.code;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function setFilter(buttons, key, value) {
  buttons.forEach((button) => {
    const selected = button.dataset[key] === value;
    button.classList.toggle('is-active', selected);
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function renderFeed() {
  setFilter($$('[data-feed-filter]'), 'feedFilter', state.feedFilter);
  const cards = $$('[data-news-category]');
  cards.forEach((card) => {
    card.hidden = state.feedFilter !== 'all' && !card.dataset.newsCategory.split(/\s+/).includes(state.feedFilter);
  });
  const empty = $('[data-feed-empty]');
  if (empty) empty.hidden = $('[data-news-grid]').dataset.loaded !== 'true' || cards.some((card) => !card.hidden);
}

function refreshTeamRoles() {
  teamRoleFilter.updateRoles([...state.posts, ...demos].flatMap((post) => post.roles));
}

function renderTeams() {
  setFilter($$('[data-team-filter]'), 'teamFilter', state.teamFilter);
  const list = $('[data-team-list]');
  if (!list) return;
  const projectQuery = normalize($('[data-team-search]')?.value);
  const projectWords = projectQuery ? projectQuery.split(/\s+/) : [];
  const types = { team: 'seeks_team', members: 'seeks_members' };
  const filterType = types[state.teamFilter] || state.teamFilter;
  const matches = [...state.posts, ...demos].filter((post) => {
    if (state.teamFilter !== 'all' && post.type !== filterType) return false;
    if (!teamRoleFilter.matches(post.roles)) return false;
    const title = normalize(postTitle(post));
    return projectWords.every((word) => title.includes(word));
  });
  const networkStatus = state.postsStatus === 'error'
    ? '<p class="list-status" role="status">Не удалось загрузить объявления. <button type="button" class="text-button" data-action="reload-posts">Повторить</button></p>'
    : '';
  list.innerHTML = networkStatus + (matches.length ? matches.map(postCard).join('')
    : emptyState('Ничего не найдено', 'Попробуйте изменить запрос или сбросить фильтры.', 'clear-teams', 'Сбросить фильтры'));
}

function renderSidebar() {
  if (!sidebar) return;
  if (!state.posts.length) {
    if (sidebar.innerHTML !== demoSidebar) sidebar.innerHTML = demoSidebar;
    return;
  }
  sidebar.innerHTML = [...state.posts, ...demos].slice(0, 3).map((post) => `
    <button type="button" class="sidebar-item" data-post="${escapeHtml(post.id)}">
      ${avatarMarkup(post.author.avatar, post.author.nickname, 'sidebar-avatar')}
      <span class="sidebar-item-content">
        <span class="sidebar-meta">${escapeHtml(post.author.nickname)} <span>· ${escapeHtml(postTypeLabel(post))}</span>${post.demo ? '<span class="sidebar-demo"> · Демо</span>' : ''}</span>
        <strong>${escapeHtml(postTitle(post))}</strong>
        <span class="sidebar-role">${escapeHtml(post.roles.join(' · '))}</span>
      </span>
      <svg class="sidebar-chevron" aria-hidden="true"><use href="#i-chevron"></use></svg>
    </button>
  `).join('');
}

function profileIdentity(profile) {
  return `${avatarMarkup(profile.avatar, profile.nickname, 'avatar-large')}
    <div class="profile-card-details"><h2>${escapeHtml(profile.nickname)}</h2>${profile.description
      ? `<p class="preserve-lines">${escapeHtml(profile.description)}</p>` : ''}</div>`;
}

function profileTraits(profile) {
  return `<div class="profile-group"><h3>Роли</h3><div class="tag-list">${tagList(profile.roles)}</div></div>
    ${profile.skills.length ? `<div class="profile-group"><h3>Личностные качества</h3><div class="tag-list">${tagList(profile.skills)}</div></div>` : ''}`;
}

function profileTelegram(username, visibility = '') {
  if (!username) return '';
  return `<div class="profile-group"><h3>Telegram</h3>
    <strong class="profile-telegram">@${escapeHtml(username)}</strong>
    ${visibility ? `<p class="form-hint">${visibility}</p>` : ''}</div>`;
}

function renderProfile() {
  const container = $('[data-profile-summary]');
  if (!container) return;
  const postsContainer = $('[data-profile-posts]');
  const profile = state.profile;
  if (!profile) {
    postsContainer.hidden = true;
    postsContainer.replaceChildren();
    if (state.status === 'guest') {
      container.innerHTML = `<div class="empty-state"><h3>Войдите в MAI Spark</h3>
        <p>Аккаунт нужен, чтобы создать анкету и публиковать объявления.</p>
        <div class="auth-account-actions"><button type="button" class="button button-primary" data-action="sign-up">Создать аккаунт</button>
        <button type="button" class="button button-secondary" data-action="sign-in">Войти</button></div></div>`;
      return;
    }
    const content = {
      loading: ['Загружаем анкету', 'Это займёт несколько секунд.'],
      error: ['Не удалось загрузить анкету', 'Проверьте подключение и повторите.', 'reload-profile', 'Повторить'],
      ready: ['Расскажите о себе', 'Выберите роль и укажите ник. Анкета нужна, чтобы публиковать объявления.', 'edit-profile', 'Заполнить анкету'],
    };
    container.innerHTML = emptyState(...content[state.status]);
    return;
  }
  const ownPosts = state.posts.filter((post) => post.owned);
  const publicUrl = publicProfileUrl(profile.publicId);
  const birthDate = /^\d{4}-\d{2}-\d{2}$/.test(profile.birthDate || '') ? profile.birthDate.split('-').reverse().join('/') : '';
  const signOut = state.authMethod === 'legacy'
    ? '<a class="button button-secondary" href="/signout-with-chatgpt?return_to=%2F" target="_top">Выйти</a>'
    : '<button type="button" class="button button-secondary" data-action="sign-out">Выйти</button>';
  container.innerHTML = `
    <article class="profile-card">
      <div class="profile-card-head">
        ${profileIdentity(profile)}
        <div class="auth-account-actions">
          <button type="button" class="button button-secondary" data-action="edit-profile">Редактировать</button>
          ${publicUrl ? `<a class="button button-secondary" href="${publicUrl}">Публичный профиль</a>` : ''}
          ${signOut}
        </div>
      </div>
      ${profileTraits(profile)}
      ${profileTelegram(profile.telegram, profile.shareTelegram ? 'Виден всем в публичном профиле.' : 'Виден только вам.')}
      ${profile.email || birthDate ? `<div class="profile-group"><h3>Данные аккаунта</h3>
        <dl class="auth-private-fields">${profile.email ? `<div><dt>Почта</dt><dd>${escapeHtml(profile.email)}</dd></div>` : ''}
        ${birthDate ? `<div><dt>Дата рождения</dt><dd>${escapeHtml(birthDate)}</dd></div>` : ''}</dl>
        <p class="form-hint">Эти данные видны только вам.</p></div>` : ''}
    </article>`;
  postsContainer.hidden = false;
  postsContainer.innerHTML = `<h2>Мои объявления</h2><div class="team-grid">
      ${ownPosts.length ? ownPosts.map(postCard).join('') : emptyState('Здесь появятся ваши объявления', 'Расскажите, кого ищете или к какому проекту хотите присоединиться.', 'publish', 'Создать объявление')}
    </div>`;
}

async function loadPublicProfile(publicId) {
  if (publicProfileRequest?.id === publicId) return;
  publicProfileRequest?.controller.abort();
  const controller = new AbortController();
  publicProfileRequest = { id: publicId, controller };
  const container = $('[data-public-profile-summary]');
  container.innerHTML = '<p>Загружаем профиль…</p>';
  try {
    const { profile } = await api(`profiles/${publicId}`, { signal: controller.signal });
    if (controller.signal.aborted) return;
    publicProfileRequest.profile = profile;
    renderPublicProfile();
  } catch (error) {
    if (controller.signal.aborted) return;
    container.innerHTML = error.status === 404
      ? emptyState('Профиль не найден', 'Проверьте ссылку на профиль.')
      : emptyState('Не удалось загрузить профиль', 'Проверьте подключение и повторите.', 'reload-public-profile', 'Повторить');
  }
}

function renderPublicProfile() {
  const profile = publicProfileRequest?.profile;
  if (!profile) return;
  const canMessage = profile.publicId !== state.profile?.publicId;
  if (publicProfileRequest.canMessage === canMessage) return;
  publicProfileRequest.canMessage = canMessage;
  $('[data-public-profile-summary]').innerHTML = `<article class="profile-card">
    <div class="profile-card-head">${profileIdentity(profile)}
      ${canMessage ? `<button type="button" class="button primary" data-action="message-profile">
        <svg aria-hidden="true"><use href="#i-message"></use></svg>Написать</button>` : ''}
    </div>
    ${profileTraits(profile)}${profileTelegram(profile.telegram)}
  </article>`;
}

function loadProfile() {
  if (profileRequest) return profileRequest;
  state.status = 'loading';
  renderProfile();
  profileRequest = api('profile').then((response) => {
    state.profile = response.profile;
    state.status = response.authenticated ? 'ready' : 'guest';
    state.authMethod = response.authMethod || null;
    state.sessionScope = response.sessionScope || null;
  }).catch(() => {
    state.status = 'error';
  }).finally(() => {
    profileRequest = null;
    renderProfile();
    renderPublicProfile();
    messages.setSession(state.status === 'ready' && !state.profile ? 'profile' : state.status, state.sessionScope);
    syncProfileTools();
  });
  return profileRequest;
}

async function loadPosts() {
  const version = ++postsVersion;
  state.postsStatus = 'loading';
  try {
    const { posts } = await api('posts');
    if (version !== postsVersion) return;
    state.posts = posts;
    state.postsStatus = 'ready';
  } catch {
    if (version !== postsVersion) return;
    state.postsStatus = 'error';
  }
  refreshTeamRoles();
  renderTeams();
  renderSidebar();
  renderProfile();
}

const pages = new Set(['feed', 'teams', 'people', 'profile', 'messages', 'public-profile']);

function showView(page, { updateUrl = true, focus = false } = {}) {
  if (!pages.has(page)) return;
  const changed = page !== state.view;
  state.view = page;
  if (page !== 'public-profile') {
    publicProfileRequest?.controller.abort();
    publicProfileRequest = null;
  }
  const views = $$('[data-view]');
  views.forEach((view) => { view.hidden = view.dataset.view !== page; });
  if (page !== 'teams') teamRoleFilter.close();
  if (changed && page === 'people') people.search();
  if (changed && page === 'teams' && state.postsStatus === 'ready') loadPosts();
  if (changed && page === 'profile') portfolio.refresh();
  messages.setVisible(page === 'messages');
  $$('[data-page]').forEach((link) => {
    const active = link.dataset.page === page;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (updateUrl && location.hash !== `#${page}`) history.pushState(null, '', `#${page}`);
  if (changed && focus) {
    const view = views.find((item) => item.dataset.view === page);
    const heading = view && $('h1', view);
    window.scrollTo(0, 0);
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
}

function processHash() {
  const page = location.hash.slice(1);
  const publicId = page.startsWith('profile/') ? page.slice(8) : '';
  if (publicProfileUrl(publicId)) {
    if (dialog.open) dialog.close();
    showView('public-profile', { updateUrl: false, focus: true });
    loadPublicProfile(publicId);
    return;
  }
  if (page.startsWith('verify=')) {
    history.replaceState(null, '', '#profile');
    showView('profile', { updateUrl: false, focus: true });
    return;
  }
  showView(pages.has(page) && page !== 'public-profile' ? page : 'feed', { updateUrl: false });
}

const dialog = document.createElement('dialog');
dialog.className = 'site-dialog';
dialog.setAttribute('aria-labelledby', 'spark-dialog-title');
document.body.append(dialog);
let opener;
let toastTimeout;
let dismissDialogOnBackdrop = true;

function openDialog(title, body, { wide = false, dismissOnBackdrop = true } = {}) {
  if (!dialog.open) opener = document.activeElement;
  dismissDialogOnBackdrop = dismissOnBackdrop;
  dialog.classList.toggle('site-dialog-wide', wide);
  dialog.innerHTML = `<div class="dialog-inner">
    <header class="dialog-header"><h2 id="spark-dialog-title" tabindex="-1">${escapeHtml(title)}</h2>
    <button type="button" class="dialog-close icon-button" data-action="close-dialog" aria-label="Закрыть">×</button></header>
    <div class="dialog-body">${body}</div>
  </div>`;
  if (!dialog.open) dialog.showModal();
  $('#spark-dialog-title', dialog).focus();
}

dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (state.view === 'messages' && document.activeElement?.closest('[data-messages-root]')) {
    opener = null;
    return;
  }
  if (opener instanceof HTMLElement && opener.isConnected && !opener.closest('[hidden]')) {
    opener.focus();
  } else {
    const heading = $(`[data-view="${state.view}"] h1`);
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
  opener = null;
});

dialog.addEventListener('click', (event) => {
  if (event.target === dialog && dismissDialogOnBackdrop) dialog.close();
});

function notify(message) {
  let toast = $('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    document.body.append(toast);
  }
  toast.hidden = false;
  toast.textContent = message;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3600);
}

function setFormError(form, message) {
  const error = $('[data-form-error]', form);
  error.textContent = message;
  error.hidden = !message;
  if (message) error.focus();
}

function choiceField(label, name, limit, maxLength, options, selectedValues) {
  const choices = name === 'roles' ? roleChoices(options, selectedValues) : `<div class="choice-list" data-custom-choices>
    ${[...new Set([...options, ...selectedValues])].map((term) => choiceChip(term, selectedValues.includes(term))).join('')}</div>`;
  return `<fieldset class="form-field" data-choice-field="${name}" data-limit="${limit}">
    <legend class="form-label">${label}</legend>
    ${choices}
    <div class="custom-choice"><input class="form-input" type="text" aria-label="Свой вариант: ${label}" placeholder="Свой вариант" maxlength="${maxLength}">
    <button type="button" class="button button-secondary" data-action="add-choice">Добавить</button></div>
  </fieldset>`;
}

function selectedRoleButtons(roles) {
  return roles.map((role) => `<button type="button" class="choice-chip" data-remove-choice="${escapeHtml(role)}"
    aria-label="Убрать роль ${escapeHtml(role)}">${escapeHtml(role)} <span aria-hidden="true">×</span></button>`).join('');
}

function roleChoices(catalog, selectedValues) {
  const knownRoles = new Set(catalog.flatMap((group) => group.roles));
  const customRoles = selectedValues.filter((role) => !knownRoles.has(role));
  return `<div class="role-selected" data-selected-roles ${selectedValues.length ? '' : 'hidden'}><span class="form-hint">Выбранные роли</span>
    <div class="choice-list">${selectedRoleButtons(selectedValues)}</div></div>
    <input class="form-input role-search" type="search" data-role-search aria-label="Найти роль в каталоге" placeholder="Поиск по ролям и направлениям">
    <div class="role-groups">${catalog.map((group, index) => `<details class="role-group" data-role-group="${escapeHtml(group.label)}" ${index === 0 ? 'data-first-role-group open' : ''}>
      <summary class="role-group-label">${escapeHtml(group.label)}</summary>
      <div class="choice-list">${group.roles.map((role) => choiceChip(role, selectedValues.includes(role))).join('')}</div>
    </details>`).join('')}</div>
    <p class="form-hint role-empty" data-role-empty hidden>В каталоге нет такой роли. Можно добавить свой вариант.</p>
    <div class="choice-list" data-custom-choices ${customRoles.length ? '' : 'hidden'}>${customRoles.map((role) => choiceChip(role, true)).join('')}</div>`;
}

function choiceChip(term, selected) {
  return `<button type="button" class="choice-chip" data-choice="${escapeHtml(term)}" aria-pressed="${selected}">${escapeHtml(term)}</button>`;
}

function selectedChoices(field) {
  return $$('[data-choice][aria-pressed="true"]', field).map((item) => item.dataset.choice);
}

function updateSelectedRoles(field) {
  const container = $('[data-selected-roles]', field);
  if (!container) return;
  const roles = selectedChoices(field);
  container.hidden = !roles.length;
  $('.choice-list', container).innerHTML = selectedRoleButtons(roles);
}

function filterRoles(input) {
  const field = input.closest('[data-choice-field]');
  const query = normalize(input.value).split(/\s+/).filter(Boolean);
  let anyMatch = false;
  for (const group of $$('[data-role-group]', field)) {
    const groupName = normalize(group.dataset.roleGroup);
    let groupMatch = false;
    for (const button of $$('[data-choice]', group)) {
      const label = `${groupName} ${normalize(button.dataset.choice)}`;
      const matches = query.every((word) => label.includes(word));
      button.hidden = !matches;
      if (matches) groupMatch = true;
    }
    group.hidden = !groupMatch;
    group.open = query.length ? groupMatch : group.hasAttribute('data-first-role-group');
    if (groupMatch) anyMatch = true;
  }
  $('[data-role-empty]', field).hidden = anyMatch;
}

function toggleChoice(button) {
  const field = button.closest('[data-choice-field]');
  const active = button.getAttribute('aria-pressed') === 'true';
  if (!active && selectedChoices(field).length >= Number(field.dataset.limit)) {
    setFormError(field.closest('form'), `Можно выбрать до ${field.dataset.limit} вариантов в этом поле.`);
    return;
  }
  button.setAttribute('aria-pressed', String(!active));
  updateSelectedRoles(field);
  setFormError(field.closest('form'), '');
}

function removeSelectedRole(button) {
  const field = button.closest('[data-choice-field]');
  const choice = $$('[data-choice][aria-pressed="true"]', field).find((item) => item.dataset.choice === button.dataset.removeChoice);
  if (choice) toggleChoice(choice);
  $('[data-role-search]', field)?.focus();
}

function addChoice(field) {
  const input = $('.custom-choice input', field);
  const term = input.value.trim();
  if (!term) {
    input.focus();
    return;
  }
  const existing = $$('[data-choice]', field).find((item) => normalize(item.dataset.choice) === normalize(term));
  if (!existing && selectedChoices(field).length >= Number(field.dataset.limit)) {
    setFormError(field.closest('form'), `Можно выбрать до ${field.dataset.limit} вариантов в этом поле.`);
    return;
  }
  if (existing) {
    if (existing.getAttribute('aria-pressed') !== 'true') toggleChoice(existing);
    if (existing.getAttribute('aria-pressed') !== 'true') return;
  } else {
    const customChoices = $('[data-custom-choices]', field);
    customChoices.hidden = false;
    customChoices.insertAdjacentHTML('beforeend', choiceChip(term, true));
    updateSelectedRoles(field);
    setFormError(field.closest('form'), '');
  }
  input.value = '';
  input.focus();
}

function avatarChoice(id, name, selected, nickname) {
  const content = avatarSource(id) ? avatarMarkup(id, nickname) : escapeHtml(avatarAppearance(id, nickname));
  const stored = isUploadedAvatar(id) ? 'data-avatar-stored' : '';
  return `<button type="button" class="avatar-choice" data-avatar="${escapeHtml(id)}" ${stored} aria-label="${escapeHtml(name)}" title="${escapeHtml(name)}" aria-pressed="${selected}">${content}</button>`;
}

function avatarField(profile) {
  const selected = profile.avatar ?? '';
  const stored = isUploadedAvatar(selected);
  const custom = selected && selected !== 'initials' && !Object.hasOwn(avatarOptions, selected);
  return `<fieldset class="form-field" data-avatar-field>
    <legend class="form-label">Аватар</legend>
    <div class="avatar-options">
      ${avatarChoice('', 'Стандартный аватар', !selected, profile.nickname)}
      ${avatarChoice('initials', 'Инициалы', selected === 'initials', profile.nickname)}
      ${Object.entries(avatarOptions).map(([id, { name }]) => avatarChoice(id, name, selected === id)).join('')}
      ${custom ? avatarChoice(selected, stored ? 'Загруженное фото' : 'Свой аватар', true, profile.nickname) : ''}
    </div>
    ${avatarUploadControls(stored)}
    <div class="custom-choice"><input class="form-input" data-avatar-input type="text" maxlength="500" aria-label="Свой аватар" placeholder="До 3 символов или HTTPS-ссылка">
      <button class="button button-secondary" type="button" data-action="add-avatar">Добавить</button></div>
  </fieldset>`;
}

function selectAvatar(choice) {
  $$('[data-avatar]', choice.closest('[data-avatar-field]')).forEach((button) => {
    button.setAttribute('aria-pressed', String(button === choice));
  });
}

function addAvatar() {
  const field = $('[data-avatar-input]', dialog);
  const raw = field.value.trim();
  if (!raw) {
    field.focus();
    return;
  }
  const form = field.closest('form');
  const image = avatarImageUrl(raw);
  if (!image && (characters(raw).length > 3 || raw.length > 40)) {
    setFormError(form, 'Введите до трёх символов или HTTPS-ссылку на изображение.');
    return;
  }
  const value = image || raw;
  let choice = $$('[data-avatar]', dialog).find((item) => item.dataset.avatar === value);
  if (!choice) {
    const options = $('.avatar-options', dialog);
    options.insertAdjacentHTML('beforeend', avatarChoice(value, 'Свой аватар', true, form.elements.nickname.value));
    choice = options.lastElementChild;
  }
  selectAvatar(choice);
  setFormError(form, '');
  field.value = '';
  choice.focus();
}

function telegramFields(profile = {}) {
  const username = profile.telegram ? '@' + profile.telegram : '';
  return `<label class="form-field telegram-field"><span class="form-label">Telegram</span>
      <input class="form-input" name="telegram" type="text" value="${escapeHtml(username)}" maxlength="64" placeholder="@nickname" autocomplete="off" spellcheck="false">
    </label>
    <fieldset class="profile-visibility"><label class="profile-visibility-row">
      <input type="checkbox" name="shareTelegram" ${profile.shareTelegram ? 'checked' : ''}>
      <span class="profile-visibility-copy"><strong>Показывать Telegram в публичном профиле</strong>
        <small class="form-hint">По умолчанию ваш Telegram виден только вам.</small></span>
    </label></fieldset>`;
}

function telegramSubmission(form) {
  return {
    telegram: form.elements.telegram.value.trim(),
    shareTelegram: form.elements.shareTelegram.checked,
  };
}

function dialogActions(submitLabel) {
  return `<p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p>
    <div class="dialog-actions"><button class="button button-secondary" type="button" data-action="close-dialog">Отмена</button>
    <button class="button button-primary" type="submit">${submitLabel}</button></div>`;
}

function profileForm(continueToPost = false) {
  const profile = state.profile || {};
  openDialog(profile.nickname ? 'Редактировать анкету' : 'Создать анкету', `
    <form data-profile-form${profile.nickname ? ' data-avatar-enter-save' : ''}>
      ${continueToPost ? '<p class="form-hint">Анкета нужна для публикации первого объявления.</p>' : ''}
      <label class="form-field"><span class="form-label">Ник *</span><input class="form-input" name="nickname" type="text" value="${escapeHtml(profile.nickname)}" required minlength="2" maxlength="32" autocomplete="nickname"></label>
      ${avatarField(profile)}
      <label class="form-field"><span class="form-label">О себе</span><textarea class="form-input" name="description" rows="3" maxlength="${descriptionLimit}" placeholder="Чем занимаетесь и что хотите попробовать?">${escapeHtml(profile.description)}</textarea><small class="form-hint">До ${descriptionLimit} символов.</small></label>
      ${choiceField('Роли *', 'roles', 6, roleLengthLimit, roleCatalog, profile.roles || [])}
      ${choiceField('Личностные качества', 'skills', 10, 40, skillOptions, profile.skills || [])}
      ${telegramFields(profile)}
      ${dialogActions(continueToPost ? 'Сохранить и продолжить' : 'Сохранить анкету')}
    </form>`, { wide: true, dismissOnBackdrop: false });
  $('[data-profile-form]', dialog).addEventListener('submit', (event) => saveProfile(event, continueToPost));
}

function fieldValues(form, name) {
  return selectedChoices($(`[data-choice-field="${name}"]`, form));
}

async function submitForm(form, run) {
  setFormError(form, '');
  const submit = $('button[type="submit"]', form);
  if (submit.disabled) return;
  submit.disabled = true;
  form.setAttribute('aria-busy', 'true');
  try {
    await run();
  } catch (error) {
    setFormError(form, error.message);
  } finally {
    submit.disabled = false;
    form.removeAttribute('aria-busy');
  }
}

async function saveProfile(event, continueToPost) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = new FormData(form);
  const roles = fieldValues(form, 'roles');
  if (!roles.length) return setFormError(form, 'Выберите или добавьте хотя бы одну роль.');
  await submitForm(form, async () => {
    const body = {
      nickname: input.get('nickname').trim(),
      description: input.get('description').trim(),
      roles,
      skills: fieldValues(form, 'skills'),
      ...avatarUploads.submission(form),
      ...telegramSubmission(form),
    };
    const { profile } = await api('profile', { method: 'PUT', body });
    state.profile = { ...state.profile, ...profile };
    state.status = 'ready';
    messages.setSession('ready', state.sessionScope);
    syncProfileTools();
    state.posts = state.posts.map((post) => post.owned ? { ...post,
      roles: post.type === 'seeks_team' ? profile.roles : post.roles,
      author: {
        nickname: profile.nickname,
        avatar: profile.avatar,
        publicId: profile.publicId,
      },
    } : post);
    renderProfile();
    renderTeams();
    renderSidebar();
    loadPosts();
    if (!form.isConnected || !dialog.open) return;
    if (continueToPost) postForm();
    else if (pendingMessage) resumeMessages();
    else {
      dialog.close();
      notify('Анкета сохранена');
    }
  });
}

function postForm(post = null) {
  const type = post?.type || 'seeks_team';
  const memberRoles = post?.type === 'seeks_members' ? post.roles : [];
  openDialog(post ? 'Редактировать объявление' : 'Создать объявление', `
    <form data-post-form>
      <fieldset class="form-field"><legend class="form-label">Тип объявления *</legend>
        <div class="segmented-control">${Object.entries(postTypes).map(([value, config]) =>
          `<label><input type="radio" name="type" value="${value}" ${type === value ? 'checked' : ''} required><span>${config.option}</span></label>`
        ).join('')}</div>
      </fieldset>
      <div data-project-flexibility><label class="project-flexibility">
        <input type="checkbox" name="openToProjects" ${post?.openToProjects ? 'checked' : ''}>
        <span>Подойдёт любой проект</span>
      </label></div>
      <label class="form-field" data-project-detail><span class="form-label">Цель *</span><input class="form-input" name="goal" type="text" value="${escapeHtml(post?.goal)}" minlength="2" maxlength="180" placeholder="Например, команда для пет-проекта по ML"></label>
      <label class="form-field" data-project-detail><span class="form-label">Название проекта или мероприятия *</span><input class="form-input" name="title" type="text" value="${escapeHtml(post?.title)}" minlength="2" maxlength="100"></label>
      <div class="form-field" data-seeker-roles><span class="form-label">Ваши роли</span>
        <div class="tag-list">${tagList(state.profile?.roles)}</div><small class="form-hint">В объявлении будут показаны роли из вашего профиля.</small>
      </div>
      ${choiceField('Кого ищете *', 'roles', 8, roleLengthLimit, roleCatalog, memberRoles)}
      <label class="form-field" data-recruitment-capacity><span class="form-label">Сколько участников набираете *</span>
        <input class="form-input" type="number" inputmode="numeric" name="capacity" min="${Math.max(1, Number(post?.acceptedCount) || 0)}" max="100" step="1" value="${post?.capacity ?? Math.max(1, Number(post?.acceptedCount) || 0)}">
        <small class="form-hint">Когда все места заняты, приём откликов закроется автоматически.</small>
      </label>
      <label class="form-field"><span class="form-label">Дополнительная информация</span><textarea class="form-input" name="description" maxlength="${descriptionLimit}" rows="4" placeholder="Задачи, сроки или формат работы">${escapeHtml(post?.description)}</textarea><small class="form-hint">До ${descriptionLimit} символов.</small></label>
      ${dialogActions(post ? 'Сохранить изменения' : 'Опубликовать')}
    </form>`, { wide: true });
  const form = $('[data-post-form]', dialog);
  updatePostForm(form);
  form.addEventListener('change', (event) => {
    if (['type', 'openToProjects'].includes(event.target.name)) updatePostForm(form);
  });
  form.addEventListener('submit', (event) => savePost(event, post));
}

function updatePostForm(form) {
  const isSeeker = form.elements.type.value === 'seeks_team';
  const flexibility = form.elements.openToProjects;
  const anyProject = isSeeker && flexibility.checked;
  flexibility.disabled = !isSeeker;
  $('[data-project-flexibility]', form).hidden = !isSeeker;
  $('[data-seeker-roles]', form).hidden = !isSeeker;
  const memberRoles = $('[data-choice-field="roles"]', form);
  memberRoles.hidden = isSeeker;
  memberRoles.disabled = isSeeker;
  form.elements.capacity.disabled = isSeeker;
  form.elements.capacity.required = !isSeeker;
  $('[data-recruitment-capacity]', form).hidden = isSeeker;
  $$('[data-project-detail]', form).forEach((field) => {
    field.hidden = anyProject;
    const input = $('input', field);
    input.disabled = anyProject;
    input.required = !anyProject;
  });
}

async function savePost(event, originalPost) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = new FormData(form);
  const body = {
    type: input.get('type'),
    openToProjects: input.has('openToProjects'),
    goal: (input.get('goal') || '').trim(),
    title: (input.get('title') || '').trim(),
    description: input.get('description').trim(),
  };
  if (body.type === 'seeks_members') {
    body.roles = fieldValues(form, 'roles');
    if (!body.roles.length) return setFormError(form, 'Укажите хотя бы одну роль.');
    body.capacity = Number(input.get('capacity'));
    if (!Number.isInteger(body.capacity) || body.capacity < Number(form.elements.capacity.min) || body.capacity > 100) {
      return setFormError(form, 'Укажите допустимое целое количество мест.');
    }
  }
  await submitForm(form, async () => {
    const route = originalPost ? `posts/${encodeURIComponent(originalPost.id)}` : 'posts';
    const { post } = await api(route, { method: originalPost ? 'PUT' : 'POST', body });
    state.posts = [post, ...state.posts.filter((item) => item.id !== post.id)];
    if (!originalPost) resetTeamFilters();
    refreshTeamRoles();
    renderTeams();
    renderSidebar();
    renderProfile();
    portfolio.refresh({ replace: true });
    loadPosts();
    if (!form.isConnected) return;
    dialog.close();
    if (!originalPost) showView('teams', { focus: true });
    notify(originalPost ? 'Изменения сохранены' : 'Объявление опубликовано');
  });
}

function openPost(post) {
  const canContact = !post.demo && !post.owned;
  const hasApplication = Boolean(post.applicationStatus && post.applicationConversationId);
  const canApply = canContact && post.type === 'seeks_members' && (!post.recruitmentClosed || hasApplication);
  openDialog(postTitle(post), `
    <div class="team-card-header">${postAuthor(post)}${typeBadge(post)}</div>
    ${post.openToProjects ? '' : `<div class="profile-group"><h3>Цель</h3><p>${escapeHtml(post.goal)}</p></div>`}
    <div class="profile-group"><h3>${post.type === 'seeks_team' ? 'Роли автора' : 'Требуются'}</h3><div class="tag-list">${tagList(post.roles)}</div></div>
    ${recruitmentStatus(post)}
    ${hasApplication ? `<p class="form-hint">Ваш отклик: ${escapeHtml({ pending: 'на рассмотрении', accepted: 'принят', declined: 'отклонён' }[post.applicationStatus])}</p>` : ''}
    <div class="profile-group"><h3>Дополнительная информация</h3><p class="preserve-lines">${escapeHtml(post.description || '—')}</p></div>
    ${post.demo ? '<p class="form-hint">Демонстрационное объявление. Автор и проект вымышлены.</p>' : postMeta(post)}
    <div class="dialog-actions">
      ${canContact ? `<button class="button ${canApply ? 'button-secondary' : 'button-primary'}" type="button" data-chat-post="${escapeHtml(post.id)}">Написать на сайте</button>` : ''}
      ${canApply ? `<button class="button button-primary" type="button" data-apply-post="${escapeHtml(post.id)}">${hasApplication ? 'Мой отклик' : 'Хочу в команду'}</button>` : ''}
      ${post.owned ? `<button type="button" class="button button-secondary" data-edit-post="${escapeHtml(post.id)}">Редактировать</button><button type="button" class="button button-danger" data-delete-post="${escapeHtml(post.id)}">Удалить</button>` : ''}
    </div>`);
}

function confirmDelete(post) {
  openDialog('Удалить объявление?', `<form><p>Объявление «${escapeHtml(postTitle(post))}» исчезнет из поиска команды.</p>
    <p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p>
    <div class="dialog-actions"><button class="button button-secondary" type="button" data-post="${escapeHtml(post.id)}">Отмена</button><button type="submit" class="button button-danger">Удалить объявление</button></div></form>`);
  $('form', dialog).addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    await submitForm(form, async () => {
      await api(`posts/${encodeURIComponent(post.id)}`, { method: 'DELETE' });
      state.posts = state.posts.filter((item) => item.id !== post.id);
      refreshTeamRoles();
      renderTeams();
      renderSidebar();
      renderProfile();
      portfolio.refresh({ replace: true });
      loadPosts();
      if (form.isConnected) dialog.close();
      notify('Объявление удалено');
    });
  });
}

function resetTeamFilters() {
  state.teamFilter = 'all';
  const search = $('[data-team-search]');
  if (search) search.value = '';
  teamRoleFilter.reset();
}

function findPost(id) {
  return [...state.posts, ...demos].find((post) => post.id === id);
}

function rememberPublish() {
  pendingPublish = true;
  try {
    localStorage.setItem(publishIntentKey, String(Date.now() + 60 * 60 * 1000));
  } catch {
    // The current tab can still resume the publication.
  }
}

function takePublishIntent() {
  let resume = pendingPublish;
  pendingPublish = false;
  try {
    resume ||= Number(localStorage.getItem(publishIntentKey)) > Date.now();
    localStorage.removeItem(publishIntentKey);
  } catch {
    // Browser storage may be disabled.
  }
  return resume;
}

async function startEditing(continueToPost = false) {
  if (state.status === 'loading' || state.status === 'error') await loadProfile();
  if (state.status !== 'ready') {
    showView('profile', { focus: true });
    if (state.status === 'guest') {
      if (continueToPost) {
        pendingMessage = null;
        rememberPublish();
      }
      auth.signIn();
    }
    return;
  }
  if (continueToPost && state.profile) postForm();
  else profileForm(continueToPost);
}

function signInForMessages(intent = 'inbox') {
  pendingMessage = intent;
  takePublishIntent();
  auth.signIn();
}

async function startApplication(postId) {
  if (state.status === 'loading' || state.status === 'error') await loadProfile();
  const post = findPost(postId);
  if (!post || post.demo || post.owned || post.type !== 'seeks_members') {
    notify('Объявление недоступно для отклика.');
    return;
  }
  const intent = { applicationPostId: postId };
  if (state.status === 'guest') {
    signInForMessages(intent);
    return;
  }
  if (state.status !== 'ready') {
    notify('Не удалось проверить вход. Попробуйте ещё раз.');
    return;
  }
  if (!state.profile) {
    pendingMessage = intent;
    profileForm();
    return;
  }

  if (post.applicationStatus && post.applicationConversationId) {
    await openApplicationThread(post.applicationConversationId, post.applicationId);
    return;
  }
  if (post.recruitmentClosed) {
    notify('Набор закрыт. Все места заняты.');
    return;
  }

  pendingMessage = null;
  const ownRoles = state.profile.roles;
  const options = [...new Set([...post.roles, ...ownRoles])].filter(role => role.length <= 72);
  const suggested = options.find(role => ownRoles.some(own => normalize(own) === normalize(role))) || options[0] || '';
  openDialog('Откликнуться на объявление', `<form data-application-form>
    <p>${escapeHtml(postTitle(post))}</p>
    <label class="form-field"><span class="form-label">Роль в команде</span>
      <input class="form-input" name="role" value="${escapeHtml(suggested)}" list="application-role-options" minlength="2" maxlength="72" required>
    </label>
    <datalist id="application-role-options">${options.map(role => `<option value="${escapeHtml(role)}"></option>`).join('')}</datalist>
    <label class="form-field"><span class="form-label">Сообщение команде</span>
      <textarea class="form-input" name="note" rows="3" maxlength="500" placeholder="Чем вы хотите помочь проекту?"></textarea>
    </label>
    ${dialogActions('Отправить отклик')}
  </form>`, { dismissOnBackdrop: false });
  $('[data-application-form]', dialog).addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await submitForm(form, async () => {
      const { conversationId, application } = await api('applications', { method: 'POST', body: { postId,
        role: data.get('role').trim(), note: data.get('note').trim() } });
      portfolio.refresh({ replace: true });
      loadPosts();
      if (!form.isConnected || !dialog.open) return;
      await openApplicationThread(conversationId, application?.id);
    });
  });
}

async function openApplicationThread(conversationId, applicationId) {
  pendingMessage = null;
  if (dialog.open) dialog.close();
  showView('messages', { focus: true });
  const opened = await messages.openThread(conversationId, applicationId);
  if (!opened && state.view === 'messages') notify('Отклик доступен в переписке с автором объявления.');
}

async function startMessage(intent) {
  if (state.status === 'loading' || state.status === 'error') await loadProfile();
  const profile = typeof intent === 'object' && intent?.profile;
  const post = profile ? null : findPost(intent);
  if (profile && profile.publicId === state.profile?.publicId) {
    notify('Это ваш профиль.');
    return;
  }
  if (!profile && (!post || post.demo || post.owned)) {
    notify('Объявление недоступно для переписки.');
    return;
  }
  if (state.status === 'guest') {
    signInForMessages(intent);
    return;
  }
  if (state.status !== 'ready') {
    dialog.close();
    showView('messages', { focus: true });
    return;
  }
  if (!state.profile) {
    pendingMessage = intent;
    profileForm();
    return;
  }
  pendingMessage = null;
  if (dialog.open) dialog.close();
  showView('messages', { focus: true });
  if (profile) messages.openForProfile(profile);
  else messages.openForPost({ ...post, title: postTitle(post) });
}

function resumeMessages() {
  const intent = pendingMessage;
  pendingMessage = null;
  if (dialog.open) dialog.close();
  if (intent?.applicationPostId) startApplication(intent.applicationPostId);
  else if (intent && intent !== 'inbox') startMessage(intent);
  else showView('messages', { focus: true });
}

async function finishSignIn(form) {
  await Promise.all([loadProfile(), loadPosts()]);
  if (!form.isConnected || !dialog.open) return;
  if (state.status !== 'ready') {
    dialog.close();
    showView('profile', { focus: true });
    if (state.status === 'guest') notify('Не удалось открыть сессию. Проверьте настройки cookie и повторите вход.');
    return;
  }
  if (pendingMessage || state.view === 'messages') {
    resumeMessages();
    return;
  }
  if (takePublishIntent()) {
    if (state.profile) postForm();
    else profileForm(true);
    return;
  }
  dialog.close();
  showView('profile', { focus: true });
  notify('Вы вошли в MAI Spark');
}

async function signOut(button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api('auth/logout', { method: 'POST', body: {} });
    takePublishIntent();
    pendingMessage = null;
    state.profile = null;
    state.authMethod = null;
    state.sessionScope = null;
    state.status = 'guest';
    messages.setSession('guest');
    syncProfileTools();
    state.posts = state.posts.map((post) => ({ ...post, owned: false }));
    renderProfile();
    renderTeams();
    await Promise.all([loadProfile(), loadPosts()]);
    notify('Вы вышли из аккаунта');
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
}

const avatarUploads = createAvatarUpload(selectAvatar);
const auth = createAuthUi({
  dialog, api, escapeHtml, openDialog, dialogActions, submitForm,
  choiceField, fieldValues, avatarField, roleCatalog, roleLengthLimit, skillOptions,
  avatarSubmission: avatarUploads.submission, telegramFields, telegramSubmission,
  onAuthenticated: finishSignIn,
});

const messages = createMessages({
  root: $('[data-messages-root]'), api, escapeHtml, avatarMarkup, getPost: findPost,
  onSignIn: signInForMessages, onProfile: () => profileForm(), onReload: loadProfile,
  onApplicationChanged: () => {
    loadPosts();
    portfolio.refresh({ replace: true });
  },
});

const portfolio = createPortfolio({ root: $('[data-portfolio]'), api, escapeHtml, openDialog, dialogActions, submitForm, notify });

function syncProfileTools() {
  const profile = state.status === 'ready' ? state.profile : null;
  portfolio.setProfile(profile?.publicId || null);
}

const feed = createFeed({
  grid: $('[data-news-grid]'), status: $('[data-feed-status]'),
  api, escapeHtml, openDialog, onRender: renderFeed,
});

const teamRoleFilter = createTeamRoleFilter($('[data-team-role]'), renderTeams);
const people = createPeopleSearch({
  root: $('[data-view="people"]'), api, avatarMarkup, escapeHtml, publicProfileUrl, tagList,
});

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-page], [data-action], [data-feed-filter], [data-team-filter], [data-post], [data-chat-post], [data-apply-post], [data-edit-post], [data-delete-post], [data-choice], [data-remove-choice], [data-avatar]');
  if (!trigger) return;
  const data = trigger.dataset;
  if (data.page && pages.has(data.page)) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    showView(data.page, { focus: true });
  } else if (data.feedFilter) {
    state.feedFilter = data.feedFilter;
    renderFeed();
  } else if (data.teamFilter) {
    state.teamFilter = data.teamFilter;
    renderTeams();
  } else if (data.post) {
    const post = findPost(data.post);
    if (post) openPost(post);
  } else if (data.chatPost) {
    startMessage(data.chatPost);
  } else if (data.applyPost) {
    startApplication(data.applyPost);
  } else if (data.editPost || data.deletePost) {
    const post = findPost(data.editPost || data.deletePost);
    if (!post?.owned) return;
    if (data.editPost) postForm(post);
    else confirmDelete(post);
  } else if (Object.hasOwn(data, 'choice')) {
    toggleChoice(trigger);
  } else if (Object.hasOwn(data, 'removeChoice')) {
    removeSelectedRole(trigger);
  } else if (Object.hasOwn(data, 'avatar')) {
    selectAvatar(trigger);
  } else {
    const actions = {
      'publish': () => startEditing(true),
      'edit-profile': () => startEditing(),
      'sign-in': () => auth.signIn(),
      'sign-up': () => auth.signUp(),
      'sign-out': () => signOut(trigger),
      'reload-profile': loadProfile,
      'reload-public-profile': () => {
        const id = publicProfileRequest?.id;
        publicProfileRequest = null;
        if (id) loadPublicProfile(id);
      },
      'reload-posts': loadPosts,
      'message-profile': () => {
        const profile = publicProfileRequest?.profile;
        if (profile) startMessage({ profile });
      },
      'search': () => {
        if (state.view === 'people') {
          $('[data-people-nickname]')?.focus();
          return;
        }
        showView('teams', { focus: true });
        $('[data-team-search]')?.focus();
      },
      'clear-teams': () => {
        resetTeamFilters();
        renderTeams();
        $('[data-team-search]')?.focus();
      },
      'close-dialog': () => dialog.close(),
      'add-choice': () => addChoice(trigger.closest('[data-choice-field]')),
      'add-avatar': addAvatar,
      'remove-avatar-photo': () => avatarUploads.removePhoto(trigger),
    };
    if (Object.hasOwn(actions, data.action)) {
      event.preventDefault();
      actions[data.action]();
    }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  const field = event.target.closest('.custom-choice input');
  if (!field) return;
  event.preventDefault();
  if (field.hasAttribute('data-avatar-input')) addAvatar();
  else addChoice(field.closest('[data-choice-field]'));
});

dialog.addEventListener('input', (event) => {
  const input = event.target;
  if (input.hasAttribute('data-role-search')) filterRoles(input);
  if (input.name === 'nickname') {
    const initialsChoice = $('[data-avatar="initials"]', input.form);
    if (initialsChoice) initialsChoice.textContent = initials(input.value);
  }
});

dialog.addEventListener('change', (event) => {
  if (event.target.hasAttribute('data-avatar-file')) avatarUploads.chooseFile(event.target);
});

document.addEventListener('error', (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.hasAttribute('data-avatar-image')) return;
  if (image.getAttribute('src') !== defaultAvatarPath) {
    image.src = defaultAvatarPath;
    return;
  }
  image.hidden = true;
  image.nextElementSibling.hidden = false;
}, true);

$('[data-team-search]')?.addEventListener('input', renderTeams);
window.addEventListener('popstate', processHash);
window.addEventListener('hashchange', processHash);
processHash();
renderFeed();
feed.loadPublic();
refreshTeamRoles();
renderTeams();
loadProfile();
loadPosts();