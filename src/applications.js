import {ApiError, readJsonBody, stringField} from './profile-fields.js';
import {activeConversation} from './messages.js';

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const decisionStatuses = new Set(['accepted', 'declined']);
export const acceptedApplicationCount = `(
  SELECT COUNT(*) FROM mai_applications WHERE post_id = post.id AND status = 'accepted'
)`;
const acceptsApplications = `post.type = 'seeks_members' AND
  (post.capacity IS NULL OR ${acceptedApplicationCount} < post.capacity)`;
const applicationFields = `application.id, application.role, application.note, application.status,
  application.post_id, application.project_title, application.created_at, application.decided_at,
  application.conversation_id, application.owner_id,
  CASE WHEN ${acceptsApplications} THEN 0 ELSE 1 END AS recruitment_closed`;
const applicationListing = 'LEFT JOIN mai_posts AS post ON post.id = application.post_id AND post.user_id = application.owner_id';
const unorderedPair = `min(conversation.initiator_id, conversation.owner_id) = min(applicant.user_id, post.user_id)
  AND max(conversation.initiator_id, conversation.owner_id) = max(applicant.user_id, post.user_id)`;
const conversationMember = '(conversation.initiator_id = ? OR conversation.owner_id = ?)';
const missingApplication = 'Отклик не найден.';
const recruitmentClosed = 'Набор закрыт.';
const activeParticipants = "application.applicant_id NOT GLOB 'deleted:*' AND application.owner_id NOT GLOB 'deleted:*'";
const activeApplication = `${activeParticipants} AND EXISTS (
  SELECT 1 FROM mai_conversations AS conversation
  WHERE conversation.id = application.conversation_id AND ${activeConversation}
)`;
const activeListingOwner = "post.user_id NOT GLOB 'deleted:*'";

function json(value, status = 200) {
  return Response.json(value, {
    status,
    headers: {'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'},
  });
}

function requireActor(request, identity, url) {
  if (!identity?.userId) throw new ApiError(401, 'Войдите, чтобы пользоваться откликами.');

  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' &&
      ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
    throw new ApiError(403, 'Откройте MAI Spark, чтобы продолжить.');
  }
  return identity.userId;
}

function readId(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new ApiError(400, 'Проверьте данные отклика.');
  }
  return value.toLowerCase();
}

function applicationValue(row, actor) {
  const canDecide = row.status === 'pending' && row.owner_id === actor;
  const closed = row.recruitment_closed === 1;
  return {
    id: row.id,
    postId: row.post_id,
    role: row.role,
    note: row.note,
    status: row.status,
    projectTitle: row.project_title,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    canDecide,
    canAccept: canDecide && !closed,
    recruitmentClosed: closed,
    conversationId: row.conversation_id,
  };
}

function applicationResponse(row, actor, status = 200) {
  const application = applicationValue(row, actor);
  return json({application, conversationId: application.conversationId}, status);
}

async function getApplications(db, actor, id) {
  const {results} = await db.prepare(`
    SELECT ${applicationFields}
    FROM mai_conversations AS conversation
    LEFT JOIN mai_applications AS application ON application.conversation_id = conversation.id
      AND ${activeParticipants}
    ${applicationListing}
    WHERE conversation.id = COALESCE((SELECT conversation_id FROM mai_conversation_links WHERE alias_id = ?), ?)
      AND ${conversationMember} AND ${activeConversation}
    ORDER BY application.created_at DESC, application.id DESC
  `).bind(id, id, actor, actor).all();

  if (!results.length) throw new ApiError(404, 'Переписка не найдена.');
  const applications = results.filter(row => row.id).map(row => applicationValue(row, actor));
  return json({applications, application: applications[0] ?? null});
}

function insertNotice(db, actor, applicationId, clientId, text, time, scope = '', ...parameters) {
  return db.prepare(`
    INSERT INTO mai_messages (id, conversation_id, sender_id, client_id, text, created_at)
    SELECT ?, application.conversation_id, ?, ?,
      ? || char(10) || 'Проект: «' || application.project_title || '».',
      MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE((
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', previous.created_at, '+0.001 seconds')
      FROM mai_messages AS previous WHERE previous.conversation_id = application.conversation_id
      ORDER BY previous.sequence DESC LIMIT 1
    ), ''))
    FROM mai_applications AS application WHERE application.id = ? AND ${activeApplication} ${scope}
    ON CONFLICT(conversation_id, sender_id, client_id) DO NOTHING
  `).bind(crypto.randomUUID(), actor, clientId, text, time, applicationId, ...parameters);
}

