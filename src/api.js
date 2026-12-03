import {descriptionLimit} from '../public/auth-requirements.js';
import {matchesRoleFilter} from '../public/role-search.js';
import {
  ApiError, descriptionField, getProfileValues, listField, readJsonBody, storedAvatarKey, stringField,
} from './profile-fields.js';
import {getAccountSession, normalizeAccountNickname} from './auth.js';
import {handleMessages} from './messages.js';
import {acceptedApplicationCount, handleApplications} from './applications.js';
import {handlePortfolio} from './portfolio.js';
import {
  cleanUpFailedAvatarWrite, discardUnreferencedAvatar, profileBodyMaxBytes, readAvatarImage, uploadAvatar,
} from './avatar-storage.js';

const publicProfileFields = 'public_id, nickname, avatar, description, roles_json, skills_json';
const profileFields = `${publicProfileFields},
  telegram, share_telegram`;
const assignMissingPublicIds = `UPDATE mai_profiles SET public_id = lower(hex(randomblob(16)))
  WHERE public_id IS NULL AND user_id NOT GLOB 'deleted:*'`;
const isPublishedProfile = `user_id NOT GLOB 'deleted:*' AND NOT EXISTS (
  SELECT 1 FROM mai_accounts WHERE id = mai_profiles.user_id AND activated_at IS NULL AND verified_at IS NULL
)`;

const postQuery = `
  SELECT post.id, post.user_id, post.type, post.goal, post.title,
    CASE WHEN post.type = 'seeks_team' THEN author.roles_json ELSE post.roles_json END AS roles_json,
    post.description, post.open_to_projects, post.created_at, post.updated_at, post.capacity,
    author.nickname, author.avatar, author.public_id AS author_public_id,
    ${acceptedApplicationCount} AS accepted_count,
    (SELECT COUNT(*) FROM mai_applications WHERE post_id = post.id AND status = 'pending') AS pending_count,
    (SELECT COUNT(*) FROM mai_applications WHERE post_id = post.id AND status = 'declined') AS declined_count,
    viewer_application.status AS application_status, viewer_application.id AS application_id,
    viewer_application.conversation_id AS application_conversation_id
  FROM mai_posts AS post
  JOIN mai_profiles AS author ON author.user_id = post.user_id AND author.user_id NOT GLOB 'deleted:*'
  LEFT JOIN mai_applications AS viewer_application
    ON viewer_application.post_id = post.id AND viewer_application.applicant_id = ?`;

const postTypes = new Set(['seeks_team', 'seeks_members']);
const encoder = new TextEncoder();

function json(value, status = 200) {
  return Response.json(value, {
    status,
    headers: {'Cache-Control': 'no-store'},
  });
}

function requireUser(request, userId) {
  if (!userId) {
    throw new ApiError(401, 'Войдите, чтобы продолжить.');
  }

  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new ApiError(403, 'Откройте MAI Spark, чтобы продолжить.');
  }
}

function publicProfile(row) {
  return {
    publicId: row.public_id,
    nickname: row.nickname,
    avatar: row.avatar,
    description: row.description,
    roles: JSON.parse(row.roles_json),
    skills: JSON.parse(row.skills_json),
  };
}

