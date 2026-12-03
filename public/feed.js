const categories = {
  hackathon: {label: 'Хакатон', icon: 'code', image: 'hackathon'},
  case: {label: 'Кейс-чемпионат', icon: 'target', image: 'championship'},
  internship: {label: 'Стажировка', icon: 'brief', image: 'internship'},
  project: {label: 'Проект', icon: 'spark', image: 'workshop'},
};

const covers = new Set(['hackathon', 'championship', 'internship', 'workshop']);

export function createFeed({grid, status, api, escapeHtml, openDialog, onRender}) {
  const esc = escapeHtml;
  let publicItems = [];

  function timingMarkup(item) {
    const timing = esc(item.timing);
    return item.deadline ? `<time datetime="${esc(item.deadline)}">${timing}</time>` : timing;
  }

  function card(item) {
    const category = categories[item.category];
    const image = covers.has(item.image) ? item.image : category.image;
    return `<article class="news-card" data-news-category="${esc(item.category)}">
      <div class="news-link">
        <div class="news-cover"><img src="/assets/${image}.webp?v=9" alt="" width="840" height="420" loading="lazy" decoding="async"></div>
        <div class="news-body">
          <div class="news-meta"><span class="news-kind"><svg aria-hidden="true"><use href="#i-${category.icon}"></use></svg>${category.label}</span>
            ${item.context ? `<span class="news-context">${esc(item.context)}</span>` : ''}</div>
          <h3>${esc(item.title)}</h3>
          <p>${esc(item.summary)}</p>
          <div class="news-footer"><span class="news-timing${item.expired ? ' news-expired' : ''}">${timingMarkup(item)}</span>
            <button class="news-details" type="button" data-feed-item="${esc(item.id)}" aria-label="Подробнее: ${esc(item.title)}">Подробнее</button></div>
          ${item.expired && !item.timing.startsWith('Приём закрыт') ? '<span class="news-closed">Срок подачи прошёл</span>' : ''}
        </div>
      </div>
    </article>`;
  }

  async function loadPublic() {
    try {
      const {items} = await api('feed');
      publicItems = items;
      grid.innerHTML = items.map(card).join('');
      grid.dataset.loaded = 'true';
      status.hidden = true;
      onRender();
    } catch {
      status.innerHTML = 'Лента временно недоступна. <button type="button" class="text-button" data-feed-retry>Повторить</button>';
      status.hidden = false;
    } finally {
      grid.setAttribute('aria-busy', 'false');
    }
  }

  status.addEventListener('click', (event) => {
    if (event.target.closest('[data-feed-retry]')) loadPublic();
  });

  grid.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-feed-item]');
    if (!trigger) return;
    const item = publicItems.find((entry) => entry.id === trigger.dataset.feedItem);
    if (!item) return;
    openDialog(item.title, `<p>${esc(item.summary)}</p>
      <p class="feed-item-timing"><strong>${item.expired && !item.timing.startsWith('Приём закрыт') ? 'Срок подачи прошёл. ' : ''}</strong>${timingMarkup(item)}</p>
      <p><a href="${esc(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Условия на сайте организатора</a></p>`);
  });

  return {loadPublic};
}