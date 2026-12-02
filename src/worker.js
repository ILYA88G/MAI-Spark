import {handleRequestApi} from './router.js';
import {serveAvatar} from './avatar-storage.js';
import {assets} from 'site-assets';

const contentTypes = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  woff2: 'font/woff2',
};

export default {
  async fetch(request, env) {
    const {pathname} = new URL(request.url);
    if (pathname.startsWith('/api/')) return handleRequestApi(request, env);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', {status: 405, headers: {Allow: 'GET, HEAD'}});
    }
    if (pathname.startsWith('/avatars/')) return serveAvatar(request, env);
    const path = pathname === '/' ? '/index.html' : pathname;
    if (!Object.hasOwn(assets, path)) return new Response('Страница не найдена', {status: 404});
    const isDocument = path.endsWith('.html');
    const isCode = /\.(?:html|js|css)$/.test(path);
    const headers = {
      'Content-Type': contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream',
      'Cache-Control': isCode ? 'no-cache' : 'public, max-age=3600',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    };
    if (isDocument) {
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' https: data: blob:; media-src 'self' blob:; " +
        "object-src 'none'; base-uri 'none'; form-action 'self'";
    }
    const content = request.method === 'HEAD'
      ? null
      : Uint8Array.from(atob(assets[path]), c => c.charCodeAt(0));
    return new Response(content, {headers});
  },
};