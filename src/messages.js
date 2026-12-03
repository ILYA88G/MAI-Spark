import {ApiError, readJsonBody, stringField} from './profile-fields.js';
import {discardChatMedia, isChatMediaForm, readChatMediaForm, serveChatMedia, storeChatMedia} from './chat-media.js';

const pageSize = 40;
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const profileRoute = /^\/api\/messages\/profile\/([a-f\d]{32})$/;
const missingConversation = 'Переписка не найдена.';
const missingMessage = 'Сообщение не найдено.';
const unavailableProfile = 'Профиль недоступен для переписки.';
const profileRequired = 'Войдите в аккаунт с заполненной анкетой, чтобы переписываться.';
const directPostPrefix = 'profile:';
const directTitle = 'Личная переписка';

export const activeConversation = "conversation.initiator_id NOT GLOB 'deleted:*' AND conversation.owner_id NOT GLOB 'deleted:*'";
const visibleConversation = `(conversation.initiator_id = ? OR conversation.owner_id = ?) AND ${activeConversation}`;
const seenSequence = '(CASE WHEN conversation.initiator_id = ? THEN conversation.initiator_seen ELSE conversation.owner_seen END)';
const conversationPair = `MIN(conversation.initiator_id, conversation.owner_id) = MIN(?, ?)
  AND MAX(conversation.initiator_id, conversation.owner_id) = MAX(?, ?)`;
const canonicalConversationId = 'COALESCE((SELECT conversation_id FROM mai_conversation_links WHERE alias_id = ?), ?)';
const activeDirectRecipient = `target.public_id = ? AND target.user_id <> ? AND target.user_id NOT GLOB 'deleted:*'
  AND NOT EXISTS (
  SELECT 1 FROM mai_accounts AS account WHERE account.id = target.user_id
    AND account.activated_at IS NULL AND account.verified_at IS NULL
)`;
const messageFields = `message.id, message.conversation_id, message.text, message.created_at,
  message.sender_id, message.client_id, message.attachment_type, message.attachment_size, message.deleted_at`;

function unreadMessage(alias) {
  return `${alias}.sender_id <> ? AND ${alias}.deleted_at IS NULL
    AND (${alias}.sequence > ${seenSequence} OR EXISTS (
      SELECT 1 FROM mai_conversation_unread AS unread
      WHERE unread.reader_id = ? AND unread.message_id = ${alias}.id
    ))`;
}

const conversationSummary = `
  SELECT conversation.id, conversation.post_id, conversation.post_title,
    peer.nickname AS peer_nickname, peer.avatar AS peer_avatar, peer.public_id AS peer_public_id,
    (SELECT json_group_array(link.alias_id) FROM mai_conversation_links AS link
      WHERE link.conversation_id = conversation.id AND link.alias_id IS NOT NULL) AS aliases_json,
    activity.id AS activity_id, activity.created_at AS activity_created_at,
    latest.id AS last_id, latest.text AS last_text, latest.created_at AS last_created_at,
    latest.sender_id AS last_sender_id, latest.client_id AS last_client_id, latest.attachment_type AS last_attachment_type,
    latest.attachment_size AS last_attachment_size, latest.deleted_at AS last_deleted_at,
    (
      SELECT COUNT(*) FROM mai_messages AS unseen
      WHERE unseen.conversation_id = conversation.id AND ${unreadMessage('unseen')}
    ) AS unread_count
  FROM mai_conversations AS conversation
  JOIN mai_profiles AS peer ON peer.user_id = CASE WHEN conversation.initiator_id = ?
    THEN conversation.owner_id ELSE conversation.initiator_id END
  JOIN mai_messages AS activity ON activity.sequence = (
    SELECT MAX(message.sequence) FROM mai_messages AS message WHERE message.conversation_id = conversation.id
  )
  JOIN mai_messages AS latest ON latest.sequence = COALESCE((
    SELECT MAX(message.sequence) FROM mai_messages AS message
    WHERE message.conversation_id = conversation.id AND message.deleted_at IS NULL
  ), activity.sequence)
  WHERE ${visibleConversation}`;

