import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {link, lstat, mkdir, open, rename, unlink} from 'node:fs/promises';
import {join, parse, resolve, sep} from 'node:path';
import {Readable} from 'node:stream';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const avatarKey = new RegExp(`^avatars/(${uuid})\\.(jpg|webp)$`);
const mediaKey = new RegExp(`^chat-media/(${uuid})$`);
const magic = Buffer.from('MAIR2v1\n');
const sizeOffset = magic.length + 1;
const hashOffset = sizeOffset + 4;
const headerSize = hashOffset + 32;
// The content type byte is part of the on-disk format. Keep this order stable.
const contentTypes = ['image/jpeg', 'image/webp', 'image/png', 'image/gif', 'video/mp4', 'video/webm'];
const noFollow = constants.O_NOFOLLOW ?? 0;
const readFlags = constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0);
const directoryFlags = readFlags | (constants.O_DIRECTORY ?? 0);
const linux = process.platform === 'linux';

function descriptorPath(directory) {
  return '/proc/self/fd/' + directory.fd;
}

function objectName(key) {
  const avatar = typeof key === 'string' && avatarKey.exec(key);
  if (avatar) {
    const [, id, extension] = avatar;
    return {
      filename: `avatars-${id}.${extension}`,
      avatarType: extension === 'jpg' ? 'image/jpeg' : 'image/webp',
    };
  }
  const media = typeof key === 'string' && mediaKey.exec(key);
  if (media) return {filename: `chat-media-${media[1]}`};
  throw new TypeError('Invalid bucket key');
}

function objectLimit(object, type) {
  if (object.avatarType) return type === object.avatarType ? 200 * 1024 : 0;
  if (!contentTypes.includes(type)) return 0;
  return (type.startsWith('video/') ? 20 : 8) * 1024 * 1024;
}

async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function ensureDirectory(directory) {
  const root = parse(directory).root;
  let path = root;
  let anchor = linux ? await open(root, directoryFlags) : null;
  try {
    for (const piece of directory.slice(root.length).split(sep).filter(Boolean)) {
      const next = join(anchor ? descriptorPath(anchor) : path, piece);
      if (!await statIfPresent(next)) {
        try {
          await mkdir(next, {mode: 0o700});
          await anchor?.sync();
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      }
      if (!(await lstat(next)).isDirectory()) throw new Error('Invalid bucket directory');
      if (anchor) {
        const previous = anchor;
        anchor = await open(next, directoryFlags);
        await previous.close();
      }
      path = join(path, piece);
    }
    return anchor ? await anchor.stat() : await lstat(path);
  } finally {
    await anchor?.close();
  }
}

function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino;
}

async function regularFile(path) {
  const file = await statIfPresent(path);
  if (file && !file.isFile()) throw new Error('Invalid bucket object path');
  return file;
}

function metadata(size, type, digest) {
  return {size, httpMetadata: {contentType: type}, httpEtag: '"' + digest.toString('hex') + '"'};
}

async function readHeader(file, object, info) {
  const header = Buffer.alloc(headerSize);
  let offset = 0;
  while (offset < header.length) {
    const {bytesRead} = await file.read(header, offset, header.length - offset, offset);
    if (bytesRead === 0) throw new Error('Incomplete bucket object');
    offset += bytesRead;
  }
  const size = header.readUInt32BE(sizeOffset);
  const type = contentTypes[header[magic.length]];
  if (!header.subarray(0, magic.length).equals(magic) || size === 0 || size > objectLimit(object, type) ||
      info.size !== headerSize + size) {
    throw new Error('Invalid bucket object');
  }
  return metadata(size, type, header.subarray(hashOffset));
}

function objectRange(range, size) {
  if (!range) return {offset: 0, length: size};
  const {offset = 0, length = size - offset} = range;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
      offset < 0 || length < 1 || length > size - offset) {
    throw new RangeError('Invalid bucket range');
  }
  return {offset, length};
}

