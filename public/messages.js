import {
  attachmentAccept, attachmentKind, clearChatDrafts, makeChatBody, mediaMarkup, newChatDraft,
  readChatDrafts, releaseAttachment, setAttachment, storeChatDrafts,
} from './chat-composer.js?v=5';
import { createChatTeamTools } from './chat-team-tools.js?v=2';

const inboxPollInterval = 5000;
const threadPollInterval = 2500;
const messageLimit = 2000;
const publicIdPattern = /^[a-f\d]{32}$/;
const conversationIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const moscowTime = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow',
});
const moscowDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'short', timeZone: 'Europe/Moscow',
});
const moscowDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' });

export function createMessages({
  root, api, escapeHtml, avatarMarkup, onSignIn, onProfile, onReload,
  getPost = () => null, onApplicationChanged = () => {},
}) {
  if (!root) return { setSession() {}, setVisible() {}, openForPost() {}, openForProfile() {}, async openThread() { return false; } };

  let session;
  let visible = false;
  let epoch = 0;
  let polling;
  let active = null;
  let inboxRequest = null;
  let inboxNext = null;
  let inboxLoaded = false;
  let inboxOlderLoaded = false;
  let inboxError = '';
  let unreadCount = 0;
  const inbox = new Map();
  const contexts = new Map();
  const unavailableThreads = new Set();
  const entryMarkup = new WeakMap();
  let drafts = new Map();
  let accountScope = '';
  let rememberedThread = '';
  let restoringThread = null;
  let openingThread = null;
  const composing = new WeakSet();
  const allowNewline = new WeakSet();
  const find = (selector, within = root) => within.querySelector(selector);
  const canPoll = () => session === 'ready' && !document.hidden;
  const teamTools = createChatTeamTools({
    root, api, escapeHtml,
    onChanged(context) {
      refreshThread(context, { quiet: true, replace: true });
      refreshInbox({ quiet: true, replace: true });
      onApplicationChanged();
    },
  });

  function dateLabel(value, precise = false) {
    const date = new Date(value);
    if (value == null || Number.isNaN(date.valueOf())) return '';
    const today = moscowDay.format(date) === moscowDay.format(new Date());
    const time = moscowTime.format(date);
    if (today) return time;
    const day = moscowDate.format(date);
    return precise ? `${day}, ${time}` : day;
  }

  function renderUnread() {
    document.querySelectorAll('[data-chat-unread]').forEach((badge) => {
      badge.hidden = unreadCount === 0;
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      badge.setAttribute('aria-label', `Непрочитанных сообщений: ${unreadCount}`);
    });
  }

  function empty(title, description, action = '') {
    return `<div class="message-empty"><h3>${title}</h3><p>${description}</p>${action}</div>`;
  }

  function shell() {
    root.innerHTML = `<div class="messages-layout">
      <aside class="messages-inbox" aria-label="Переписки"><div class="messages-inbox-body" data-chat-inbox></div></aside>
      <section class="message-thread" aria-label="Сообщения переписки" data-chat-panel></section>
    </div>`;
    renderInbox();
    renderPanel();
  }

  function gate() {
    teamTools.unmount();
    const content = {
      loading: ['Загружаем переписки', ''],
      error: ['Не удалось проверить вход', 'Попробуйте ещё раз.', '<button class="button button-secondary" type="button" data-chat-reload>Повторить</button>'],
      guest: ['Войдите, чтобы читать и отправлять сообщения', 'Переписки доступны только их участникам.', '<button class="button button-primary" type="button" data-chat-signin>Войти</button>'],
      profile: ['Заполните анкету, чтобы писать участникам', 'Укажите ник и роли в профиле.', '<button class="button button-primary" type="button" data-chat-profile>Заполнить анкету</button>'],
    };
    root.innerHTML = `<div class="messages-gate">${empty(...content[session])}</div>`;
  }

  function conversationMarkup(conversation) {
    const selected = active?.conversation.id === conversation.id;
    const preview = conversation.lastMessage;
    const previewText = preview?.deleted ? 'Сообщение удалено'
      : preview?.text || (attachmentKind(preview?.attachment?.contentType) === 'video' ? 'Видео' : preview?.attachment ? 'Фото' : '');
    const unread = Number(conversation.unreadCount) || 0;
    return `<button class="conversation-item" type="button" data-chat-thread="${escapeHtml(conversation.id)}" ${selected ? 'aria-current="true"' : ''}>
      ${avatarMarkup(conversation.peer.avatar, conversation.peer.nickname, 'conversation-avatar')}
      <span class="conversation-desc">
        <span class="conversation-title">${escapeHtml(conversation.peer.nickname)}</span>
        ${previewText ? `<span class="conversation-preview">${preview.own && !preview.deleted ? 'Вы: ' : ''}${escapeHtml(previewText)}</span>` : ''}
      </span>
      <span class="conversation-meta">
        <span class="conversation-date">${dateLabel(conversation.updatedAt)}</span>
        ${unread ? `<span class="conversation-unread" aria-label="Непрочитанных сообщений: ${unread}">${unread > 99 ? '99+' : unread}</span>` : ''}
      </span>
    </button>`;
  }

  function renderInbox() {
    const target = find('[data-chat-inbox]');
    if (!target) return;
    const conversations = [...inbox.values()]
      .filter((item) => item.archived !== true && !unavailableThreads.has(item.id))
      .sort((first, second) => new Date(second.updatedAt).valueOf() - new Date(first.updatedAt).valueOf());
    let content;
    if (inboxError && !conversations.length) {
      content = empty('Не удалось загрузить переписки', escapeHtml(inboxError),
        '<button type="button" class="text-button" data-chat-retry="inbox">Повторить</button>');
    } else if (!inboxLoaded) {
      content = empty('Загружаем переписки', '');
    } else if (!conversations.length) {
      content = empty('Переписок пока нет', 'Откройте профиль участника или его объявление, чтобы написать.');
    } else {
      content = `<div class="conversation-list">${conversations.map(conversationMarkup).join('')}</div>
        ${inboxError ? `<p class="form-error">${escapeHtml(inboxError)} <button type="button" class="text-button" data-chat-retry="inbox">Повторить</button></p>` : ''}
        ${inboxNext ? `<button type="button" class="text-button conversation-more" data-chat-more ${inboxRequest ? 'disabled' : ''}>Показать ещё</button>` : ''}`;
    }
    if (target.dataset.content === content) return;
    const focus = document.activeElement;
    const restore = target.contains(focus) ? focus.closest('button') : null;
    const scroll = target.scrollTop;
    target.innerHTML = content;
    target.dataset.content = content;
    target.scrollTop = scroll;
    if (restore) {
      const replacement = [...target.querySelectorAll('button')].find((button) =>
        button.dataset.chatThread === restore.dataset.chatThread &&
        button.dataset.chatMore === restore.dataset.chatMore &&
        button.dataset.chatRetry === restore.dataset.chatRetry);
      replacement?.focus({ preventScroll: true });
    }
  }

  async function refreshInbox({ older = false, quiet = false, replace = false } = {}) {
    if (session !== 'ready' || (inboxRequest && !replace) || (older && !inboxNext)) return;
    const request = {};
    const requestEpoch = epoch;
    const activeId = active?.conversation.id;
    inboxRequest = request;
    if (!quiet) renderInbox();
    try {
      const query = older ? `?before=${encodeURIComponent(inboxNext)}` : '';
      const payload = await api('messages' + query);
      if (requestEpoch !== epoch || inboxRequest !== request) return;
      const exhaustive = !older && !payload.nextBefore;
      if (!older && (!inboxOlderLoaded || exhaustive)) inbox.clear();
      else for (const item of inbox.values()) {
        if (item.archived === true) forgetConversation(item.id, item.aliases);
      }
      payload.conversations.forEach(rememberConversation);
      if (older || !inboxOlderLoaded || exhaustive) inboxNext = payload.nextBefore;
      if (exhaustive) inboxOlderLoaded = false;
      else if (older) inboxOlderLoaded = true;
      const unavailableUnread = payload.conversations.reduce((total, item) =>
        total + (unavailableThreads.has(item.id) ? (Number(item.unreadCount) || 0) : 0), 0);
      unreadCount = Math.max(0, (Number(payload.unreadCount) || 0) - unavailableUnread);
      inboxLoaded = true;
      inboxError = '';
      renderUnread();
      if (active) {
        const found = payload.conversations.find((item) => item.id === active.conversation.id
          || item.aliases?.includes(active.conversation.id)
          || contextKey(item) === contextKey(active.conversation));
        const summary = found && inbox.get(found.id);
        if (summary && summary.id !== active.conversation.id) adoptConversation(active, summary);
        else if (!summary && exhaustive && activeId && active.conversation.id === activeId) forgetConversation(activeId);
      }
    } catch (error) {
      if (requestEpoch === epoch && inboxRequest === request && (!quiet || !inboxLoaded)) inboxError = error.message;
    } finally {
      if (inboxRequest === request) {
        inboxRequest = null;
        renderInbox();
      }
    }
  }

  function newContext(conversation) {
    return {
      conversation, entries: [], deleted: new Set(), deleting: new Set(), nextBefore: null,
      loaded: false, olderLoaded: false, request: null, error: '', readThrough: '', reading: false,
      scrollTop: 0, atBottom: true,
    };
  }

  function contextKey(conversation) {
    if (publicIdPattern.test(conversation.peer?.publicId || '')) return `profile:${conversation.peer.publicId}`;
    return conversation.id ? `thread:${conversation.id}` : `post:${conversation.postId}`;
  }

  function rememberDrafts() {
    storeChatDrafts(accountScope, drafts, rememberedThread);
  }

  function draftFor(context) {
    const key = contextKey(context.conversation);
    if (!drafts.has(key)) drafts.set(key, newChatDraft());
    return drafts.get(key);
  }

  function mergeDraft(from, to) {
    if (from === to) return false;
    const source = drafts.get(from);
    if (!source || source.pending) return false;
    const destination = drafts.get(to);
    if (!destination || (!destination.text && !destination.attachment && !destination.pending && !destination.attempt)) {
      drafts.set(to, source);
    } else if (source !== destination) {
      if (source.text && source.text !== destination.text) {
        destination.text = [destination.text, source.text].filter(Boolean).join('\n');
        destination.revision += 1;
      }
      if (!destination.attachment) destination.attachment = source.attachment;
      else if (source.attachment !== destination.attachment) releaseAttachment(source.attachment);
    }
    drafts.delete(from);
    return true;
  }

  function mergeLegacyDrafts(conversation, originalKey) {
    if (conversation.archived === true) return false;
    const key = contextKey(conversation);
    const oldKeys = new Set();
    if (originalKey) oldKeys.add(originalKey);
    if (conversation.id) oldKeys.add(`thread:${conversation.id}`);
    for (const alias of conversation.aliases || []) oldKeys.add(`thread:${alias}`);
    if (conversation.postId) oldKeys.add(`post:${conversation.postId}`);
    const publicId = conversation.peer?.publicId;
    if (publicIdPattern.test(publicId || '')) {
      for (const draftKey of drafts.keys()) {
        if (draftKey.startsWith('post:') && getPost(draftKey.slice(5))?.author?.publicId === publicId) oldKeys.add(draftKey);
      }
    }
    let changed = false;
    for (const oldKey of oldKeys) if (mergeDraft(oldKey, key)) changed = true;
    if (changed) rememberDrafts();
    return changed;
  }

  function rememberConversation(conversation) {
    if (conversation.archived === true) {
      forgetConversation(conversation.id, conversation.aliases);
      return null;
    }
    if (unavailableThreads.has(conversation.id)) return null;
    const previous = inbox.get(conversation.id);
    const summary = previous?.updatedAt > conversation.updatedAt ? previous : conversation;
    for (const alias of conversation.aliases || []) inbox.delete(alias);
    inbox.set(conversation.id, summary);
    if (mergeLegacyDrafts(summary) && active && contextKey(active.conversation) === contextKey(summary)) {
      syncVisibleDraft(active);
    }
    return summary;
  }

  function forgetConversation(id, aliases = []) {
    const ids = new Set([id, ...(aliases || [])]);
    const matches = (item) => item && (ids.has(item.id) || item.aliases?.some((alias) => ids.has(alias)));
    for (const [key, item] of inbox) {
      if (!matches(item)) continue;
      ids.add(item.id);
      for (const alias of item.aliases || []) ids.add(alias);
      inbox.delete(key);
    }
    for (const [key, context] of contexts) {
      const item = context.conversation;
      if (!matches(item)) continue;
      ids.add(item.id);
      for (const alias of item.aliases || []) ids.add(alias);
      contexts.delete(key);
    }
    for (const removed of ids) unavailableThreads.add(removed);
    if (ids.has(rememberedThread)) {
      rememberedThread = '';
      rememberDrafts();
    }
    const closedActive = matches(active?.conversation);
    if (closedActive) {
      active = null;
      renderPanel();
    }
    renderInbox();
    if (closedActive && visible) (find('[data-chat-thread]') || root).focus({ preventScroll: true });
  }

  function cachedContext(conversation) {
    const key = contextKey(conversation);
    if (!contexts.has(key)) contexts.set(key, newContext(conversation));
    const context = contexts.get(key);
    if (!context.conversation.id || conversation.id) context.conversation = conversation;
    return context;
  }

  function rememberScroll() {
    const history = find('[data-chat-history]');
    if (!active || !history) return;
    active.scrollTop = history.scrollTop;
    active.atBottom = nearBottom(history);
  }

  function renderPanel({ focus = false, textareaFocus = false, selection } = {}) {
    const panel = find('[data-chat-panel]');
    if (!panel) return;
    find('.messages-layout').classList.toggle('has-active-thread', Boolean(active));
    if (!active) {
      teamTools.unmount();
      panel.innerHTML = empty('Выберите переписку', 'Здесь появятся сообщения выбранной переписки.');
      return;
    }
    const { peer } = active.conversation;
    panel.innerHTML = `<div class="message-thread-top"><header class="message-thread-header">
      <button class="message-back text-button" type="button" data-chat-back>К списку</button>
      ${avatarMarkup(peer.avatar, peer.nickname, 'message-avatar')}
      <h2 class="message-peer" data-chat-heading tabindex="-1">${escapeHtml(peer.nickname)}</h2>
    </header><div data-chat-team-tools></div></div>
    <div class="message-history" data-chat-history tabindex="0" aria-label="История сообщений">
      <div class="message-history-actions" data-chat-history-actions></div>
      <ol class="message-list" data-chat-message-list role="log" aria-label="Сообщения"></ol>
    </div>
    <form class="message-composer" data-chat-composer>
      <label class="message-input-label" for="message-draft">Сообщение</label>
      <textarea id="message-draft" class="form-input" name="message" rows="2" maxlength="${messageLimit}" enterkeyhint="send" placeholder="Напишите сообщение…"></textarea>
      <div class="message-composer-preview" data-chat-preview hidden></div>
      <div class="message-composer-tools">
        <input class="message-file-input" type="file" data-chat-file accept="${attachmentAccept}" hidden>
        <button class="message-attach text-button" type="button" data-chat-attach aria-label="Прикрепить фото или видео" title="Прикрепить фото или видео"><svg aria-hidden="true" focusable="false"><use href="#i-paperclip"></use></svg></button>
      </div>
      <button class="button button-primary" type="submit">Отправить</button>
      <p class="message-composer-status" data-chat-composer-status role="status" hidden></p>
      <p class="message-error form-error" data-chat-send-error role="alert" hidden></p>
    </form>`;
    const textarea = find('[data-chat-composer] textarea', panel);
    if (textarea) textarea.value = draftFor(active).text;
    teamTools.mount(find('[data-chat-team-tools]', panel), active);
    updateComposer(active);
    renderTimeline(active, 'bottom');
    if (active.loaded && !active.atBottom) find('[data-chat-history]').scrollTop = active.scrollTop;
    if (textareaFocus && textarea) {
      textarea.focus({ preventScroll: true });
      if (selection) textarea.setSelectionRange(...selection);
    } else if (focus || textareaFocus) {
      find('[data-chat-heading]', panel).focus({ preventScroll: true });
    }
  }

  function syncVisibleDraft(context) {
    const textarea = find('[data-chat-composer] textarea');
    if (active !== context || !textarea) return;
    const { text } = draftFor(context);
    if (textarea.value !== text) {
      const { selectionStart, selectionEnd } = textarea;
      textarea.value = text;
      if (document.activeElement === textarea) textarea.setSelectionRange(selectionStart, selectionEnd);
    }
    updateComposer(context);
  }

  function updateComposer(context) {
    if (context !== active) return;
    const form = find('[data-chat-composer]');
    if (!form) return;
    const draft = draftFor(context);
    form.setAttribute('aria-busy', String(draft.pending));
    find('button[type="submit"]', form).disabled = draft.pending;
    find('[data-chat-attach]', form).disabled = draft.pending;
    const error = find('[data-chat-send-error]', form);
    const lengthError = draft.text.trim().length > messageLimit ? `Сократите сообщение до ${messageLimit} символов перед отправкой.` : '';
    const errorText = draft.error || lengthError;
    if (error.textContent !== errorText) error.textContent = errorText;
    error.hidden = !errorText;
    const status = find('[data-chat-composer-status]', form);
    const statusText = draft.pending ? 'Отправляем…' : '';
    if (status.textContent !== statusText) status.textContent = statusText;
    status.hidden = !statusText;

    const preview = find('[data-chat-preview]', form);
    const attachment = draft.attachment;
    const url = attachment?.url || '';
    if (preview.dataset.url !== url) {
      preview.dataset.url = url;
      preview.hidden = !attachment;
      preview.innerHTML = attachment ? `
        ${attachment.kind === 'image' ? `<img src="${escapeHtml(url)}" alt="">`
          : `<video src="${escapeHtml(url)}" muted playsinline preload="metadata" aria-hidden="true"></video>`}
        <span class="message-preview-name">${escapeHtml(attachment.file.name)}</span>
        <button class="message-preview-remove text-button" type="button" data-chat-remove-file aria-label="Убрать вложение">Убрать</button>` : '';
    }
    const remove = find('[data-chat-remove-file]', preview);
    if (remove) remove.disabled = draft.pending;
  }

  function nearBottom(history = find('[data-chat-history]')) {
    return history && history.scrollHeight - history.clientHeight - history.scrollTop <= 48;
  }

  function messageMarkup(entry, conversationId) {
    return `<li class="message-bubble${entry.own ? ' is-own' : ''}" data-chat-entry="${escapeHtml(entry.id)}">
      ${entry.text ? `<p>${escapeHtml(entry.text)}</p>` : ''}
      ${mediaMarkup(entry.attachment, conversationId, entry.id)}
      <div class="message-bubble-actions">
        ${entry.teamTool === 'applications' ? `<button class="text-button" type="button" data-chat-open-applications="${escapeHtml(entry.applicationId || '')}">Открыть отклики</button>` : ''}
        ${entry.own ? `<button class="message-delete text-button" type="button" data-chat-delete="${escapeHtml(entry.id)}" aria-label="Удалить своё сообщение">Удалить</button>` : ''}
        <time class="message-time" datetime="${escapeHtml(entry.createdAt)}">${dateLabel(entry.createdAt, true)}</time>
      </div></li>`;
  }

  function renderEntries(context, list, placeholder) {
    if (!context.entries.length) {
      if (list.firstElementChild?.textContent !== placeholder || list.children.length !== 1) {
        list.innerHTML = `<li class="message-empty">${placeholder}</li>`;
      }
      return;
    }

    const existing = new Map([...list.children].map((node) => [node.dataset.chatEntry, node]));
    const template = document.createElement('template');
    let next = list.firstElementChild;
    for (const entry of context.entries) {
      const markup = messageMarkup(entry, context.conversation.id);
      let node = existing.get(entry.id);
      if (!node || entryMarkup.get(node) !== markup) {
        template.innerHTML = markup;
        const replacement = template.content.firstElementChild;
        entryMarkup.set(replacement, markup);
        if (node === next && node) next = replacement;
        node?.replaceWith(replacement);
        node = replacement;
      }
      if (node !== next) list.insertBefore(node, next);
      next = node.nextElementSibling;
      const remove = find('[data-chat-delete]', node);
      if (remove) remove.disabled = context.deleting.has(entry.id);
    }
    while (next) {
      const extra = next;
      next = next.nextElementSibling;
      extra.remove();
    }
  }

  function renderTimeline(context, position = 'keep') {
    if (context !== active) return;
    const list = find('[data-chat-message-list]');
    const history = find('[data-chat-history]');
    if (!list || !history) return;
    const atBottom = nearBottom(history);
    const previousHeight = history.scrollHeight;
    const previousTop = history.scrollTop;
    const actions = find('[data-chat-history-actions]');
    const olderButton = context.nextBefore ? '<button class="text-button message-older" type="button" data-chat-older>Более ранние сообщения</button>' : '';
    const retry = context.error ? `<p class="form-error">${escapeHtml(context.error)} <button type="button" class="text-button" data-chat-retry="thread">Повторить</button></p>` : '';
    const deleteError = context.deleteError ? `<p class="form-error" role="alert">${escapeHtml(context.deleteError)}</p>` : '';
    const controls = olderButton + retry + deleteError;
    if (actions.dataset.content !== controls) {
      actions.innerHTML = controls;
      actions.dataset.content = controls;
    }
    const placeholder = !context.conversation.id ? 'Напишите первое сообщение, чтобы начать переписку.'
      : !context.loaded && !context.error ? 'Загружаем сообщения…' : 'Здесь появятся сообщения.';
    renderEntries(context, list, placeholder);
    if (position === 'older') history.scrollTop = previousTop + history.scrollHeight - previousHeight;
    else if (position === 'bottom' || atBottom) history.scrollTop = history.scrollHeight;
  }

  function selectConversation(conversation, focus = true, snapshot = null, originalKey) {
    openingThread = null;
    if (conversation.archived === true || unavailableThreads.has(conversation.id)) {
      forgetConversation(conversation.id, conversation.aliases);
      return;
    }
    const previous = active;
    const previousId = active?.conversation.id;
    rememberScroll();
    const mergedDraft = mergeLegacyDrafts(conversation, originalKey);
    active = cachedContext(conversation);
    if (snapshot) {
      active.loaded = true;
      if (!active.olderLoaded) active.nextBefore = snapshot.nextBefore;
      mergeMessages(active, snapshot.messages, { deletedIds: snapshot.deletedIds });
    }
    rememberedThread = active.conversation.id || '';
    rememberDrafts();
    renderInbox();
    if (active === previous && previousId === active.conversation.id && !snapshot) {
      if (mergedDraft) syncVisibleDraft(active);
      if (focus) find('[data-chat-heading]')?.focus({ preventScroll: true });
      return;
    }
    renderPanel({ focus });
    if (active.conversation.id && !snapshot) refreshThread(active);
    else if (snapshot) markRead(active);
  }

  function openForPost(post) {
    if (!post?.id) return false;
    return openForPeer(post.author, post.id);
  }

  async function openThread(id, applicationId) {
    if (!visible || session !== 'ready' || !conversationIdPattern.test(id || '') || unavailableThreads.has(id)) return false;
    const request = {};
    openingThread = request;
    try {
      const snapshot = await api(`messages/${encodeURIComponent(id)}`);
      if (openingThread !== request || !visible) return false;
      const conversation = rememberConversation(snapshot.conversation);
      if (!conversation) return false;
      selectConversation(conversation, true, snapshot, `thread:${id}`);
      teamTools.open(applicationId);
      return true;
    } catch (error) {
      if (error.status === 404 && openingThread === request) {
        forgetConversation(id);
        refreshInbox({ quiet: true });
      }
      return false;
    } finally {
      if (openingThread === request) openingThread = null;
    }
  }

  function openForProfile(profile) {
    return openForPeer(profile);
  }

  async function openForPeer(peer, postId = null) {
    const hasPeerId = publicIdPattern.test(peer?.publicId || '');
    if (session !== 'ready' || !peer || (!hasPeerId && !postId)) return false;
    const unsent = { postId, peer };
    const key = contextKey(unsent);
    const existing = [...inbox.values()].find((conversation) => contextKey(conversation) === key
      || (!hasPeerId && conversation.postId === postId));
    const originalKey = postId ? `post:${postId}` : undefined;
    selectConversation(existing || unsent, true, null, originalKey);
    const context = active;
    if (context.conversation.id || !hasPeerId || context.lookup) return true;
    const request = {};
    context.lookup = request;
    const requestEpoch = epoch;
    try {
      const { conversation } = await api(`messages/profile/${peer.publicId}`);
      if (requestEpoch !== epoch || context.lookup !== request) return false;
      if (!conversation) return true;
      const summary = rememberConversation(conversation);
      if (!summary) return false;
      if (context.conversation.id !== summary.id) adoptConversation(context, summary);
      renderInbox();
    } catch {
      // The first send also resolves the canonical thread on the server.
    } finally {
      if (context.lookup === request) context.lookup = null;
    }
    return true;
  }

  function adoptConversation(context, conversation, { refresh = true } = {}) {
    if (context === active) rememberScroll();
    const previousKey = contextKey(context.conversation);
    const key = contextKey(conversation);
    mergeLegacyDrafts(conversation, previousKey);
    const next = contexts.get(key) || context;
    next.conversation = conversation;
    contexts.set(key, next);
    if (previousKey !== key) contexts.delete(previousKey);
    if (context !== active) return next;
    const textarea = find('[data-chat-composer] textarea');
    const textareaFocus = Boolean(textarea && textarea === document.activeElement);
    const selection = textareaFocus ? [textarea.selectionStart, textarea.selectionEnd] : undefined;
    active = next;
    rememberedThread = conversation.id;
    rememberDrafts();
    renderInbox();
    renderPanel({ textareaFocus, selection });
    if (refresh && visible) refreshThread(active);
    return active;
  }

  function mergeMessages(context, messages, { older = false, deletedIds = [] } = {}) {
    for (const id of deletedIds) context.deleted.add(id);
    for (const item of messages) if (item.deleted) context.deleted.add(item.id);
    const ids = new Set(messages.map((item) => item.id));
    const known = context.entries;
    let combined;
    if (older) {
      combined = [...messages, ...known.filter((item) => !ids.has(item.id))];
    } else {
      const positions = new Map(known.map((item, index) => [item.id, index]));
      let offset = 0;
      combined = [];
      for (const item of messages) {
        const position = positions.get(item.id);
        if (position !== undefined && position >= offset) {
          combined.push(...known.slice(offset, position).filter((entry) => !ids.has(entry.id)));
          offset = position + 1;
        }
        combined.push(item);
      }
      if (offset) combined.push(...known.slice(offset).filter((item) => !ids.has(item.id)));
      else combined = [...known, ...messages];
    }
    context.entries = combined.filter((item) => !context.deleted.has(item.id))
      .sort((first, second) => first.createdAt.localeCompare(second.createdAt));
  }

  async function refreshThread(context, { older = false, quiet = false, replace = false } = {}) {
    if (context !== active || !context?.conversation.id || (context.request && !replace) || (older && !context.nextBefore)) return;
    const request = {};
    const requestEpoch = epoch;
    const id = context.conversation.id;
    const query = older ? `?before=${encodeURIComponent(context.nextBefore)}` : '';
    context.request = request;
    if (!quiet) renderTimeline(context);
    try {
      const payload = await api(`messages/${encodeURIComponent(id)}${query}`);
      if (requestEpoch !== epoch || context !== active || context.request !== request) return;
      const conversation = rememberConversation(payload.conversation);
      if (!conversation) return;
      const thread = context.conversation.id === conversation.id ? context
        : adoptConversation(context, conversation, { refresh: false });
      thread.conversation = conversation;
      mergeMessages(thread, payload.messages, { older, deletedIds: payload.deletedIds });
      if (older || !thread.olderLoaded) thread.nextBefore = payload.nextBefore;
      if (older) thread.olderLoaded = true;
      const first = !thread.loaded;
      thread.loaded = true;
      thread.error = '';
      renderTimeline(thread, older ? 'older' : first ? 'bottom' : 'keep');
      teamTools.refresh();
      markRead(thread);
    } catch (error) {
      if (requestEpoch === epoch && context === active && context.request === request) {
        if (error.status === 404) {
          forgetConversation(id);
          refreshInbox({ quiet: true });
        } else if (!quiet || !context.loaded) context.error = error.message;
      }
    } finally {
      if (context.request === request) {
        context.request = null;
        renderTimeline(context);
      }
    }
  }

  async function markRead(context) {
    if (!visible || !canPoll() || context !== active || !nearBottom() || context.reading || !context.conversation.unreadCount) return;
    const message = context.entries.at(-1);
    if (!message || context.readThrough === message.id) return;
    const requestEpoch = epoch;
    context.reading = true;
    try {
      await api(`messages/${encodeURIComponent(context.conversation.id)}/read`, { method: 'PUT', body: { messageId: message.id } });
      if (requestEpoch !== epoch || context !== active) return;
      context.readThrough = message.id;
      if (context.entries.at(-1)?.id === message.id) {
        const conversation = inbox.get(context.conversation.id) || context.conversation;
        unreadCount = Math.max(0, unreadCount - (Number(conversation.unreadCount) || 0));
        inbox.set(conversation.id, { ...conversation, unreadCount: 0 });
        context.conversation = { ...context.conversation, unreadCount: 0 };
        renderInbox();
        renderUnread();
      }
    } catch {
      // A later visible refresh can retry the read receipt.
    } finally {
      context.reading = false;
      if (requestEpoch === epoch && context.readThrough === message.id) refreshInbox({ quiet: true, replace: true });
    }
  }

  async function send(form) {
    if (!active || session !== 'ready') return;
    const context = active;
    const requestEpoch = epoch;
    const textarea = find('textarea', form);
    const draft = draftFor(context);
    const text = textarea.value.trim();
    const revision = draft.revision;
    const file = draft.attachment?.file || null;
    if ((!text && !file) || draft.pending) return;
    if (text.length > messageLimit) {
      draft.error = `Сообщение может содержать до ${messageLimit} символов.`;
      updateComposer(context);
      return;
    }
    if (draft.attempt?.text !== text || draft.attempt.file !== file) {
      draft.attempt = { text, clientId: crypto.randomUUID(), file };
    }
    const { id, postId, peer } = context.conversation;
    const endpoint = id ? `messages/${encodeURIComponent(id)}`
      : postId ? 'messages/start' : `messages/profile/${peer.publicId}`;
    const body = makeChatBody(draft.attempt, id ? '' : postId);
    draft.pending = true;
    draft.error = '';
    draft.text = textarea.value;
    rememberDrafts();
    updateComposer(context);
    try {
      const result = await api(endpoint, { method: 'POST', body });
      if (requestEpoch !== epoch) return;
      const newest = inbox.get(context.conversation.id) || context.conversation;
      const conversation = result.conversation || (newest.id ? (newest.updatedAt > result.message.createdAt ? newest : {
        ...newest, lastMessage: result.message, updatedAt: result.message.createdAt,
      }) : null);
      if (!conversation?.id) throw new Error('Не удалось открыть переписку. Попробуйте ещё раз.');
      if (conversation.archived === true || unavailableThreads.has(conversation.id)) {
        forgetConversation(conversation.id, conversation.aliases);
        return;
      }

      if (draft.revision === revision && draft.text.trim() === text) draft.text = '';
      if (file && draft.attachment?.file === file) {
        releaseAttachment(draft.attachment);
        draft.attachment = null;
      }
      draft.attempt = null;
      draft.pending = false;
      const summary = rememberConversation(conversation);
      const thread = context.conversation.id === summary.id ? context
        : adoptConversation(context, summary, { refresh: false });
      thread.conversation = summary;
      mergeMessages(thread, [result.message]);
      rememberDrafts();
      if (thread === active) {
        syncVisibleDraft(thread);
        renderTimeline(thread, 'bottom');
        refreshThread(thread, { quiet: true, replace: true });
      }
      renderInbox();
      refreshInbox({ quiet: true, replace: true });
    } catch (error) {
      if (requestEpoch === epoch) {
        if (id && error.status === 404) {
          forgetConversation(id);
          refreshInbox({ quiet: true });
        } else draft.error = error.message;
      }
    } finally {
      draft.pending = false;
      if (requestEpoch === epoch && active && draftFor(active) === draft) updateComposer(active);
    }
  }

  async function deleteMessage(context, id, button) {
    const item = context?.entries.find((entry) => entry.id === id);
    if (!item?.own || context.deleting.has(id) || !window.confirm('Удалить сообщение у обоих участников?')) return;
    const requestEpoch = epoch;
    const conversationId = context.conversation.id;
    context.deleteError = '';
    context.deleting.add(id);
    renderTimeline(context);
    try {
      await api(`messages/${encodeURIComponent(conversationId)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (requestEpoch !== epoch) return;
      const hadFocus = document.activeElement === button;
      mergeMessages(context, [], { deletedIds: [id] });
      const summary = inbox.get(conversationId);
      if (summary?.lastMessage?.id === id) {
        const last = context.entries.at(-1);
        inbox.set(conversationId, {
          ...summary, updatedAt: last?.createdAt || summary.updatedAt,
          lastMessage: last || { ...summary.lastMessage, text: '', attachment: null, deleted: true },
        });
        renderInbox();
      }
      renderTimeline(context);
      if (hadFocus && context === active && visible) find('[data-chat-history]').focus({ preventScroll: true });
      refreshThread(context, { quiet: true, replace: true });
      refreshInbox({ quiet: true, replace: true });
    } catch (error) {
      if (requestEpoch === epoch) context.deleteError = error.message;
    } finally {
      context.deleting.delete(id);
      if (requestEpoch === epoch) renderTimeline(context);
    }
  }

  async function restoreThread() {
    if (active || openingThread || !rememberedThread || restoringThread) return;
    const id = rememberedThread;
    const known = inbox.get(id);
    if (known) {
      selectConversation(known, false);
      return;
    }
    const request = {};
    const requestEpoch = epoch;
    restoringThread = request;
    try {
      const snapshot = await api(`messages/${encodeURIComponent(id)}`);
      if (requestEpoch === epoch && visible && !active && !openingThread && rememberedThread === id) {
        const conversation = rememberConversation(snapshot.conversation);
        if (conversation) selectConversation(conversation, false, snapshot, `thread:${id}`);
      }
    } catch (error) {
      if (error.status === 404 && requestEpoch === epoch && rememberedThread === id) {
        forgetConversation(id);
        refreshInbox({ quiet: true });
      }
    } finally {
      if (restoringThread === request) restoringThread = null;
    }
  }

  function refreshVisible() {
    if (!canPoll()) return;
    refreshInbox({ quiet: true }).then(() => {
      if (canPoll() && visible && !active) restoreThread();
    });
    if (visible && active?.conversation.id) refreshThread(active, { quiet: true });
  }

  function schedulePoll(immediate = false) {
    clearTimeout(polling);
    if (!canPoll()) return;
    if (immediate) refreshVisible();
    polling = setTimeout(() => schedulePoll(true), visible ? threadPollInterval : inboxPollInterval);
  }

  function setVisible(value) {
    if (visible === value) return;
    visible = value;
    if (!value) openingThread = null;
    teamTools.setVisible(value && session === 'ready');
    schedulePoll(true);
  }

  function discardState() {
    clearChatDrafts(accountScope);
    accountScope = '';
    rememberedThread = '';
    for (const draft of drafts.values()) releaseAttachment(draft.attachment);
    drafts.clear();
    contexts.clear();
    unavailableThreads.clear();
    active = null;
    inbox.clear();
    inboxNext = null;
    inboxLoaded = false;
    inboxOlderLoaded = false;
    inboxError = '';
    unreadCount = 0;
  }

  function setSession(mode, scope = '') {
    if (session === mode && (mode !== 'ready' || accountScope === scope)) return;
    epoch += 1;
    openingThread = null;
    inboxRequest = null;
    restoringThread = null;
    for (const context of contexts.values()) {
      context.request = null;
      context.lookup = null;
    }
    session = mode;
    teamTools.setVisible(false);
    if (mode === 'ready') {
      if (accountScope !== scope) {
        discardState();
        accountScope = scope;
        ({ drafts, thread: rememberedThread } = readChatDrafts(scope));
      }
      shell();
      teamTools.setVisible(visible);
      renderUnread();
      schedulePoll(true);
      return;
    }
    if (mode === 'guest' || mode === 'profile') discardState();
    if (mode !== 'error') renderUnread();
    schedulePoll();
    gate();
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if (data.chatThread) {
      const conversation = inbox.get(data.chatThread);
      if (conversation) selectConversation(conversation);
    } else if (button.hasAttribute('data-chat-back')) {
      openingThread = null;
      const selectedId = active?.conversation.id;
      rememberScroll();
      active = null;
      rememberedThread = '';
      rememberDrafts();
      renderInbox();
      renderPanel();
      const items = [...root.querySelectorAll('[data-chat-thread]')];
      (items.find((item) => item.dataset.chatThread === selectedId) || items[0] || root).focus({ preventScroll: true });
    } else if (button.hasAttribute('data-chat-older')) {
      refreshThread(active, { older: true });
    } else if (button.hasAttribute('data-chat-more')) {
      refreshInbox({ older: true });
    } else if (data.chatRetry === 'inbox') {
      refreshInbox();
    } else if (data.chatRetry === 'thread') {
      refreshThread(active);
    } else if (button.hasAttribute('data-chat-open-applications')) {
      teamTools.open(data.chatOpenApplications);
    } else if (button.hasAttribute('data-chat-signin')) {
      onSignIn();
    } else if (button.hasAttribute('data-chat-profile')) {
      onProfile();
    } else if (button.hasAttribute('data-chat-reload')) {
      onReload();
    } else if (data.chatDelete) {
      deleteMessage(active, data.chatDelete, button);
    } else if (active && button.hasAttribute('data-chat-attach')) {
      find('[data-chat-file]').click();
    } else if (active && button.hasAttribute('data-chat-remove-file')) {
      const draft = draftFor(active);
      releaseAttachment(draft.attachment);
      draft.attachment = null;
      draft.error = '';
      updateComposer(active);
      find('[data-chat-attach]').focus();
    }
  });
  root.addEventListener('change', (event) => {
    const input = event.target;
    if (!active || !input.hasAttribute('data-chat-file')) return;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const draft = draftFor(active);
    if (draft.pending) return;
    try {
      const attachment = setAttachment(file);
      releaseAttachment(draft.attachment);
      draft.attachment = attachment;
      draft.error = '';
    } catch (error) {
      draft.error = error.message;
    }
    updateComposer(active);
  });
  root.addEventListener('input', (event) => {
    if (!active || event.target.name !== 'message') return;
    const draft = draftFor(active);
    draft.text = event.target.value;
    draft.revision += 1;
    rememberDrafts();
    draft.error = '';
    updateComposer(active);
  });
  root.addEventListener('compositionstart', (event) => {
    if (event.target.name === 'message') composing.add(event.target);
  });
  root.addEventListener('compositionend', (event) => {
    if (event.target.name === 'message') composing.delete(event.target);
  });
  root.addEventListener('keydown', (event) => {
    const input = event.target;
    if (input.name !== 'message' || event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229 || composing.has(input)) return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
      allowNewline.add(input);
      return;
    }
    event.preventDefault();
    if (!event.repeat) send(input.form);
  });
  root.addEventListener('keyup', (event) => {
    if (event.key === 'Enter') allowNewline.delete(event.target);
  });
  root.addEventListener('beforeinput', (event) => {
    const input = event.target;
    if (input.name !== 'message' || !event.cancelable || event.isComposing || composing.has(input)) return;
    if (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph') return;
    if (allowNewline.delete(input)) return;
    event.preventDefault();
    send(input.form);
  });
  root.addEventListener('submit', (event) => {
    if (!event.target.hasAttribute('data-chat-composer')) return;
    event.preventDefault();
    send(event.target);
  });
  root.addEventListener('scroll', (event) => {
    if (active && event.target.hasAttribute?.('data-chat-history')) markRead(active);
  }, true);
  document.addEventListener('visibilitychange', () => schedulePoll(true));
  window.addEventListener('focus', () => schedulePoll(true));
  root.tabIndex = -1;
  setSession('loading');
  return { setSession, setVisible, openForPost, openForProfile, openThread };
}