import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { acquireLock, holderState, writeHolderRecord } from '../../lib/db-connect/file-lock.js';
import logger, { logError } from '../../lib/helpers/logger.js';
import { prepareDatabase, removeTempFiles, saveEncrypted } from '../encrypt.js';

const userPrefix = dbPath => `${dbPath}.user-`;

export const lockDatabase = dbPath => acquireLock(`${dbPath}.lock`);

function forget(record) {
  try { unlinkSync(record); } catch {}
}

function liveUsers(dbPath) {
  const folder = dirname(dbPath);
  const records = readdirSync(folder)
    .filter(name => name.startsWith(basename(userPrefix(dbPath))))
    .map(name => join(folder, name));
  return records.filter(record => {
    if (holderState(record) === 'alive') return true;
    forget(record);
    return false;
  });
}

const copyPathIn = record => readFileSync(record, 'utf8').split('\n')[2];

export function joinSharedCopy(dbPath, key) {
  const shared = liveUsers(dbPath).map(copyPathIn).find(path => path && existsSync(path));
  const copyPath = shared ?? prepareDatabase(dbPath, key);
  const record = userPrefix(dbPath) + randomUUID();
  writeHolderRecord(record);
  appendFileSync(record, `\n${copyPath}`);
  return { copyPath, leave: () => forget(record) };
}

const consistentBytes = db => db.transaction(() => db.serialize()).immediate();

export async function closeSharedCopy(db, { dbPath, key, copyPath, leave }) {
  if (!db.open) return;
  let release;
  try {
    release = await lockDatabase(dbPath);
    saveEncrypted(consistentBytes(db), dbPath, key);
    db.close();
    leave();
    if (!liveUsers(dbPath).length) removeTempFiles(copyPath);
    logger.info('[encrypt] Database encrypted and saved');
  } catch (err) {
    logError(`[encrypt] Could not save the database. Your data is still in ${copyPath}, and the next start restores it`, err);
  } finally {
    if (db.open) db.close();
    leave();
    release?.();
  }
}
