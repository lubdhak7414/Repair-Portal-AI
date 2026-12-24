// backend/scripts/backup-db.js
// Run: node backend/scripts/backup-db.js
// Creates a timestamped backup of the SQLite database

import Database from 'better-sqlite3';
import { existsSync, mkdirSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { DB_PATH, assertDataNotLeftBehind } from '../config/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const BACKUP_DIR = join(__dirname, '..', 'data', 'backups');

// Ensure backup directory exists
if (!existsSync(BACKUP_DIR)) {
  mkdirSync(BACKUP_DIR, { recursive: true });
}

// Check source database exists
assertDataNotLeftBehind();
if (!existsSync(DB_PATH)) {
  console.error(`Database file not found at: ${DB_PATH}`);
  process.exit(1);
}

// Generate timestamped backup filename
const timestamp = new Date()
  .toISOString()
  .replace(/[:.]/g, '-')
  .replace('T', '_')
  .slice(0, 19);

const backupPath = join(BACKUP_DIR, `repair-portal-${timestamp}.db`);

try {
  // The online backup includes recent writes that are still in the -wal file
  const source = new Database(DB_PATH, { fileMustExist: true });
  await source.backup(backupPath);
  source.close();
  console.log('Backup created successfully:');
  console.log(`  Source: ${DB_PATH}`);
  console.log(`  Backup: ${backupPath}`);

  // Log file sizes
  const sourceSize = (statSync(DB_PATH).size / 1024).toFixed(2);
  const backupSize = (statSync(backupPath).size / 1024).toFixed(2);
  console.log(`  Source size: ${sourceSize} KB`);
  console.log(`  Backup size: ${backupSize} KB`);
} catch (error) {
  console.error('Backup failed:', error.message);
  process.exit(1);
}