function json(value, status = 200) {
  return Response.json(value, {
    status,
    headers: {'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'},
  });
}

function readId(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new ApiError(400, 'Проверьте данные сообщения.');
  }
  return value.toLowerCase();
}

function readCursor(url) {
  const before = url.searchParams.get('before');
  return before === null ? null : readId(before);
}

function checkWriteOrigin(request, url) {
  const origin = request.headers.get('Origin');
  if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    throw new ApiError(403, 'Откройте MAI Spark, чтобы продолжить.');
  }
}

function messageValue(row, actor) {
  const deleted = Boolean(row.deleted_at);
  const clientId = row.client_id?.replace(/^legacy:[\da-f-]{36}:/i, '');
  const applicationId = clientId?.match(/^application:(?:created|decision):([\da-f-]{36})$/i)?.[1];
  return {
    id: row.id,
    text: deleted ? '' : row.text,
    createdAt: row.created_at,
    own: row.sender_id === actor,
    deleted,
    ...(!deleted && applicationId ? {teamTool: 'applications', applicationId} : {}),
    attachment: !deleted && row.attachment_type ? {
      url: `/api/messages/${row.conversation_id}/media/${row.id}`,
      contentType: row.attachment_type,
      size: row.attachment_size,
    } : null,
  };
}

function conversationValue(row, actor) {
  return {
    id: row.id,
    aliases: JSON.parse(row.aliases_json),
    archived: false,
    postId: row.post_id.startsWith(directPostPrefix) ? null : row.post_id,
    title: row.post_title,
    peer: {nickname: row.peer_nickname, avatar: row.peer_avatar, publicId: row.peer_public_id},
    lastMessage: messageValue({
      id: row.last_id, conversation_id: row.id, text: row.last_text, created_at: row.last_created_at,
      sender_id: row.last_sender_id, client_id: row.last_client_id, attachment_type: row.last_attachment_type,
      attachment_size: row.last_attachment_size, deleted_at: row.last_deleted_at,
    }, actor),
    unreadCount: row.unread_count,
    updatedAt: row.activity_created_at,
  };
}

function selectConversations(db, actor, suffix, ...parameters) {
  return db.prepare(conversationSummary + suffix).bind(actor, actor, actor, actor, actor, actor, ...parameters);
}

async function listConversations(db, actor, url) {
  const before = readCursor(url);
  // Keep an issued cursor usable if its conversation disappeared between pages.
  const [page, unread] = await db.batch([
    selectConversations(db, actor, `
      AND (? IS NULL OR activity.sequence < (
        SELECT edge.sequence FROM mai_messages AS edge
        JOIN mai_conversations AS previous ON previous.id = edge.conversation_id
        WHERE edge.id = ? AND (previous.initiator_id = ? OR previous.owner_id = ?)
      ))
      ORDER BY activity.sequence DESC
      LIMIT ?
    `, before, before, actor, actor, pageSize + 1),
    db.prepare(`
      SELECT COUNT(*) AS total
      FROM mai_conversations AS conversation
      JOIN mai_messages AS message ON message.conversation_id = conversation.id
      WHERE ${visibleConversation} AND ${unreadMessage('message')}
    `).bind(actor, actor, actor, actor, actor),
  ]);

  const rows = page.results.slice(0, pageSize);
  return json({
    conversations: rows.map(row => conversationValue(row, actor)),
    unreadCount: unread.results[0].total,
    nextBefore: page.results.length > pageSize ? rows.at(-1).activity_id : null,
  });
}