function serializePost(row, userId) {
  const capacity = row.type === 'seeks_members' ? row.capacity : null;
  const remainingSlots = capacity === null ? null : Math.max(0, capacity - row.accepted_count);
  return {
    id: row.id,
    type: row.type,
    openToProjects: row.open_to_projects === 1,
    goal: row.goal,
    title: row.title,
    roles: JSON.parse(row.roles_json),
    description: row.description,
    capacity,
    acceptedCount: row.accepted_count,
    pendingCount: row.pending_count,
    declinedCount: row.declined_count,
    remainingSlots,
    recruitmentClosed: remainingSlots === 0,
    applicationStatus: row.application_status,
    applicationId: row.application_id,
    applicationConversationId: row.application_conversation_id,
    author: {
      nickname: row.nickname,
      avatar: row.avatar,
      publicId: row.author_public_id,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    owned: row.user_id === userId,
  };
}

async function resolveIdentity(request, env) {
  const account = await getAccountSession(request, env);
  if (account && !account.userId.startsWith('deleted:')) return {...account, method: 'email'};

  const legacyId = request.headers.get('oai-authenticated-user-id');
  if (!legacyId || legacyId.startsWith('deleted:')) return null;
  const profile = await env.DB.prepare(`
    SELECT ${profileFields}
    FROM mai_profiles
    WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM mai_accounts WHERE id = mai_profiles.user_id)
  `)
    .bind(legacyId).first();
  return profile ? {userId: legacyId, profile, method: 'legacy'} : null;
}

function ownProfile(row, identity) {
  const profile = {...publicProfile(row), telegram: row.telegram, shareTelegram: row.share_telegram === 1};
  if (identity.method === 'email') {
    profile.email = identity.email;
    profile.birthDate = identity.birthDate;
  }
  return profile;
}

function selectOwnProfile(db, userId) {
  return db.prepare(`SELECT ${profileFields} FROM mai_profiles WHERE user_id = ?`).bind(userId);
}

function assignPublicId(db, userId) {
  return db.prepare(`${assignMissingPublicIds} AND user_id = ?`).bind(userId);
}

async function getProfile(db, identity) {
  if (!identity) return json({profile: null, authenticated: false});

  const selection = selectOwnProfile(db, identity.userId);
  let row = identity.profile ?? await selection.first();
  if (row && !row.public_id) {
    const [, current] = await db.batch([assignPublicId(db, identity.userId), selection]);
    row = current.results[0];
  }
  const scope = await crypto.subtle.digest('SHA-256', encoder.encode('mai-spark:drafts:v1\0' + identity.userId));
  return json({
    profile: row ? ownProfile(row, identity) : null,
    authenticated: true,
    authMethod: identity.method,
    sessionScope: Array.from(new Uint8Array(scope, 0, 16), byte => byte.toString(16).padStart(2, '0')).join(''),
  });
}

async function getPublicProfile(db, id) {
  const row = await db.prepare(`
    SELECT ${publicProfileFields}, CASE WHEN share_telegram = 1 THEN telegram ELSE '' END AS visible_telegram
    FROM mai_profiles WHERE public_id = ? AND ${isPublishedProfile}
  `).bind(id).first();
  if (!row) throw new ApiError(404, 'Профиль не найден.');
  return json({profile: {...publicProfile(row), telegram: row.visible_telegram}});
}

async function searchProfiles(db, query) {
  const nickname = (query.get('nickname') || '').trim().replace(/^@/, '');
  const role = (query.get('role') || '').trim();
  const after = query.get('after') || '';
  if (nickname.length > 32 || role.length > 72 || (after && !/^[a-f\d]{32}$/.test(after))) {
    throw new ApiError(400, 'Проверьте параметры поиска.');
  }

  const needle = normalizeAccountNickname(nickname).replaceAll('ё', 'е');
  const pageSize = 24;
  const scanSize = needle || role ? 120 : pageSize;
  const {results} = await db.prepare(`
    SELECT ${publicProfileFields} FROM mai_profiles
    WHERE public_id > ? AND ${isPublishedProfile}
    ORDER BY public_id LIMIT ?
  `).bind(after, scanSize + 1).all();

  const profiles = [];
  let checked = 0;
  for (const row of results.slice(0, scanSize)) {
    checked += 1;
    if (needle && !normalizeAccountNickname(row.nickname).replaceAll('ё', 'е').includes(needle)) continue;
    const profile = publicProfile(row);
    if (matchesRoleFilter(profile.roles, role)) profiles.push(profile);
    if (profiles.length === pageSize) break;
  }
  return json({profiles, nextAfter: results.length > checked ? results[checked - 1].public_id : null});
}

async function saveProfile(request, env, identity) {
  const userId = identity?.userId;
  requireUser(request, userId);
  const db = env.DB;
  const values = await readJsonBody(request, profileBodyMaxBytes);
  const image = readAvatarImage(values.avatarImage);
  const current = identity.profile ?? await db.prepare('SELECT avatar, description FROM mai_profiles WHERE user_id = ?')
    .bind(userId).first();
  const {nickname, avatar, description, roles, skills, telegram, shareTelegram} = getProfileValues(
    image ? {...values, avatar: ''} : values, request.url, current,
  );

  const uploadedAvatar = await uploadAvatar(env, image);
  const nextAvatar = uploadedAvatar ?? avatar;
  const retainedUpload = storedAvatarKey(avatar) ? avatar : '';
  const retainedDescription = description.length > descriptionLimit ? description : '';
  const statements = [
    db.prepare('SELECT avatar FROM mai_profiles WHERE user_id = ?').bind(userId),
    db.prepare(`
      UPDATE mai_profiles
      SET nickname = ?, avatar = ?, description = ?, roles_json = ?, skills_json = ?, telegram = ?, share_telegram = ?,
        public_id = COALESCE(public_id, lower(hex(randomblob(16))))
      WHERE user_id = ? AND (? = '' OR avatar = ?) AND (? = '' OR description = ?)
      RETURNING ${profileFields}
    `).bind(nickname, nextAvatar, description, JSON.stringify(roles), JSON.stringify(skills), telegram,
      Number(shareTelegram), userId, retainedUpload, retainedUpload, retainedDescription, retainedDescription),
  ];
  if (identity.method === 'email') {
    const nicknameKey = normalizeAccountNickname(nickname);
    // A stale avatar or description blocks the profile update and the corresponding login change.
    statements.push(db.prepare(`
      UPDATE mai_accounts
      SET nickname_key = ?
      WHERE id = ? AND nickname_key <> ? AND EXISTS (
        SELECT 1 FROM mai_profiles WHERE user_id = mai_accounts.id AND nickname = ? AND avatar = ? AND description = ?
      )
    `).bind(nicknameKey, userId, nicknameKey, nickname, nextAvatar, description));
  }
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    await cleanUpFailedAvatarWrite(env, uploadedAvatar, error);
    const reason = (error?.message || '') + ' ' + (error?.cause?.message || '');
    if (/UNIQUE constraint failed:\s*mai_accounts\.nickname_key/i.test(reason)) {
      throw new ApiError(409, 'Этот ник уже используется. Выберите другой.');
    }
    throw error;
  }

  const [previous, updated] = results;
  const row = updated.results[0];
  if (!row) {
    await discardUnreferencedAvatar(env, uploadedAvatar);
    throw new ApiError(409, 'Профиль уже изменился. Обновите страницу и попробуйте ещё раз.');
  }

  const previousAvatar = previous.results[0]?.avatar;
  if (previousAvatar !== nextAvatar) await discardUnreferencedAvatar(env, previousAvatar);
  return json({profile: ownProfile(row, identity), authenticated: true, authMethod: identity.method});
}

