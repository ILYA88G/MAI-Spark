import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const migrationTag = /^\d{4,}_[a-z0-9_-]+$/;

async function loadMigrations(directory) {
  const {entries, dialect} = JSON.parse(await readFile(join(directory, 'meta', '_journal.json'), 'utf8'));
  if (dialect !== 'sqlite' || !Array.isArray(entries) || !entries.length ||
      entries.some((entry, position) => entry?.idx !== position || typeof entry.tag !== 'string' ||
        !migrationTag.test(entry.tag))) {
    throw new Error('Invalid SQLite migration journal.');
  }

  const filenames = entries.map(({tag}) => tag + '.sql');
  const files = (await readdir(directory)).filter(filename => filename.endsWith('.sql'));
  if (files.length !== filenames.length || new Set(filenames).size !== filenames.length ||
      files.some(filename => !filenames.includes(filename))) {
    throw new Error('SQLite migration files do not match the journal.');
  }

  return Promise.all(entries.map(async ({tag}, index) => {
    const sql = (await readFile(join(directory, filenames[index]), 'utf8')).replaceAll('\r\n', '\n');
    const checksum = createHash('sha256').update(sql).digest('hex');
    return {tag, sql, checksum};
  }));
}

function transaction(database, execute) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = execute();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

function migrate(database, migrations) {
  transaction(database, () => {
    database.exec(`CREATE TABLE IF NOT EXISTS mai_self_host_migrations (
      position INTEGER PRIMARY KEY,
      tag TEXT NOT NULL UNIQUE,
      checksum TEXT NOT NULL
    )`);
    const applied = database.prepare('SELECT position, tag, checksum FROM mai_self_host_migrations ORDER BY position').all();
    for (const [index, migration] of applied.entries()) {
      if (migration.position !== index || migration.tag !== migrations[index]?.tag ||
          migration.checksum !== migrations[index]?.checksum) {
        throw new Error('SQLite migration history differs from this build. Restore the matching build before restarting.');
      }
    }

    const record = database.prepare('INSERT INTO mai_self_host_migrations (position, tag, checksum) VALUES (?, ?, ?)');
    for (const [offset, {tag, sql, checksum}] of migrations.slice(applied.length).entries()) {
      database.exec(sql);
      record.run(applied.length + offset, tag, checksum);
    }
  });
}

export async function openSelfHostDatabase(path, migrationDirectory) {
  const migrations = await loadMigrations(migrationDirectory);
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const database = new DatabaseSync(path, {enableForeignKeyConstraints: true, timeout: 5000});
  try {
    if (database.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') {
      throw new Error('The SQLite data directory must support WAL mode.');
    }
    database.exec('PRAGMA synchronous = FULL');
    migrate(database, migrations);
  } catch (error) {
    database.close();
    throw error;
  }

  function prepare(sql) {
    const statement = database.prepare(sql);
    function bind(...args) {
      const all = () => ({success: true, results: statement.all(...args)});
      const run = () => ({success: true, meta: {changes: statement.run(...args).changes}});
      return {
        bind,
        first: () => statement.get(...args) ?? null,
        all,
        run,
        execute: () => statement.columns().length ? all() : run(),
      };
    }
    return bind();
  }

  const DB = {
    prepare,
    batch: statements => transaction(database, () => statements.map(statement => statement.execute())),
  };
  return {DB, close: () => database.close()};
}