async function getConversation(db, actor, id, url) {
  const before = readCursor(url);
  const [summary, history, deletions] = await db.batch([
    selectConversations(db, actor, ` AND conversation.id = ${canonicalConversationId}`, id, id),
    db.prepare(`
      SELECT ${messageFields}
      FROM mai_messages AS message
      JOIN mai_conversations AS conversation ON conversation.id = message.conversation_id
      WHERE conversation.id = ${canonicalConversationId} AND ${visibleConversation}
        AND (? IS NULL OR message.sequence < (
          SELECT edge.sequence FROM mai_messages AS edge
          WHERE edge.id = ? AND edge.conversation_id = conversation.id
        ))
      ORDER BY message.sequence DESC
      LIMIT ?
    `).bind(id, id, actor, actor, before, before, pageSize + 1),
    db.prepare(`
      SELECT message.id FROM mai_messages AS message
      JOIN mai_conversations AS conversation ON conversation.id = message.conversation_id
      WHERE conversation.id = ${canonicalConversationId} AND ${visibleConversation} AND message.deleted_at IS NOT NULL
      ORDER BY message.deleted_at DESC, message.sequence DESC LIMIT 512
    `).bind(id, id, actor, actor),
  ]);

  if (!summary.results[0]) throw new ApiError(404, missingConversation);
  const rows = history.results.slice(0, pageSize).reverse();
  return json({
    conversation: conversationValue(summary.results[0], actor),
    messages: rows.map(row => messageValue(row, actor)),
    nextBefore: history.results.length > pageSize ? rows[0].id : null,
    deletedIds: deletions.results.map(row => row.id),
  });
}

async function messageDraft(request) {
  const multipart = isChatMediaForm(request);
  const values = multipart ? await readChatMediaForm(request) : await readJsonBody(request, undefined, true);
  const attachment = multipart ? values.attachment : null;
  return {
    id: crypto.randomUUID(),
    text: stringField(values.text, 'Сообщение', 2_000, attachment ? 0 : 1),
    clientId: readId(values.clientId),
    postId: values.postId,
    createdAt: new Date().toISOString(),
    attachment,
  };
}

function insertMessage(db, actor, draft, scope, ...parameters) {
  return db.prepare(`
    INSERT INTO mai_messages (id, conversation_id, sender_id, client_id, text, created_at, attachment_type, attachment_size)
    SELECT ?, conversation.id, ?, ?, ?, MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE((
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', previous.created_at, '+0.001 seconds')
      FROM mai_messages AS previous WHERE previous.conversation_id = conversation.id
      ORDER BY previous.sequence DESC LIMIT 1
    ), '')), ?, ?
    FROM mai_conversations AS conversation
    WHERE ${visibleConversation} AND ${scope}
    ON CONFLICT(conversation_id, sender_id, client_id) DO NOTHING
  `).bind(draft.id, actor, draft.clientId, draft.text, draft.createdAt,
    draft.attachment?.contentType ?? null, draft.attachment?.size ?? null, actor, actor, ...parameters);
}

function selectSentMessage(db, actor, clientId, scope, ...parameters) {
  return db.prepare(`
    SELECT ${messageFields}
    FROM mai_messages AS message
    JOIN mai_conversations AS conversation ON conversation.id = message.conversation_id
    WHERE ${visibleConversation} AND ${scope} AND message.sender_id = ? AND message.client_id = ?
  `).bind(actor, actor, ...parameters, actor, clientId);
}

async function discardMedia(env, id) {
  try {
    await discardChatMedia(env, id);
  } catch (error) {
    console.warn('MAI Spark message media cleanup failed', error?.name);
  }
}

async function persistDraft(env, draft, execute) {
  if (!draft.attachment) return execute();
  await storeChatMedia(env, draft.id, draft.attachment);

  let result;
  try {
    result = await execute();
  } catch (error) {
    // A network error can hide a committed D1 write; clean up only a confirmed rejection.
    if (/SQLITE_CONSTRAINT|constraint failed/i.test((error?.message || '') + ' ' + (error?.cause?.message || ''))) {
      await discardMedia(env, draft.id);
    }
    throw error;
  }

  if (result.message?.id !== draft.id) await discardMedia(env, draft.id);
  return result;
}