async function listPosts(db, userId) {
  const selection = db.prepare(`${postQuery} ORDER BY post.created_at DESC, post.id DESC`).bind(userId ?? null);
  let {results} = await selection.all();
  if (results.some(row => !row.author_public_id)) {
    const [, current] = await db.batch([
      db.prepare(`${assignMissingPublicIds} AND user_id IN (SELECT user_id FROM mai_posts)`),
      selection,
    ]);
    results = current.results;
  }
  return json({posts: results.map(row => serializePost(row, userId))});
}

function recruitmentCapacity(values) {
  if (values.type !== 'seeks_members') return null;
  const capacity = values.capacity === undefined ? 1 : values.capacity;
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
    throw new ApiError(400, 'Укажите число мест от 1 до 100.');
  }
  return capacity;
}

async function savePost(request, db, userId, postId) {
  requireUser(request, userId);
  const values = await readJsonBody(request);
  if (!postTypes.has(values.type)) {
    throw new ApiError(400, 'Выберите тип объявления.');
  }
  const openToProjects = values.openToProjects === undefined ? false : values.openToProjects;
  if (typeof openToProjects !== 'boolean') {
    throw new ApiError(400, 'Проверьте настройку открытого поиска проектов.');
  }
  if (openToProjects && values.type !== 'seeks_team') {
    throw new ApiError(400, 'Открытый поиск проектов доступен только при поиске команды.');
  }
  const capacity = recruitmentCapacity(values);
  const keepCapacity = values.type === 'seeks_members' && values.capacity === undefined;

  const goal = openToProjects ? '' : stringField(values.goal, 'Цель', 180, 2);
  const title = openToProjects ? '' : stringField(values.title, 'Название проекта', 100, 2);
  const roles = values.type === 'seeks_members'
    ? JSON.stringify(listField(values.roles, 'Роли', 8, 72, true))
    : null;
  const previous = postId && typeof values.description === 'string' && values.description.trim().length > descriptionLimit
    ? await db.prepare('SELECT description FROM mai_posts WHERE id = ? AND user_id = ?').bind(postId, userId).first()
    : null;
  const description = descriptionField(values.description, 'Дополнительная информация', previous?.description);
  const retainedDescription = description.length > descriptionLimit ? description : '';
  const now = new Date().toISOString();
  const id = postId || crypto.randomUUID();

  const change = postId
    ? db.prepare(`
        WITH slots AS (
          SELECT post.id, CASE WHEN ? = 1 AND post.type = 'seeks_members' THEN post.capacity ELSE ? END AS capacity,
            ${acceptedApplicationCount} AS accepted_count
          FROM mai_posts AS post WHERE post.id = ? AND post.user_id = ?
        )
        UPDATE mai_posts
        SET type = ?, goal = ?, title = ?,
          roles_json = COALESCE(?, (SELECT roles_json FROM mai_profiles WHERE user_id = mai_posts.user_id)),
          description = ?, open_to_projects = ?, updated_at = ?, capacity = slots.capacity
        FROM slots WHERE mai_posts.id = slots.id AND (? = '' OR mai_posts.description = ?)
          AND (slots.capacity IS NULL OR slots.accepted_count <= slots.capacity)`)
      .bind(Number(keepCapacity), capacity, id, userId, values.type, goal, title, roles, description, Number(openToProjects), now,
        retainedDescription, retainedDescription)
    : db.prepare(`INSERT INTO mai_posts
        (id, user_id, type, goal, title, roles_json, description, open_to_projects, created_at, updated_at, capacity)
        SELECT ?, user_id, ?, ?, ?, COALESCE(?, roles_json), ?, ?, ?, ?, ? FROM mai_profiles WHERE user_id = ?`)
      .bind(id, values.type, goal, title, roles, description, Number(openToProjects), now, now, capacity, userId);

  const read = db.prepare(`${postQuery} WHERE post.id = ? AND post.user_id = ?`).bind(userId, id, userId);
  const [, update, result] = await db.batch([assignPublicId(db, userId), change, read]);
  if (update.meta.changes === 0) {
    const current = result.results[0];
    if (current) {
      const nextCapacity = keepCapacity && current.type === 'seeks_members' ? current.capacity : capacity;
      if (nextCapacity !== null && nextCapacity < current.accepted_count) {
        throw new ApiError(409, 'Число мест не может быть меньше числа принятых участников.');
      }
      throw new ApiError(409, 'Объявление уже изменилось. Обновите страницу и попробуйте ещё раз.');
    }
    if (postId) throw new ApiError(404, 'Объявление не найдено.');
    throw new ApiError(409, 'Заполните анкету перед публикацией.');
  }

  return json({post: serializePost(result.results[0], userId)}, postId ? 200 : 201);
}

