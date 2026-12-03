const applicationLabels = { pending: 'На рассмотрении', accepted: 'Принят', declined: 'Отклонён' };
const refreshDelay = 7500;

export function createChatTeamTools({ root, api, escapeHtml, onChanged }) {
  const states = new WeakMap();
  const esc = escapeHtml;
  let mounted = null;
  let reading = null;
  let visible = false;

  function stateFor(context) {
    if (!states.has(context)) {
      states.set(context, { open: false, applications: null, updatedAt: 0, error: '', pending: false, focusId: '' });
    }
    return states.get(context);
  }

  function stopRead() {
    reading?.abort();
    reading = null;
  }

  function unmount() {
    stopRead();
    mounted = null;
  }

  function mount(container, context) {
    unmount();
    if (!container || !context?.conversation.id) return;
    const state = stateFor(context);
    container.innerHTML = '<details class="workroom" data-chat-team-details><summary class="workroom-summary">Отклики</summary>'
      + '<div class="workroom-panel"><p class="workroom-error form-error" data-chat-tool-error role="alert" hidden></p>'
      + '<button type="button" class="text-button" data-chat-tool-retry hidden>Повторить загрузку</button>'
      + '<div class="workroom-application-list" data-chat-tool-records></div></div></details>';
    const details = container.querySelector('[data-chat-team-details]');
    mounted = { context, state, details };
    details.open = state.open;
    details.addEventListener('toggle', () => {
      if (mounted?.details !== details) return;
      state.open = details.open;
      if (details.open) {
        render();
        refresh();
      } else stopRead();
    });
    if (state.open) {
      render();
      refresh();
    }
  }

  function applicationMarkup(item, state) {
    const id = esc(item.id);
    const status = esc(item.status);
    const label = applicationLabels[item.status] || 'Статус неизвестен';
    const disabled = state.pending ? 'disabled' : '';
    return [
      '<article class="workroom-application" data-application-card="' + id + '">',
      '<div class="workroom-heading"><h3 tabindex="-1">' + esc(item.projectTitle || 'Отклик в команду') + '</h3>'
        + '<span class="workroom-status" data-state="' + status + '">' + label + '</span></div>',
      '<dl class="workroom-details"><div><dt>Роль</dt><dd>' + esc(item.role) + '</dd></div></dl>',
      item.note ? '<p class="preserve-lines">' + esc(item.note) + '</p>' : '',
      item.status === 'pending' && item.recruitmentClosed ? '<p class="form-hint">Набор по этому объявлению закрыт.</p>' : '',
      item.canDecide ? '<div class="workroom-actions">'
        + (item.canAccept ? '<button type="button" class="button button-primary" data-chat-application="accepted" data-chat-application-id="' + id + '" ' + disabled + '>Принять</button>' : '')
        + '<button type="button" class="button button-secondary" data-chat-application="declined" data-chat-application-id="' + id + '" ' + disabled + '>Отклонить</button>'
        + '</div>' : '',
      '</article>',
    ].join('');
  }

  function render() {
    if (!mounted) return;
    const { state, details } = mounted;
    const error = details.querySelector('[data-chat-tool-error]');
    error.hidden = !state.error;
    if (error.textContent !== state.error) error.textContent = state.error;
    details.querySelector('[data-chat-tool-retry]').hidden = !state.error;
    const records = details.querySelector('[data-chat-tool-records]');
    const content = state.applications === null ? (state.error ? '' : '<p class="form-hint">Загружаем отклики…</p>')
      : state.applications.length ? state.applications.map((item) => applicationMarkup(item, state)).join('')
        : '<p class="form-hint">В этой переписке нет откликов.</p>';
    if (records.dataset.rendered !== content) {
      const activeElement = root.ownerDocument.activeElement;
      const focus = records.contains(activeElement) ? activeElement.closest('[data-application-card]') : null;
      const focusId = focus?.dataset.applicationCard;
      const focusAction = activeElement?.dataset.chatApplication;
      records.innerHTML = content;
      records.dataset.rendered = content;
      if (focusId && !state.focusId) {
        const card = [...records.children].find((element) => element.dataset.applicationCard === focusId);
        const action = [...(card?.querySelectorAll('[data-chat-application]') || [])]
          .find((button) => button.dataset.chatApplication === focusAction && !button.disabled);
        (action || card?.querySelector('h3'))?.focus({ preventScroll: true });
      }
    }
    if (state.focusId && state.applications !== null) {
      const card = [...records.children].find((element) => element.dataset.applicationCard === state.focusId);
      if (card) {
        card.querySelector('h3')?.focus();
        state.focusId = '';
      }
    }
  }

  async function refresh(force = false, preserveError = false) {
    const selected = mounted;
    if (!visible || !selected?.details.open || selected.state.pending || reading) return;
    const { state, context } = selected;
    if (!force && Date.now() - state.updatedAt < refreshDelay) return;
    const controller = new AbortController();
    reading = controller;
    try {
      const payload = await api('applications?conversationId=' + encodeURIComponent(context.conversation.id), { signal: controller.signal });
      if (reading !== controller || mounted !== selected) return;
      state.applications = Array.isArray(payload.applications) ? payload.applications : payload.application ? [payload.application] : [];
      if (state.focusId && !state.applications.some((item) => item.id === state.focusId)) state.focusId = '';
      if (!preserveError) state.error = '';
      render();
    } catch (error) {
      if (reading !== controller || mounted !== selected || error.name === 'AbortError') return;
      state.error = error.message;
      render();
    } finally {
      if (reading === controller) {
        state.updatedAt = Date.now();
        reading = null;
      }
    }
  }

  function open(applicationId = '') {
    if (!mounted) return;
    mounted.state.open = true;
    mounted.state.focusId = applicationId;
    mounted.details.open = true;
    render();
    if (applicationId) stopRead();
    refresh(Boolean(applicationId));
  }

  async function change(item, status) {
    const selected = mounted;
    if (!visible || !selected || selected.state.pending) return;
    const { state, context } = selected;
    stopRead();
    state.pending = true;
    state.error = '';
    render();
    let conflict = false;
    try {
      const { application } = await api('applications/' + encodeURIComponent(item.id), { method: 'PATCH', body: { status } });
      state.applications = state.applications.map((record) => record.id === item.id ? application : record);
      onChanged(context);
    } catch (error) {
      state.error = error.message;
      conflict = error.status === 409;
    } finally {
      state.pending = false;
      if (mounted === selected) {
        render();
        if (!state.error || conflict) refresh(true, conflict);
      }
    }
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !mounted?.details.contains(button)) return;
    if (button.hasAttribute('data-chat-tool-retry')) {
      refresh(true);
      return;
    }
    const status = button.dataset.chatApplication;
    const item = mounted.state.applications?.find(({ id }) => id === button.dataset.chatApplicationId);
    if (item?.canDecide && (status === 'declined' || (status === 'accepted' && item.canAccept))) change(item, status);
  });

  return {
    mount, unmount, open, refresh,
    setVisible(value) {
      visible = value;
      if (!value) stopRead();
      else refresh();
    },
  };
}