async function recordFirstMessage(env, actor, draft, insertConversation, scope, keys, unavailable, postLink) {
  // Creating or finding a thread and recording its first message is one transaction.
  const {message, conversation} = await persistDraft(env, draft, async () => {
    const statements = [insertConversation];
    if (postLink) statements.push(postLink);
    statements.push(
      insertMessage(env.DB, actor, draft, scope, ...keys),
      selectConversations(env.DB, actor, ' AND ' + scope, ...keys),
      selectSentMessage(env.DB, actor, draft.clientId, scope, ...keys),
    );
    const [summary, sent] = (await env.DB.batch(statements)).slice(-2);
    return {message: sent.results[0], conversation: summary.results[0]};
  });

  if (!message || !conversation) throw new ApiError(404, unavailable);
  return json({
    conversation: conversationValue(conversation, actor),
    message: messageValue(message, actor),
  }, message.id === draft.id ? 201 : 200);
}

async function reuseLegacyClientId(db, actor, draft, id, alias) {
  if (!alias || id === alias) return;
  const clientId = 'legacy:' + alias + ':' + draft.clientId;
  const row = await db.prepare(`
    SELECT 1 FROM mai_messages WHERE conversation_id = ? AND sender_id = ? AND client_id = ?
  `).bind(id, actor, clientId).first();
  if (row) draft.clientId = clientId;
}

async function postRecipient(db, actor, postId) {
  return db.prepare(`
    SELECT CASE WHEN conversation.initiator_id = ? THEN conversation.owner_id ELSE conversation.initiator_id END AS user_id,
      link.alias_id, conversation.id AS conversation_id, 0 AS priority
    FROM mai_conversation_links AS link
    JOIN mai_conversations AS conversation ON conversation.id = link.conversation_id
    WHERE link.post_id = ? AND link.initiator_id = ? AND ${visibleConversation}
    UNION ALL
    SELECT post.user_id, NULL, NULL, 1 FROM mai_posts AS post WHERE post.id = ? AND post.user_id <> ?
    UNION ALL
    SELECT owner_id, NULL, id, 2 FROM mai_conversations WHERE post_id = ? AND initiator_id = ?
    UNION ALL
    SELECT owner_id, NULL, conversation_id, 3 FROM mai_applications WHERE post_id = ? AND applicant_id = ?
    ORDER BY priority LIMIT 1
  `).bind(actor, postId, actor, actor, actor, postId, actor, postId, actor, postId, actor).first();
}

async function startConversation(request, env, actor) {
  const db = env.DB;
  const draft = await messageDraft(request);
  const postId = readId(draft.postId);
  const unavailablePost = 'Объявление недоступно для переписки.';
  const recipient = await postRecipient(db, actor, postId);
  if (!recipient || recipient.user_id.startsWith('deleted:')) throw new ApiError(404, unavailablePost);
  await reuseLegacyClientId(db, actor, draft, recipient.conversation_id, recipient.alias_id);

  const keys = [actor, recipient.user_id, actor, recipient.user_id];
  const insertConversation = db.prepare(`
    INSERT INTO mai_conversations (id, post_id, post_title, initiator_id, owner_id, created_at)
    SELECT ?, post.id, CASE WHEN post.title = '' AND post.open_to_projects = 1
      THEN 'Ищу команду для любого проекта' ELSE post.title END, sender.user_id, post.user_id, ?
    FROM mai_posts AS post
    JOIN mai_profiles AS sender ON sender.user_id = ?
    WHERE post.id = ? AND post.user_id = ? AND post.user_id <> sender.user_id
      AND post.user_id NOT GLOB 'deleted:*' AND sender.user_id NOT GLOB 'deleted:*'
    ON CONFLICT DO NOTHING
  `).bind(crypto.randomUUID(), draft.createdAt, actor, postId, recipient.user_id);
  const postLink = db.prepare(`
    INSERT INTO mai_conversation_links (post_id, initiator_id, conversation_id)
    SELECT ?, ?, conversation.id FROM mai_conversations AS conversation
    WHERE ${conversationPair} AND ${activeConversation}
      AND (conversation.post_id <> ? OR conversation.initiator_id <> ?)
    ON CONFLICT(post_id, initiator_id) DO NOTHING
  `).bind(postId, actor, ...keys, postId, actor);
  return recordFirstMessage(env, actor, draft, insertConversation, conversationPair, keys, unavailablePost, postLink);
}

