import dotenv from 'dotenv';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// .env is loaded here, before DB_PATH is read. This module is imported before
// the other modules run their own dotenv.config().
const pathSetOutsideEnvFile = process.env.DB_PATH !== undefined;
dotenv.config({ quiet: true });

const DEFAULT_DB_PATH = join(__dirname, '..', 'data', 'repair-portal.db');
export const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;

// Earlier versions ignored DB_PATH in .env and kept all data in the default file.
// Never start on an empty database while that file is still there.
export function assertDataNotLeftBehind() {
  if (pathSetOutsideEnvFile || resolve(DB_PATH) === resolve(DEFAULT_DB_PATH) || !existsSync(DEFAULT_DB_PATH)) return;
  if (existsSync(DB_PATH)) {
    console.warn(`Using the database at ${resolve(DB_PATH)}. The one at ${DEFAULT_DB_PATH} is not being read.`);
    return;
  }
  throw new Error(
    `DB_PATH in .env points to ${resolve(DB_PATH)}, which does not exist, but there is a database at ${DEFAULT_DB_PATH}. ` +
    'Earlier versions ignored DB_PATH in .env, so your data is probably in that file. ' +
    'Stop the app and copy repair-portal.db (with any -wal and -shm files beside it) to DB_PATH. ' +
    'To start with an empty database instead, move the old file elsewhere.'
  );
}

let db;

export function getDb() {
  if (!db) {
    assertDataNotLeftBehind();
    mkdirSync(dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf-8');
    db.exec(schema);
  }
  return db;
}

export default getDb;
