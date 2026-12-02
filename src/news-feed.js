import seed from './feed-seed.json' with {type: 'json'};

const moscowDay = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Moscow'});

function json(value, status = 200) {
  return Response.json(value, {status, headers: {'Cache-Control': 'no-store'}});
}

export function handleFeed(request, path) {
  if (path !== '/api/feed' || request.method !== 'GET') {
    return json({error: 'Запрос к ленте не найден.'}, 404);
  }

  const today = moscowDay.format(new Date());
  const items = seed
    .map(item => ({...item, expired: Boolean(item.deadline && item.deadline < today)}))
    .sort((a, b) => Number(a.expired) - Number(b.expired));
  return json({items});
}