import {createServer} from 'node:http';
import {createHash, randomBytes} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {extname, resolve, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {serveAvatar} from '../src/avatar-storage.js';
import {handleRequestApi} from '../src/router.js';

const database = new DatabaseSync(':memory:');
for (const file of (await readdir('drizzle')).filter(name => name.endsWith('.sql')).sort()) {
  database.exec(await readFile('drizzle/' + file, 'utf8'));
}

function prepare(sql, args = []) {
  const statement = database.prepare(sql);
  const all = () => ({results: statement.all(...args)});
  const run = () => {
    const result = statement.run(...args);
    return {success: true, meta: {changes: result.changes}};
  };
  return {
    bind: (...values) => prepare(sql, values),
    first: () => statement.get(...args) ?? null,
    all,
    run,
    execute: () => statement.columns().length ? all() : run(),
  };
}

const DB = {
  prepare,
  batch(statements) {
    database.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.execute());
      database.exec('COMMIT');
      return results;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  },
};
const storedObjects = new Map();
const BUCKET = {
  async put(key, value, options = {}) {
    const body = Buffer.from(value instanceof Blob ? await value.arrayBuffer() : value);
    if (options.onlyIf && storedObjects.has(key)) return null;
    const object = {
      body,
      size: body.byteLength,
      httpMetadata: options.httpMetadata,
      httpEtag: '"' + createHash('sha256').update(body).digest('hex') + '"',
    };
    storedObjects.set(key, object);
    return object;
  },
  async get(key, options = {}) {
    const object = storedObjects.get(key);
    if (!object) return null;
    const {range} = options;
    const body = range ? object.body.subarray(range.offset, range.offset + range.length) : object.body;
    return {...object, body: new Response(body).body};
  },
  async head(key) {
    const object = storedObjects.get(key);
    if (!object) return null;
    const {size, httpMetadata, httpEtag} = object;
    return {size, httpMetadata, httpEtag};
  },
  async delete(key) {
    storedObjects.delete(key);
  },
};
const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);
const webRoot = resolve('public');
const portArg = process.argv.indexOf('--port');
const port = Number(process.env.PORT || (portArg === -1 ? 3000 : process.argv[portArg + 1]));
const authSecret = process.env.MAI_AUTH_SECRET || randomBytes(32).toString('base64url');

const server = createServer(async (incoming, outgoing) => {
  const origin = 'http://' + incoming.headers.host;
  const url = new URL(incoming.url, origin);
  try {
    if (url.pathname === '/signin-with-chatgpt') {
      const requested = url.searchParams.get('return_to') || '/';
      const destination = new URL(requested, origin);
      const returnTo = destination.origin === origin ? destination.pathname + destination.search + destination.hash : '/';
      outgoing.writeHead(303, {Location: returnTo, 'Set-Cookie': 'mai_dev_user=1; Path=/; HttpOnly; SameSite=Lax'});
      outgoing.end();
      return;
    }
    const api = url.pathname.startsWith('/api/');
    if (api || url.pathname.startsWith('/avatars/')) {
      const headers = new Headers(incoming.headers);
      headers.delete('oai-authenticated-user-id');
      headers.delete('oai-authenticated-user-email');
      if (/(?:^|;\s*)mai_dev_user=1(?:;|$)/.test(headers.get('cookie') ?? '')) {
        headers.set('oai-authenticated-user-id', 'preview-user');
      }
      const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : Readable.toWeb(incoming);
      const request = new Request(url, {
        method: incoming.method, headers, body, duplex: 'half',
      });
      const env = {DB, BUCKET, MAI_AUTH_SECRET: authSecret};
      const response = api ? await handleRequestApi(request, env) : await serveAvatar(request, env);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = resolve(webRoot, '.' + pathname);
    if (!file.startsWith(webRoot + sep)) {
      outgoing.writeHead(404).end();
      return;
    }
    const body = await readFile(file);
    outgoing.writeHead(200, {'Content-Type': types.get(extname(file)) ?? 'application/octet-stream'});
    outgoing.end(body);
  } catch (error) {
    const status = error.code === 'ENOENT' || error.code === 'EISDIR' ? 404 : 500;
    outgoing.writeHead(status).end();
    if (status === 500) console.error(error);
  }
});
server.listen(port, '0.0.0.0', () => console.log('MAI Spark preview listening on port ' + port));