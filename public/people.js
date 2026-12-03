export function createPeopleSearch({ root, api, avatarMarkup, escapeHtml, publicProfileUrl, tagList }) {
  const form = root.querySelector('[data-people-search]');
  const list = root.querySelector('[data-people-list]');
  const status = root.querySelector('[data-people-status]');
  const more = root.querySelector('[data-people-more]');
  let activeRequest;
  let nextAfter = null;
  let debounce;

  function showStatus(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }

  function card(profile) {
    const href = publicProfileUrl(profile.publicId);
    return `<article class="team-card people-card">
      <h2><a class="people-profile-link" href="${href}">${avatarMarkup(profile.avatar, profile.nickname)}
        <span>${escapeHtml(profile.nickname)}</span></a></h2>
      ${profile.description ? `<p>${escapeHtml(profile.description)}</p>` : ''}
      <div class="tag-list">${tagList(profile.roles)}</div>
    </article>`;
  }

  async function search(after = null) {
    clearTimeout(debounce);
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    if (!after) {
      list.replaceChildren();
      nextAfter = null;
    }
    const fields = new FormData(form);
    const params = new URLSearchParams({ nickname: fields.get('nickname'), role: fields.get('role') });
    list.setAttribute('aria-busy', 'true');
    more.disabled = true;
    more.hidden = !after;
    showStatus('Ищем профили…');

    try {
      let page;
      do {
        if (after) params.set('after', after);
        page = await api(`profiles?${params}`, { signal: request.signal });
        after = page.nextAfter;
      } while (!page.profiles.length && after && !request.signal.aborted);
      if (request.signal.aborted) return;
      nextAfter = after;
      list.insertAdjacentHTML('beforeend', page.profiles.map(card).join(''));
      showStatus(list.childElementCount ? '' : 'Профили не найдены. Попробуйте изменить запрос.');
    } catch {
      if (!request.signal.aborted) showStatus('Не удалось загрузить профили. Попробуйте ещё раз.');
    } finally {
      if (activeRequest === request) {
        list.setAttribute('aria-busy', 'false');
        more.disabled = false;
        more.hidden = !nextAfter;
      }
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search();
  });
  function scheduleSearch() {
    activeRequest?.abort();
    more.disabled = true;
    clearTimeout(debounce);
    debounce = setTimeout(search, 250);
  }
  form.addEventListener('input', (event) => {
    if (!event.isComposing) scheduleSearch();
  });
  form.addEventListener('compositionend', scheduleSearch);
  more.addEventListener('click', () => search(nextAfter));

  return { search };
}