import { readdir, readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { isMainModule } from '../lib/helpers/mainModule.js';
import pg from 'pg';
import logger from '../lib/helpers/logger.js';

const __filename = fileURLToPath(import.meta.url);
const MIGRATIONS_DIR = path.join(path.dirname(__filename), 'migrations');

export async function runMigrations(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ DEFAULT now()
    )
  `);

  const files = (await readdir(MIGRATIONS_DIR)).filter(f => f.endsWith('.sql')).sort();

  const { rows } = await pool.query(`SELECT version FROM schema_migrations ORDER BY version`);
  const applied  = new Set(rows.map(r => r.version));
  const pending  = files.filter(f => !applied.has(f));

  if (!pending.length) {
    logger.info('[migrate] Nothing to apply.');
    return;
  }

  for (const file of pending) {
    const sql    = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [file]);
      await client.query('COMMIT');
      logger.info(`[migrate] Applied: ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
}

if (isMainModule(import.meta.url)) {
  const { config } = await import('dotenv');
  config();
  if (!process.env.DATABASE_URL) {
    console.error('[migrate] DATABASE_URL is not set.');
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await runMigrations(pool);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}
