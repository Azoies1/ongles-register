import Database from 'better-sqlite3'
import { migrate } from './schema'
export type DB = Database.Database
/** WAL + synchronous=FULL: once a sale is confirmed it survives a power cut. */
export function openDb(path: string): DB {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  if (path !== ':memory:' && db.pragma('quick_check', { simple: true }) !== 'ok') { db.close(); throw new Error('DATABASE_DAMAGED') }
  migrate(db)
  return db
}
