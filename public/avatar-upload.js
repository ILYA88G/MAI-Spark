import { moscowToday } from './auth-requirements.js';
import { bindDateInput, formatDateInput, parseDateInput } from './date-input.js?v=1';

const categories = {
  hackathon: 'Хакатон',
  project: 'Проект',
  case: 'Кейс-чемпионат',
  other: 'Другое',
};

const counters = [
  ['applications', 'Подано заявок'],
  ['accepted', 'Одобрено заявок'],
  ['pending', 'На рассмотрении'],
  ['declined', 'Отклонено заявок'],
  ['announcements', 'Объявления'],
];

const dates = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});

export function createPortfolio({ root, api, escapeHtml, openDialog, dialogActions, submitForm, notify }) {
  let profileId = null;
  let session = 0;
  let data = null;
  let problem = false;
  let request = null;
  let activeForm = null;

  function dateMarkup(value) {
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(date.valueOf())) return '';
    return `<time datetime="${escapeHtml(value)}">${dates.format(date)}</time>`;
  }

  function entryMarkup(entry, manual) {
    const category = Object.hasOwn(categories, entry.category) ? categories[entry.category] : categories.other;
    const title = escapeHtml(entry.title);
    return `<li class="portfolio-entry">
      <div class="portfolio-entry-content">
        <p class="portfolio-entry-meta">${manual ? `<span>${category}</span>` : ''}${dateMarkup(entry.date)}</p>
        <h4>${title}</h4>
        <p>${escapeHtml(entry.role)}</p>
        ${manual && entry.description ? `<p class="preserve-lines">${escapeHtml(entry.description)}</p>` : ''}
      </div>
      ${manual ? `<div class="portfolio-entry-actions">
        <button type="button" class="text-button" data-portfolio-edit="${escapeHtml(entry.id)}" aria-label="Редактировать «${title}»">Редактировать</button>
        <button type="button" class="text-button team-delete-button" data-portfolio-delete="${escapeHtml(entry.id)}" aria-label="Удалить «${title}»">Удалить</button>
      </div>` : ''}
    </li>`;
  }

  function listMarkup(entries, manual, message) {
    return entries.length
      ? `<ul class="portfolio-entries" role="list">${entries.map((entry) => entryMarkup(entry, manual)).join('')}</ul>`
      : `<div class="portfolio-status"><p>${message}</p></div>`;
  }

  function render() {
    root.hidden = !profileId;
    if (!profileId) {
      root.replaceChildren();
      return;
    }

    const retry = problem ? `<div class="portfolio-status">
      <p role="status">Не удалось ${data ? 'обновить' : 'загрузить'} портфолио.</p>
      <button type="button" class="button button-secondary" data-portfolio-refresh>Повторить</button>
    </div>` : '';
    if (!data) {
      root.innerHTML = retry || '<div class="portfolio-status"><p role="status">Загружаем статистику и портфолио…</p></div>';
      return;
    }

    root.innerHTML = `
      ${retry}
      <section class="portfolio-section" aria-labelledby="portfolio-stats-title">
        <div class="portfolio-section-head"><h2 id="portfolio-stats-title">Статистика</h2></div>
        <dl class="portfolio-stats">${counters.map(([key, label]) => `
          <div class="portfolio-stat"><dt>${label}</dt><dd>${Number(data.stats[key]) || 0}</dd></div>`).join('')}
        </dl>
      </section>
      <section class="portfolio-section" aria-labelledby="portfolio-title">
        <div class="portfolio-section-head">
          <div><h2 id="portfolio-title">Портфолио</h2><p>Ваше участие в хакатонах, проектах и чемпионатах.</p></div>
          <button type="button" class="button button-secondary" data-portfolio-add>Добавить участие</button>
        </div>
        <div class="portfolio-group">
          <div class="portfolio-section-head"><h3>Мой опыт</h3></div>
          ${listMarkup(data.entries, true, 'Добавьте хакатон или проект, в котором вы участвовали.')}
        </div>
        <div class="portfolio-group">
          <div class="portfolio-section-head">
            <div><h3>Приглашения в команды</h3><p>Здесь появляются проекты, команды которых одобрили ваши заявки.</p></div>
          </div>
          ${listMarkup(data.participation, false, 'Пока нет одобренных заявок.')}
        </div>
      </section>`;
  }

  function cancelRequest() {
    request?.controller.abort();
    request = null;
  }

  function refresh({ replace = false } = {}) {
    if (!profileId) return Promise.resolve();
    if (request && !replace) return request.promise;
    if (request) cancelRequest();

    const pending = { controller: new AbortController() };
    request = pending;
    problem = false;
    if (!data) render();
    pending.promise = api('portfolio', { signal: pending.controller.signal }).then((portfolio) => {
      if (request !== pending) return;
      if (!portfolio.stats || !Array.isArray(portfolio.entries) || !Array.isArray(portfolio.participation)) {
        throw new Error('Не удалось загрузить портфолио.');
      }
      data = portfolio;
      render();
    }).catch((error) => {
      if (request !== pending) return;
      if (error.status === 401) {
        setProfile(null);
        return;
      }
      problem = true;
      render();
    }).finally(() => {
      if (request === pending) request = null;
    });
    return pending.promise;
  }

  function setProfile(publicId) {
    const next = publicId || null;
    if (profileId === next) return;
    cancelRequest();
    const dialog = activeForm?.closest('dialog');
    if (dialog?.open) dialog.close();
    activeForm = null;
    profileId = next;
    session += 1;
    data = null;
    problem = false;
    if (profileId) refresh();
    else render();
  }

  function openForm(title, fields, submitLabel, doneLabel, save, danger = false) {
    openDialog(title, `<form class="portfolio-form" data-portfolio-form>${fields}
      ${dialogActions(submitLabel)}</form>`, { dismissOnBackdrop: false });
    const form = root.ownerDocument.querySelector('dialog[open] [data-portfolio-form]');
    activeForm = form;
    const formSession = session;
    if (danger) {
      form.querySelector('button[type="submit"]').classList.replace('button-primary', 'button-danger');
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (formSession !== session) return;
      submitForm(form, async () => {
        const change = await save(form);
        if (formSession !== session) return;
        const dialog = form.closest('dialog');
        if (dialog?.open) dialog.close();
        if (activeForm === form) activeForm = null;
        const entries = data.entries.filter((entry) => entry.id !== change.id);
        if (change.entry) entries.unshift(change.entry);
        entries.sort((first, second) => second.date.localeCompare(first.date));
        data = { ...data, entries };
        render();
        notify(doneLabel);
        cancelRequest();
        await refresh();
      });
    });
    return form;
  }

  function editEntry(entry) {
    const current = entry || {};
    const form = openForm(entry ? 'Редактировать участие' : 'Добавить участие', `
      <label class="form-field"><span class="form-label">Название *</span>
        <input class="form-input" name="title" value="${escapeHtml(current.title)}" maxlength="100" required>
      </label>
      <label class="form-field"><span class="form-label">Тип *</span>
        <select class="form-input" name="category" required>${Object.entries(categories).map(([key, label]) => `
          <option value="${key}" ${current.category === key ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </label>
      <label class="form-field"><span class="form-label">Ваша роль *</span>
        <input class="form-input" name="role" value="${escapeHtml(current.role)}" maxlength="72" required>
      </label>
      <label class="form-field"><span class="form-label">Дата участия *</span>
        <input class="form-input" name="date" type="text" inputmode="numeric" autocomplete="off" placeholder="ДД/ММ/ГГГГ" value="${escapeHtml(formatDateInput(current.date))}" required>
      </label>
      <label class="form-field"><span class="form-label">Описание</span>
        <textarea class="form-input" name="description" maxlength="500" rows="3" placeholder="Что вы сделали в проекте?">${escapeHtml(current.description)}</textarea>
      </label>`, 'Сохранить', entry ? 'Участие обновлено' : 'Участие добавлено', async (form) => {
      const { title, category, role, date, description } = form.elements;
      const body = {
        title: title.value.trim(), category: category.value, role: role.value.trim(),
        date: parseDateInput(date.value), description: description.value.trim(),
      };
      if (!body.title || !body.role) throw new Error('Укажите название и свою роль.');
      if (!body.date || body.date > moscowToday()) throw new Error('Укажите существующую дату участия в формате ДД/ММ/ГГГГ. Будущая дата недопустима.');
      const route = entry ? `portfolio/${encodeURIComponent(entry.id)}` : 'portfolio';
      const { entry: saved } = await api(route, { method: entry ? 'PUT' : 'POST', body });
      return { id: saved.id, entry: saved };
    });
    bindDateInput(form.elements.date);
  }

  function deleteEntry(entry) {
    openForm('Удалить участие?', `<p>Запись «${escapeHtml(entry.title)}» исчезнет из вашего портфолио.</p>`,
      'Удалить', 'Участие удалено',
      async () => {
        await api(`portfolio/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
        return { id: entry.id };
      }, true);
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !root.contains(button) || !profileId) return;
    const { portfolioAdd, portfolioEdit, portfolioDelete, portfolioRefresh } = button.dataset;
    if (portfolioRefresh !== undefined) refresh();
    if (!data) return;
    if (portfolioAdd !== undefined) editEntry();
    const entry = data.entries.find(({ id }) => id === (portfolioEdit || portfolioDelete));
    if (entry && portfolioEdit) editEntry(entry);
    if (entry && portfolioDelete) deleteEntry(entry);
  });

  return { setProfile, refresh };
}