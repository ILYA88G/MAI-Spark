import {handleApi} from './api.js';
import {handleAuth} from './auth.js';
import {handleFeed} from './news-feed.js';

export function handleRequestApi(request, env) {
  const {pathname} = new URL(request.url);
  if (pathname === '/api/feed' || pathname.startsWith('/api/feed/')) return handleFeed(request, pathname);
  return pathname.startsWith('/api/auth/') ? handleAuth(request, env) : handleApi(request, env);
}