async function directRecipient(db, actor, publicId) {
  const target = await db.prepare(`
    SELECT target.user_id FROM mai_profiles AS target WHERE ${activeDirectRecipient}
  `).bind(publicId, actor).first();
  if (!target) throw new ApiError(404, unavailableProfile);
  return target.user_id;
}

async function findProfileConversation(db, actor, publicId) {
  const target = await directRecipient(db, actor, publicId);
  const row = await selectConversations(db, actor, ' AND ' + conversationPair, actor, target, actor, target).first();
  return json({conversation: row ? conversationValue(row, actor) : null});
}

async function startProfileConversation(request, env, actor, publicId) {
  const target = await directRecipient(env.DB, actor, publicId);
  const draft = await messageDraft(request);
  const id = crypto.randomUUID();
  const insertConversation = env.DB.prepare(`
    INSERT INTO mai_conversations (id, post_id, post_title, initiator_id, owner_id, created_at)
    SELECT ?, ?, ?, sender.user_id, target.user_id, ?
    FROM mai_profiles AS target JOIN mai_profiles AS sender ON sender.user_id = ?
    WHERE ${activeDirectRecipient} AND target.user_id = ? AND sender.user_id NOT GLOB 'deleted:*'
    ON CONFLICT DO NOTHING
  `).bind(id, directPostPrefix + id, directTitle, draft.createdAt, actor, publicId, actor, target);
  return recordFirstMessage(env, actor, draft, insertConversation, conversationPair,
    [actor, target, actor, target], unavailableProfile);
}

async function reply(request, env, actor, requestedId) {
  const db = env.DB;
  const conversation = await db.prepare(`
    SELECT conversation.id FROM mai_conversations AS conversation
    WHERE conversation.id = ${canonicalConversationId} AND ${visibleConversation}
  `).bind(requestedId, requestedId, actor, actor).first();
  if (!conversation) throw new ApiError(404, missingConversation);

  const id = conversation.id;
  const draft = await messageDraft(request);
  await reuseLegacyClientId(db, actor, draft, id, requestedId);
  const scope = 'conversation.id = ?';
  const {message} = await persistDraft(env, draft, async () => {
    const [, sent] = await db.batch([
      insertMessage(db, actor, draft, scope, id),
      selectSentMessage(db, actor, draft.clientId, scope, id),
    ]);
    return {message: sent.results[0]};
  });

  if (!message) throw new ApiError(404, missingConversation);
  return json({message: messageValue(message, actor)}, message.id === draft.id ? 201 : 200);
}

async function readAttachment(request, env, actor, id, messageId) {
  const row = await env.DB.prepare(`
    SELECT message.attachment_type, message.attachment_size
    FROM mai_messages AS message
    JOIN mai_conversations AS conversation ON conversation.id = message.conversation_id
    WHERE conversation.id = ${canonicalConversationId} AND message.id = ? AND ${visibleConversation}
      AND message.deleted_at IS NULL AND message.attachment_type IS NOT NULL
  `).bind(id, id, messageId, actor, actor).first();
  if (!row) throw new ApiError(404, missingMessage);
  return serveChatMedia(request, env, messageId, row.attachment_type, row.attachment_size);
}

