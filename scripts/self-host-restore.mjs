import {openAsBlob} from 'node:fs';
import {lstat, mkdir, mkdtemp, readFile, rename, rm} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFileBucket} from './self-host-bucket.mjs';
import {openSelfHostDatabase} from './self-host-database.mjs';

const tables = [
  'mai_profiles', 'mai_accounts', 'mai_account_sessions', 'mai_auth_limits', 'mai_login_challenges',
  'mai_posts', 'mai_conversations', 'mai_messages', 'mai_applications', 'mai_chat_polls',
  'mai_chat_poll_ballots', 'mai_portfolio_entries', 'mai_conversation_links',
  'mai_conversation_unread', 'mai_feed_items',
];
const migrations = fileURLToPath(new URL('../dist/.openai/drizzle/', import.meta.url));
const objectId = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const avatarPath = new RegExp(`^/avatars/${objectId}\\.(jpg|webp)$`);
const messageId = new RegExp(`^${objectId}$`);
const supportedValue = value => value === null || typeof value === 'string' || Number.isSafeInteger(value);

async function mustBeAbsent(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The destination already exists. Restore into a new data directory.');
}

async function snapshotFrom(directory) {
  const file = join(directory, 'database.json');
  const info = await lstat(file);
  if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error('Invalid database backup file.');
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  if (!snapshot || Object.keys(snapshot).length !== tables.length ||
    tables.some(table => !Array.isArray(snapshot[table]))) {
    throw new Error('The database backup must contain one array for each application table.');
  }
  return snapshot;
}

function rowStatements(db, snapshot) {
  return tables.flatMap(table => {
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all().results.map(column => column.name);
    const insert = db.prepare(`INSERT INTO "${table}" (${columns.map(name => '"' + name + '"').join(', ')})
      VALUES (${columns.map(() => '?').join(', ')})`);
    return snapshot[table].map(row => {
      if (!row || Object.keys(row).length !== columns.length ||
        columns.some(key => !Object.hasOwn(row, key) || !supportedValue(row[key]))) {
        throw new Error('Backup row does not match schema for ' + table + '.');
      }
      return insert.bind(...columns.map(column => row[column]));
    });
  });
}

async function restoreObjects(directory, bucket, snapshot) {
  const objects = new Map();
  for (const {avatar} of snapshot.mai_profiles) {
    const type = avatarPath.exec(avatar)?.[1];
    if (type) objects.set(avatar.slice(1), {contentType: type === 'jpg' ? 'image/jpeg' : 'image/webp'});
  }
  for (const {id, attachment_type: contentType, attachment_size: size} of snapshot.mai_messages) {
    if (contentType !== null) {
      if (!messageId.test(id) || !Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid attachment reference.');
      objects.set('chat-media/' + id, {contentType, size});
    }
  }
  for (const [key, {contentType, size}] of objects) {
    const file = join(directory, 'objects', key);
    const info = await lstat(file);
    if (!info.isFile() || (size !== undefined && info.size !== size)) throw new Error('Invalid file in backup.');
    const value = await openAsBlob(file, {type: contentType});
    await bucket.put(key, value, {httpMetadata: {contentType}});
  }
  return objects.size;
}

async function restore(source, destination) {
  const directory = resolve(source);
  const target = resolve(destination);
  await mustBeAbsent(target);
  const snapshot = await snapshotFrom(directory);
  await mkdir(dirname(target), {recursive: true, mode: 0o700});
  const staging = await mkdtemp(join(dirname(target), '.mai-spark-restore-'));
  try {
    const {DB, close} = await openSelfHostDatabase(join(staging, 'mai-spark.sqlite'), migrations);
    let files;
    try {
      DB.batch(rowStatements(DB, snapshot));
      const {results} = DB.prepare('PRAGMA foreign_key_check').all();
      if (results.length) throw new Error('The database backup contains invalid references.');
      const bucket = await createFileBucket(join(staging, 'objects'));
      files = await restoreObjects(directory, bucket, snapshot);
    } finally {
      close();
    }
    await mustBeAbsent(target);
    await rename(staging, target);
    console.log(JSON.stringify({restoredTables: tables.length, restoredFiles: files}));
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

process.umask(0o077);
if (process.argv.length !== 4) {
  console.error('Usage: node scripts/self-host-restore.mjs <backup-directory> <new-data-directory>');
  process.exitCode = 1;
} else {
  restore(...process.argv.slice(2)).catch(error => {
    // SQLite and filesystem errors can include private values or paths.
    console.error('MAI Spark restore failed:', error.code ? String(error.code) : 'invalid backup or destination');
    process.exitCode = 1;
  });
}