async function deletePost(request, db, userId, postId) {
  requireUser(request, userId);
  const {meta} = await db.prepare('DELETE FROM mai_posts WHERE id = ? AND user_id = ?')
    .bind(postId, userId).run();
  if (meta.changes === 0) throw new ApiError(404, 'Объявление не найдено.');
  return json({ok: true});
}

export async function handleApi(request, env) {
  const {pathname: path, searchParams} = new URL(request.url);
  const method = request.method;

  try {
    const publicId = path.match(/^\/api\/profiles\/([a-f\d]{32})$/)?.[1];
    if (method === 'GET' && publicId) return await getPublicProfile(env.DB, publicId);
    if (method === 'GET' && path === '/api/profiles') return await searchProfiles(env.DB, searchParams);

    const identity = await resolveIdentity(request, env);
    const userId = identity?.userId;
    if (path === '/api/messages' || path.startsWith('/api/messages/')) {
      return await handleMessages(request, env, identity);
    }
    if (path === '/api/applications' || path.startsWith('/api/applications/')) {
      return await handleApplications(request, env, identity);
    }
    if (path === '/api/portfolio' || path.startsWith('/api/portfolio/')) {
      return await handlePortfolio(request, env, identity);
    }
    if (path === '/api/profile') {
      if (method === 'GET') return await getProfile(env.DB, identity);
      if (method === 'PUT') return await saveProfile(request, env, identity);
    }

    if (path === '/api/posts') {
      if (method === 'GET') return await listPosts(env.DB, userId);
      if (method === 'POST') return await savePost(request, env.DB, userId);
    }

    const postId = path.match(/^\/api\/posts\/([a-f\d-]{36})$/i)?.[1];
    if (postId) {
      if (method === 'PUT' || method === 'PATCH') return await savePost(request, env.DB, userId, postId);
      if (method === 'DELETE') return await deletePost(request, env.DB, userId, postId);
    }

    return json({error: 'Этот адрес не найден.'}, 404);
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);

    console.error('MAI Spark API request failed', method, path, error?.name);
    return json({error: 'Сервис временно недоступен. Попробуйте чуть позже.'}, 500);
  }
}