async function deleteMessage(env, actor, id, messageId) {
  const db = env.DB;
  const owned = `message.conversation_id = ${canonicalConversationId} AND message.id = ? AND message.sender_id = ? AND EXISTS (
    SELECT 1 FROM mai_conversations AS conversation
    WHERE conversation.id = message.conversation_id AND ${visibleConversation}
  )`;
  const keys = [id, id, messageId, actor, actor, actor];
  const [previous] = await db.batch([
    db.prepare(`SELECT attachment_type FROM mai_messages AS message WHERE ${owned}`).bind(...keys),
    db.prepare(`
      UPDATE mai_messages AS message
      SET text = '', deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), attachment_type = NULL, attachment_size = NULL
      WHERE ${owned} AND message.deleted_at IS NULL
    `).bind(...keys),
  ]);

  const row = previous.results[0];
  if (!row) throw new ApiError(404, missingMessage);
  if (row.attachment_type) await discardMedia(env, messageId);
  return json({ok: true, messageId});
}

async function markRead(request, db, actor, id) {
  const values = await readJsonBody(request, undefined, true);
  const readIdValue = readId(values.messageId);
  const [updated] = await db.batch([
    db.prepare(`
      UPDATE mai_conversations AS conversation
      SET initiator_seen = CASE WHEN conversation.initiator_id = ?
            THEN MAX(conversation.initiator_seen, selected.sequence) ELSE conversation.initiator_seen END,
          owner_seen = CASE WHEN conversation.owner_id = ?
            THEN MAX(conversation.owner_seen, selected.sequence) ELSE conversation.owner_seen END
      FROM mai_messages AS selected
      WHERE conversation.id = ${canonicalConversationId} AND ${visibleConversation}
        AND selected.id = ? AND selected.conversation_id = conversation.id
      RETURNING id
    `).bind(actor, actor, id, id, actor, actor, readIdValue),
    db.prepare(`
      DELETE FROM mai_conversation_unread AS unread WHERE unread.reader_id = ? AND EXISTS (
        SELECT 1 FROM mai_messages AS message
        JOIN mai_messages AS selected ON selected.conversation_id = message.conversation_id
        JOIN mai_conversations AS conversation ON conversation.id = selected.conversation_id
        WHERE message.id = unread.message_id AND selected.id = ? AND message.sequence <= selected.sequence
          AND conversation.id = ${canonicalConversationId} AND ${visibleConversation}
      )
    `).bind(actor, readIdValue, id, id, actor, actor),
  ]);

  if (!updated.results[0]) throw new ApiError(404, missingConversation);
  return json({ok: true});
}

export async function handleMessages(request, env, identity) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  try {
    const actor = identity?.userId;
    if (!actor) throw new ApiError(401, profileRequired);
    if (method !== 'GET' && method !== 'HEAD') checkWriteOrigin(request, url);

    if (path === '/api/messages' && method === 'GET') return await listConversations(env.DB, actor, url);
    if (path === '/api/messages/start' && method === 'POST') return await startConversation(request, env, actor);
    const publicId = profileRoute.exec(path)?.[1];
    if (publicId && method === 'GET') return await findProfileConversation(env.DB, actor, publicId);
    if (publicId && method === 'POST') return await startProfileConversation(request, env, actor, publicId);

    const match = /^\/api\/messages\/([\da-f-]{36})(?:\/(read|media\/[\da-f-]{36}|[\da-f-]{36}))?$/i.exec(path);
    if (match) {
      const id = readId(match[1]);
      const action = match[2]?.toLowerCase();
      if (!action && method === 'GET') return await getConversation(env.DB, actor, id, url);
      if (!action && method === 'POST') return await reply(request, env, actor, id);
      if (action === 'read' && method === 'PUT') return await markRead(request, env.DB, actor, id);
      if (action?.startsWith('media/') && (method === 'GET' || method === 'HEAD')) {
        return await readAttachment(request, env, actor, id, readId(action.slice(6)));
      }
      if (action && uuidPattern.test(action) && method === 'DELETE') return await deleteMessage(env, actor, id, action);
    }

    return json({error: 'Этот адрес не найден.'}, 404);
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    console.error('MAI Spark messages request failed', method, error?.name);
    return json({error: 'Не удалось открыть переписку. Попробуйте чуть позже.'}, 500);
  }
}