async function readObject(path, object, range, includeBody) {
  if (!await regularFile(path)) return null;
  let file;
  try {
    file = await open(path, readFlags);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let streaming = false;
  try {
    const info = await file.stat();
    const latest = noFollow ? null : await regularFile(path);
    if (!info.isFile() || (!noFollow && (!latest || !sameFile(info, latest)))) {
      throw new Error('Invalid bucket object path');
    }
    const description = await readHeader(file, object, info);
    if (!includeBody) return description;

    const {offset, length} = objectRange(range, description.size);
    const start = headerSize + offset;
    const body = Readable.toWeb(file.createReadStream({start, end: start + length - 1}), {
      strategy: {highWaterMark: 1},
    });
    streaming = true;
    return {...description, body};
  } finally {
    if (!streaming) await file.close();
  }
}

async function* byteChunks(value) {
  if (value instanceof Blob) yield* value.stream();
  else if (value instanceof ReadableStream) yield* value;
  else if (value instanceof ArrayBuffer) yield new Uint8Array(value);
  else if (ArrayBuffer.isView(value)) yield new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  else throw new TypeError('Invalid bucket upload body');
}

async function writeBytes(file, bytes, position) {
  let written = 0;
  while (written < bytes.byteLength) {
    const {bytesWritten} = await file.write(bytes, written, bytes.byteLength - written, position + written);
    if (bytesWritten === 0) throw new Error('Incomplete bucket write');
    written += bytesWritten;
  }
}

async function writeObject(file, value, type, limit) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const bytes of byteChunks(value)) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Invalid bucket upload chunk');
    if (bytes.byteLength > limit - size) throw new RangeError('Bucket object exceeds its size limit');
    hash.update(bytes);
    await writeBytes(file, bytes, headerSize + size);
    size += bytes.byteLength;
  }
  if (size === 0) throw new RangeError('Bucket object is empty');

  const digest = hash.digest();
  const header = Buffer.alloc(headerSize);
  magic.copy(header);
  header[magic.length] = contentTypes.indexOf(type);
  header.writeUInt32BE(size, sizeOffset);
  digest.copy(header, hashOffset);
  await writeBytes(file, header, 0);
  await file.sync();
  return metadata(size, type, digest);
}

async function unlinkIfPresent(path) {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function publishObject(directory, path, value, options, object, syncDirectory) {
  const type = options.httpMetadata?.contentType ?? object.avatarType;
  const limit = objectLimit(object, type);
  if (!limit) throw new TypeError('Invalid bucket content type');
  const condition = options.onlyIf;
  const absentOnly = condition instanceof Headers && condition.get('If-None-Match') === '*' &&
    [...condition.keys()].length === 1;
  if (condition && !absentOnly) throw new TypeError('Unsupported bucket write condition');
  if (await regularFile(path) && absentOnly) return null;

  const staging = join(directory, '.mai-bucket-' + randomUUID() + '.tmp');
  const file = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    let result;
    try {
      result = await writeObject(file, value, type, limit);
    } finally {
      await file.close();
    }
    if (absentOnly) {
      try {
        await link(staging, path);
      } catch (error) {
        if (error.code === 'EEXIST') return null;
        throw error;
      }
      await unlink(staging);
    } else await rename(staging, path);
    await syncDirectory();
    return result;
  } finally {
    await unlinkIfPresent(staging);
  }
}

export async function createFileBucket(dataDirectory) {
  if (typeof dataDirectory !== 'string' || !dataDirectory) throw new TypeError('Missing bucket directory');
  const root = resolve(dataDirectory);
  if (root === parse(root).root) throw new TypeError('Bucket directory must be a dedicated path');
  const expected = await ensureDirectory(root);

  async function withDirectory(action) {
    const current = await lstat(root);
    if (!current.isDirectory() || !sameFile(current, expected)) throw new Error('Bucket directory changed');
    if (process.platform === 'win32') {
      return action(root, async () => {});
    }
    const directory = await open(root, directoryFlags);
    try {
      if (!sameFile(await directory.stat(), expected)) throw new Error('Bucket directory changed');
      // On Linux the descriptor pins the parent even if its pathname changes during an operation.
      const path = linux ? descriptorPath(directory) : root;
      return await action(path, () => directory.sync());
    } finally {
      await directory.close();
    }
  }

  return {
    async put(key, value, options = {}) {
      const object = objectName(key);
      return withDirectory((directory, sync) => publishObject(directory,
        join(directory, object.filename), value, options, object, sync));
    },
    async get(key, options = {}) {
      const object = objectName(key);
      return withDirectory(directory => readObject(join(directory, object.filename), object, options.range, true));
    },
    async head(key) {
      const object = objectName(key);
      return withDirectory(directory => readObject(join(directory, object.filename), object, undefined, false));
    },
    async delete(key) {
      const object = objectName(key);
      return withDirectory(async (directory, sync) => {
        const path = join(directory, object.filename);
        if (await regularFile(path) && await unlinkIfPresent(path)) await sync();
      });
    },
  };
}