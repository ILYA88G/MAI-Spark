import {createServer} from 'node:http';
import {join, resolve} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {createFileBucket} from './self-host-bucket.mjs';
import {openSelfHostDatabase} from './self-host-database.mjs';

const requestLimit = 20 * 1024 * 1024 + 64 * 1024;
const requestMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const requestHeaders = [
  'content-length', 'content-type', 'cookie', 'origin', 'sec-fetch-site', 'range', 'if-range', 'if-none-match',
];

function configuration(env) {
  const configuredOrigin = env.MAI_PUBLIC_ORIGIN?.trim() ?? '';
  let publicUrl;
  try {
    if (/^https:\/\/[^\s/?#\\]+\/?$/.test(configuredOrigin)) publicUrl = new URL(configuredOrigin);
  } catch {
    // Report the same configuration error for every malformed origin.
  }
  if (!publicUrl || publicUrl.username || publicUrl.password) {
    throw new Error('Set MAI_PUBLIC_ORIGIN to the public HTTPS origin, without a path.');
  }

  const secret = env.MAI_AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('Set MAI_AUTH_SECRET to a persistent random secret of at least 32 bytes.');
  }
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer from 1 to 65535.');
  }

  return {
    publicUrl, secret, port,
    host: env.HOST || '127.0.0.1',
    dataDirectory: resolve(env.MAI_DATA_DIR || '.mai-spark-data'),
  };
}

function reject(outgoing, status, message) {
  outgoing.writeHead(status, {'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8'});
  outgoing.end(JSON.stringify({error: message}));
}

function requestBody(incoming) {
  const iterator = incoming.iterator({destroyOnReturn: false});
  let length = 0;
  const body = {tooLarge: false};
  const stop = () => { void iterator.return().catch(() => undefined); };
  body.stream = new ReadableStream({
    async pull(controller) {
      const {value, done} = await iterator.next();
      if (done) {
        controller.close();
        return;
      }
      length += value.byteLength;
      if (length > requestLimit) {
        body.tooLarge = true;
        controller.error(new RangeError('Request body is too large.'));
        stop();
        return;
      }
      controller.enqueue(value);
    },
    cancel: stop,
  }, {highWaterMark: 0});
  return body;
}

async function writeResponse(incoming, outgoing, response) {
  const headers = Object.fromEntries(response.headers);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  outgoing.writeHead(response.status, headers);
  if (!response.body || incoming.method === 'HEAD') {
    await response.body?.cancel();
    outgoing.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body), outgoing);
}

async function handle(incoming, outgoing, worker, env, publicUrl) {
  // The trusted HTTPS proxy must send the configured public host as Host.
  if (incoming.headers.host?.toLowerCase() !== publicUrl.host) {
    return reject(outgoing, 421, 'Адрес MAI Spark не совпадает с настройками сервера.');
  }
  const target = incoming.url;
  if (!target?.startsWith('/') || target.startsWith('//') || /[\\#]/.test(target)) {
    return reject(outgoing, 400, 'Не удалось прочитать адрес запроса.');
  }
  if (!requestMethods.has(incoming.method)) {
    return reject(outgoing, 405, 'Метод запроса не поддерживается.');
  }
  if (Number(incoming.headers['content-length']) > requestLimit) {
    outgoing.shouldKeepAlive = false;
    return reject(outgoing, 413, 'Данные запроса слишком велики.');
  }

  // Forward only the headers the application uses. Sites identity and proxy headers never reach the Worker.
  const headers = new Headers();
  for (const name of requestHeaders) {
    const value = incoming.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  const hasBody = Boolean(incoming.headers['transfer-encoding'] || Number(incoming.headers['content-length']));
  const body = hasBody && incoming.method !== 'GET' && incoming.method !== 'HEAD' ? requestBody(incoming) : null;
  const controller = new AbortController();
  outgoing.once('close', () => {
    if (!outgoing.writableFinished) controller.abort();
  });
  const request = new Request(publicUrl.origin + target, {
    method: incoming.method, headers, signal: controller.signal,
    ...(body ? {body: body.stream, duplex: 'half'} : {}),
  });
  const response = await worker.fetch(request, env);
  if (hasBody && !incoming.readableEnded) outgoing.shouldKeepAlive = false;
  if (body?.tooLarge) {
    await response.body?.cancel();
    return reject(outgoing, 413, 'Данные запроса слишком велики.');
  }
  await writeResponse(incoming, outgoing, response);
}

async function main() {
  const config = configuration(process.env);
  const bundle = new URL('../dist/server/index.js', import.meta.url);
  const migrations = fileURLToPath(new URL('../dist/.openai/drizzle/', import.meta.url));
  let worker;
  try {
    ({default: worker} = await import(bundle.href));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== bundle.href) throw error;
    throw new Error('Build MAI Spark with npm run build before starting the server.');
  }

  process.umask(0o077);
  const BUCKET = await createFileBucket(join(config.dataDirectory, 'objects'));
  const {DB, close} = await openSelfHostDatabase(join(config.dataDirectory, 'mai-spark.sqlite'), migrations);
  const env = {DB, BUCKET, MAI_AUTH_SECRET: config.secret};
  const server = createServer({headersTimeout: 15_000, requestTimeout: 90_000, maxHeaderSize: 16_384}, (incoming, outgoing) => {
    handle(incoming, outgoing, worker, env, config.publicUrl).catch(error => {
      if (outgoing.destroyed) return;
      console.error('MAI Spark HTTP request failed', error?.name);
      if (outgoing.headersSent) outgoing.destroy();
      else reject(outgoing, 500, 'Сервис временно недоступен. Попробуйте чуть позже.');
    });
  });
  server.setTimeout(60_000);

  try {
    await new Promise((start, fail) => {
      server.once('error', fail);
      server.listen(config.port, config.host, () => {
        server.off('error', fail);
        start();
      });
    });
  } catch (error) {
    close();
    throw error;
  }
  const stop = () => server.close(close);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`MAI Spark listening on ${config.host}:${config.port} for ${config.publicUrl.origin}`);
}

main().catch(error => {
  console.error('MAI Spark could not start:', error.message);
  process.exitCode = 1;
});