async function createApplication(request, db, actor) {
  const body = await readJsonBody(request, undefined, true);
  const postId = readId(body.postId);
  const role = stringField(body.role, 'Роль', 72, 1);
  const note = stringField(body.note, 'Сообщение к отклику', 500);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const message = `Отклик на объявление. Роль: ${role}.${note ? '\n\n' + note : ''}`;

  // Finding or creating the pair's chat, reserving the application, and notifying commit together.
  const [, , , stored, full] = await db.batch([
    db.prepare(`
      INSERT INTO mai_conversations (id, post_id, post_title, initiator_id, owner_id, created_at)
      SELECT ?, post.id, post.title, applicant.user_id, post.user_id, ?
      FROM mai_posts AS post JOIN mai_profiles AS applicant ON applicant.user_id = ?
      WHERE post.id = ? AND post.user_id <> applicant.user_id AND ${acceptsApplications}
        AND ${activeListingOwner} AND applicant.user_id NOT GLOB 'deleted:*'
      ON CONFLICT DO NOTHING
    `).bind(crypto.randomUUID(), now, actor, postId),
    db.prepare(`
      INSERT INTO mai_applications (id, post_id, conversation_id, applicant_id, owner_id, project_title, role, note, created_at)
      SELECT ?, post.id, conversation.id, applicant.user_id, post.user_id, post.title, ?, ?, ?
      FROM mai_posts AS post
      JOIN mai_profiles AS applicant ON applicant.user_id = ?
      JOIN mai_conversations AS conversation ON ${unorderedPair}
      WHERE post.id = ? AND post.user_id <> applicant.user_id AND ${acceptsApplications}
        AND ${activeConversation}
      ON CONFLICT(post_id, applicant_id) DO NOTHING
    `).bind(id, role, note, now, actor, postId),
    insertNotice(db, actor, id, 'application:created:' + id, message, now),
    db.prepare(`
      SELECT ${applicationFields} FROM mai_applications AS application
      ${applicationListing}
      WHERE application.post_id = ? AND application.applicant_id = ? AND ${activeApplication}
    `).bind(postId, actor),
    db.prepare(`SELECT 1 FROM mai_posts AS post
      WHERE post.id = ? AND post.type = 'seeks_members' AND post.user_id <> ? AND ${activeListingOwner}
        AND NOT (${acceptsApplications})`).bind(postId, actor),
  ]);

  const row = stored.results[0];
  if (!row && full.results.length) throw new ApiError(409, recruitmentClosed);
  if (!row) throw new ApiError(404, 'Объявление недоступно для откликов.');
  return applicationResponse(row, actor, row.id === id ? 201 : 200);
}

async function decideApplication(request, db, actor, id) {
  const {status} = await readJsonBody(request, undefined, true);
  if (!decisionStatuses.has(status)) throw new ApiError(400, 'Выберите решение по отклику.');

  const now = new Date().toISOString();
  const message = status === 'accepted'
    ? 'Отклик принят. Вас пригласили в команду.'
    : 'Отклик отклонён.';
  const [, , stored] = await db.batch([
    db.prepare(`
      UPDATE mai_applications AS application SET status = ?, decided_at = ?
      WHERE id = ? AND owner_id = ? AND status = 'pending'
        AND ${activeApplication}
        AND (? = 'declined' OR EXISTS (
          SELECT 1 FROM mai_posts AS post
          WHERE post.id = application.post_id AND post.user_id = application.owner_id AND ${acceptsApplications}
        ))
    `).bind(status, now, id, actor, status),
    insertNotice(db, actor, id, 'application:decision:' + id, message, now,
      'AND application.owner_id = ? AND application.status = ?', actor, status),
    db.prepare(`
      SELECT ${applicationFields} FROM mai_applications AS application
      ${applicationListing}
      WHERE application.id = ? AND application.owner_id = ? AND ${activeApplication}
    `).bind(id, actor),
  ]);

  const row = stored.results[0];
  if (!row) throw new ApiError(404, missingApplication);
  if (status === 'accepted' && row.status === 'pending' && row.recruitment_closed === 1) {
    throw new ApiError(409, recruitmentClosed);
  }
  if (row.status !== status) throw new ApiError(409, 'По этому отклику уже принято решение.');
  return applicationResponse(row, actor);
}

export async function handleApplications(request, env, identity) {
  const url = new URL(request.url);
  const method = request.method;

  try {
    const actor = requireActor(request, identity, url);
    const db = env.DB;
    if (url.pathname === '/api/applications') {
      if (method === 'POST') return await createApplication(request, db, actor);
      if (method === 'GET') return await getApplications(db, actor, readId(url.searchParams.get('conversationId')));
    }

    const id = url.pathname.match(/^\/api\/applications\/([\da-f-]{36})$/i)?.[1];
    if (id && method === 'PATCH') return await decideApplication(request, db, actor, readId(id));
    return json({error: 'Этот адрес не найден.'}, 404);
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    console.error('MAI Spark applications request failed', method, error?.name);
    return json({error: 'Не удалось обработать отклик. Попробуйте позже.'}, 500);
  }
}