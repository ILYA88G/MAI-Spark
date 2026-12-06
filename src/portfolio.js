import {moscowToday} from '../public/auth-requirements.js';
import {ApiError, readJsonBody, stringField} from './profile-fields.js';

const categories = new Set(['hackathon', 'project', 'case', 'other']);
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const entryFields = 'id, title, category, role, event_date, description';
const moscowDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Moscow'});
const missingEntry = 'Запись портфолио не найдена.';

function json(value, status = 200) {
  return Response.json(value, {
    status,
    headers: {'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin'},
  });
}

function requireActor(request, identity, url) {
  if (!identity?.userId) throw new ApiError(401, 'Войдите, чтобы пользоваться портфолио.');

  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' &&
      ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site')) {
    throw new ApiError(403, 'Откройте MAI Spark, чтобы продолжить.');
  }
  return identity.userId;
}

function entryValue(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    role: row.role,
    date: row.event_date,
    description: row.description,
  };
}

async function getPortfolio(db, actor) {
  const [counts, announcements, participation, entries] = await db.batch([
    db.prepare(`
      SELECT COUNT(*) AS applications,
        COUNT(CASE WHEN status = 'accepted' THEN 1 END) AS accepted,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
        COUNT(CASE WHEN status = 'declined' THEN 1 END) AS declined
      FROM mai_applications WHERE applicant_id = ?
    `).bind(actor),
    db.prepare('SELECT COUNT(*) AS announcements FROM mai_posts WHERE user_id = ?').bind(actor),
    db.prepare(`
      SELECT id, project_title, role, decided_at
      FROM mai_applications WHERE applicant_id = ? AND status = 'accepted'
      ORDER BY decided_at DESC, id DESC
    `).bind(actor),
    db.prepare(`
      SELECT ${entryFields} FROM mai_portfolio_entries WHERE user_id = ?
      ORDER BY event_date DESC, created_at DESC, id DESC
    `).bind(actor),
  ]);

  return json({
    stats: {...counts.results[0], ...announcements.results[0]},
    participation: participation.results.map(row => ({
      id: row.id,
      title: row.project_title,
      role: row.role,
      date: moscowDate.format(new Date(row.decided_at)),
    })),
    entries: entries.results.map(entryValue),
  });
}

function eventDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    throw new ApiError(400, 'Укажите дату участия.');
  }
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value > moscowToday()) {
    throw new ApiError(400, 'Укажите действительную дату участия, которая уже наступила.');
  }
  return value;
}

async function saveEntry(request, db, actor, id) {
  const values = await readJsonBody(request, undefined, true);
  if (!categories.has(values.category)) throw new ApiError(400, 'Выберите тип участия.');

  const title = stringField(values.title, 'Название', 100, 1);
  const role = stringField(values.role, 'Роль', 72, 1);
  const date = eventDate(values.date);
  const description = stringField(values.description, 'Описание участия', 500);
  const now = new Date().toISOString();
  const fields = [title, values.category, role, date, description];

  const statement = id
    ? db.prepare(`
        UPDATE mai_portfolio_entries
        SET title = ?, category = ?, role = ?, event_date = ?, description = ?, updated_at = ?
        WHERE id = ? AND user_id = ? RETURNING ${entryFields}
      `).bind(...fields, now, id, actor)
    : db.prepare(`
        INSERT INTO mai_portfolio_entries (id, user_id, title, category, role, event_date, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${entryFields}
      `).bind(crypto.randomUUID(), actor, ...fields, now, now);

  const row = await statement.first();
  if (!row) throw new ApiError(404, missingEntry);
  return json({entry: entryValue(row)}, id ? 200 : 201);
}

async function deleteEntry(db, actor, id) {
  const {meta} = await db.prepare('DELETE FROM mai_portfolio_entries WHERE id = ? AND user_id = ?').bind(id, actor).run();
  if (meta.changes !== 1) throw new ApiError(404, missingEntry);
  return json({ok: true});
}

export async function handlePortfolio(request, env, identity) {
  const url = new URL(request.url);
  const method = request.method;

  try {
    const actor = requireActor(request, identity, url);
    const db = env.DB;
    if (url.pathname === '/api/portfolio') {
      if (method === 'GET') return await getPortfolio(db, actor);
      if (method === 'POST') return await saveEntry(request, db, actor);
    }

    const id = url.pathname.match(/^\/api\/portfolio\/([\da-f-]{36})$/i)?.[1];
    if (id && uuidPattern.test(id)) {
      const entryId = id.toLowerCase();
      if (method === 'PUT') return await saveEntry(request, db, actor, entryId);
      if (method === 'DELETE') return await deleteEntry(db, actor, entryId);
    }
    return json({error: 'Этот адрес не найден.'}, 404);
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    console.error('MAI Spark portfolio request failed', method, error?.name);
    return json({error: 'Не удалось обработать портфолио. Попробуйте позже.'}, 500);
  }
}