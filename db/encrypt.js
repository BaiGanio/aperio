// db/encrypt.js
// Machine-bound AES-256-GCM encryption for the SQLite database file.
//
// When APERIO_DB_ENCRYPT=1:
//   1. A random 256-bit key is generated and stored in the OS keychain / DPAPI.
//   2. The key NEVER touches disk — it lives in the keychain and in memory.
//   3. At startup, the encrypted DB is decrypted to a temp location.
//   4. At shutdown, the temp DB is re-encrypted and temp files removed.
//
// Platform key storage:
//   macOS:   Keychain via `security` CLI (built-in, no deps)
//   Linux:   libsecret via `secret-tool` (apt install libsecret-tools)
//            Falls back to ~/.aperio/db.key with 0600 permissions.
//   Windows: DPAPI via PowerShell (built-in, machine+user bound)
//
// The file at SQLITE_PATH IS the encrypted file — no separate .enc suffix.
// When encrypted, it cannot be opened by SQLite tools directly.
//
// Crash recovery: if a temp file from a previous run exists and is newer
// than the encrypted file, it's restored (it has more recent committed data).

import { configOn } from '../lib/config.js';
import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, writeFileSync, unlinkSync, existsSync, mkdirSync, statSync, renameSync } from 'node:fs';
import { execSync, execFileSync } from 'node:child_process';
import { tmpdir, homedir } from 'node:os';
import { basename, join, dirname } from 'node:path';
import Database from 'better-sqlite3';
import logger from '../lib/helpers/logger.js';
import { restrictFileMode, writeSecureFile } from '../lib/helpers/secureFile.js';

const ALGORITHM    = 'aes-256-gcm';
const KEY_LENGTH   = 32;  // 256 bits
const NONCE_LENGTH = 12;  // 96 bits
const TAG_LENGTH   = 16;  // 128 bits (GCM authentication tag)
const KEYCHAIN_SERVICE = 'aperio';
const KEYCHAIN_ACCOUNT = 'aperio-db-key';

const isMac  = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const isWin  = process.platform === 'win32';

const DB_SUFFIXES = ['', '-wal', '-shm', '-journal'];
const SQLITE_MAGIC = 'SQLite format 3\u0000';

// Thrown when an encryption key EXISTS in the key store but cannot be read
// (keychain locked, or an ACL that needs user interaction). Callers must treat
// this as "do not regenerate" — overwriting a key that still protects real data
// would make the encrypted database permanently undecryptable.
export class KeyUnreadableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'KeyUnreadableError';
  }
}

// ── Key generation ────────────────────────────────────────────────────────────

function generateKey() {
  return randomBytes(KEY_LENGTH).toString('hex');
}

function keyToBuffer(hex) {
  return Buffer.from(hex, 'hex');
}

// ── Platform: macOS Keychain ──────────────────────────────────────────────────

function macStoreKeyRaw(keyHex) {
  // -A: allow any local app to read the key without a per-access password
  // prompt. The threat model here is at-rest disk theft (an attacker with the
  // encrypted DB file but not this machine); a process already running as this
  // user can read the key regardless. The previous `-T ""` left an empty ACL,
  // which made macOS prompt for the login password on EVERY launch — see #180.
  // Key is passed via stdin (-w with no value) so it never appears in `ps`.
  execFileSync('security', [
    'add-generic-password',
    '-a', KEYCHAIN_ACCOUNT,
    '-s', KEYCHAIN_SERVICE,
    '-w',           // reads password from stdin when no value follows
    '-A', '-U'
  ], { input: keyHex + '\n', stdio: ['pipe', 'ignore', 'pipe'] });
}

function macStoreKey(keyHex) {
  macStoreKeyRaw(keyHex);
  logger.info('[encrypt] Key stored in macOS Keychain');
}

// One-time-per-process, best-effort: re-store an existing key with -A so future
// launches (and spawned child processes) can read it without a per-launch
// keychain prompt. Keys created before the -A fix (#180) carry a restrictive
// ACL; this upgrades them transparently the first time a read succeeds. Never
// fatal — if it fails, the only cost is the prompt may reappear next launch.
let _aclUpgradeAttempted = false;
function maybeUpgradeKeyAcl(keyHex) {
  if (!isMac || _aclUpgradeAttempted) return;
  _aclUpgradeAttempted = true;
  try {
    macStoreKeyRaw(keyHex);
    logger.debug('[encrypt] Keychain key access-control refreshed (-A)');
  } catch (err) {
    logger.debug(`[encrypt] Keychain ACL refresh skipped: ${err.message}`);
  }
}

function macGetKey() {
  try {
    return execFileSync('security', [
      'find-generic-password',
      '-a', KEYCHAIN_ACCOUNT,
      '-s', KEYCHAIN_SERVICE,
      '-w'
    ], {
      // timeout: a restrictive ACL can pop a blocking SecurityAgent dialog. In a
      // spawned/background process that dialog may never be answered, which would
      // hang startup (the original "frozen terminal" symptom). Cap the wait so we
      // fail fast into the clear KeyUnreadableError guidance instead of hanging.
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000
    }).trim();
  } catch (err) {
    // errSecItemNotFound → `security` exits 44: the key genuinely does not
    // exist, so the caller may safely generate a fresh one. ANY other failure
    // (keychain locked, or an ACL that needs interaction — exit 45/128) means
    // the key most likely EXISTS but we can't read it; regenerating would
    // orphan an existing encrypted DB, so surface it instead of returning null.
    if (err && err.status === 44) return null;
    throw new KeyUnreadableError(
      'The database encryption key is in the macOS Keychain but could not be read ' +
      '(the keychain may be locked, or the key predates the access-control fix). ' +
      'Run `npm run db:fix-keychain` to repair access, or approve the Keychain prompt if one appears.'
    );
  }
}

// ── Platform: Linux libsecret ─────────────────────────────────────────────────

function linuxSecretToolAvailable() {
  try {
    execSync('which secret-tool', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function linuxStoreKey(keyHex) {
  if (linuxSecretToolAvailable()) {
    execSync(
      `secret-tool store --label='Aperio DB Key' service "${KEYCHAIN_SERVICE}" account "${KEYCHAIN_ACCOUNT}"`,
      { input: keyHex + '\n', stdio: ['pipe', 'ignore', 'pipe'] }
    );
    logger.info('[encrypt] Key stored in libsecret (secret-tool)');
    return;
  }
  linuxStoreKeyFile(keyHex);
}

function linuxLookupSecret() {
  try {
    return execFileSync('secret-tool', ['lookup', 'service', KEYCHAIN_SERVICE, 'account', KEYCHAIN_ACCOUNT], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim() || null;
  } catch (err) {
    const why = String(err.stderr ?? '').trim();
    if (err.status === 1 && !why) return null;
    throw new KeyUnreadableError(
      `The database encryption key could not be read from libsecret (${why || err.message}). ` +
      'Unlock your keyring, or start Aperio in a desktop session, and try again.'
    );
  }
}

function linuxGetKey() {
  return (linuxSecretToolAvailable() && linuxLookupSecret()) || linuxGetKeyFile();
}

function linuxKeyFilePath() {
  const dir = join(homedir(), '.aperio');
  return join(dir, 'db.key');
}

function linuxStoreKeyFile(keyHex) {
  const filePath = linuxKeyFilePath();
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, keyHex, { mode: 0o600, encoding: 'utf8' });
  logger.warn(
    '[encrypt] libsecret-tools not found — key stored in ~/.aperio/db.key (0600). ' +
    'Install libsecret-tools for OS-managed key storage.'
  );
}

function linuxGetKeyFile() {
  const filePath = linuxKeyFilePath();
  try {
    return readFileSync(filePath, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new KeyUnreadableError(`The database encryption key in ${filePath} could not be read (${err.message}).`);
  }
}

// ── Platform: Windows DPAPI ───────────────────────────────────────────────────

function winKeyFilePath() {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const dir = join(appData, 'aperio');
  return join(dir, 'db.key');
}

function winStoreKey(keyHex) {
  const filePath = winKeyFilePath();
  mkdirSync(dirname(filePath), { recursive: true });

  // DPAPI via PowerShell: ConvertFrom-SecureString encrypts with the current
  // user + machine context. The resulting blob can only be decrypted on this
  // machine by this user — it cannot be copied to another machine.
  // Key is read from stdin so it never appears on the command line.
  const escapedPath = filePath.replace(/'/g, "''");
  execFileSync('powershell', [
    '-NoProfile', '-NonInteractive', '-Command',
    `$key = [Console]::In.ReadLine();` +
    `$s = ConvertTo-SecureString $key -AsPlainText -Force;` +
    `$e = ConvertFrom-SecureString $s;` +
    `Set-Content -Path '${escapedPath}' -Value $e`
  ], { input: keyHex, stdio: ['pipe', 'ignore', 'pipe'] });
  logger.info('[encrypt] Key stored in Windows DPAPI');
}

function winGetKey() {
  const filePath = winKeyFilePath();
  if (!existsSync(filePath)) return null;
  try {
    const escapedPath = filePath.replace(/'/g, "''");
    return execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$e=Get-Content -Path '${escapedPath}' -Raw;` +
      `$s=ConvertTo-SecureString $e.Trim();` +
      `$p=[System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);` +
      `[System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)`
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (err) {
    throw new KeyUnreadableError(
      `The database encryption key in ${filePath} could not be opened (${err.message.split('\n')[0]}). ` +
      'Only the Windows user who made the key can open it, on the same computer.'
    );
  }
}

// ── Platform dispatch ─────────────────────────────────────────────────────────

function storeKey(keyHex) {
  if (isMac)  return macStoreKey(keyHex);
  if (isLinux) return linuxStoreKey(keyHex);
  if (isWin)  return winStoreKey(keyHex);
  throw new Error(`[encrypt] Unsupported platform: ${process.platform}`);
}

function getKey() {
  if (isMac)  return macGetKey();
  if (isLinux) return linuxGetKey();
  if (isWin)  return winGetKey();
  return null;
}

// ── Encryption / decryption ───────────────────────────────────────────────────

function encrypt(plainBuf, keyBuf) {
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv(ALGORITHM, keyBuf, nonce);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Layout: [12-byte nonce][ciphertext][16-byte auth tag]
  return Buffer.concat([nonce, encrypted, tag]);
}

function decrypt(encBuf, keyBuf) {
  const nonce = encBuf.subarray(0, NONCE_LENGTH);
  const tag   = encBuf.subarray(encBuf.length - TAG_LENGTH);
  const data  = encBuf.subarray(NONCE_LENGTH, encBuf.length - TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, keyBuf, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

// ── File operations ───────────────────────────────────────────────────────────

function saveWhole(path, data) {
  writeSecureFile(existsSync(path) ? realpathSync(path) : path, data, { flush: true });
}

export function saveEncrypted(plainBuf, destPath, keyBuf) {
  saveWhole(destPath, encrypt(plainBuf, keyBuf));
}

export function encryptFile(srcPath, destPath, keyBuf) {
  logger.debug(`[encrypt] Encrypting ${srcPath} → ${destPath}`);
  saveEncrypted(readFileSync(srcPath), destPath, keyBuf);
}

export function decryptFile(srcPath, destPath, keyBuf) {
  logger.debug(`[encrypt] Decrypting ${srcPath} → ${destPath}`);
  saveWhole(destPath, decrypt(readFileSync(srcPath), keyBuf));
}

export function workingCopyPath(dbPath) {
  const hash = createHash('sha256').update(dbPath).digest('hex').slice(0, 16);
  return join(tmpdir(), `aperio-db-${hash}.sqlite`);
}

// The PRE-upgrade scheme workingCopyPath used to derive this same file's temp
// path. Kept only so prepareDatabase can find and recover a crash-orphaned
// temp file that was written under the old name before this process's binary
// was upgraded — see the crash-recovery migration below.
function getLegacyTempPath(dbPath) {
  const hash = Buffer.from(dbPath).toString('hex').slice(0, 12);
  return join(tmpdir(), `aperio-db-${hash}.sqlite`);
}

function setAside(path, prefix) {
  const target = join(tmpdir(), `${prefix}-${randomBytes(8).toString('hex')}.sqlite`);
  let moved = false;
  for (const suffix of DB_SUFFIXES) {
    if (!existsSync(path + suffix)) continue;
    try {
      renameSync(path + suffix, target + suffix);
      moved = true;
    } catch (err) {
      logger.warn(`[encrypt] Could not move ${path + suffix}: ${err.message}`);
    }
  }
  return moved ? target : null;
}

function quarantineAmbiguousLegacyTemp(legacyTempPath, currentTempPath) {
  if (legacyTempPath === currentTempPath || !existsSync(legacyTempPath)) return;
  const quarantinePath = setAside(legacyTempPath, 'aperio-legacy-recovery');
  if (quarantinePath) {
    logger.warn(
      `[encrypt] Found a temp database at a pre-upgrade path shared by every profile whose database path ` +
      `starts with the same 6 characters — it cannot be safely attributed to this database, so instead of ` +
      `merging it in, it was moved out of the way to ${quarantinePath}. If you had an unclean shutdown just ` +
      `before upgrading and are missing recent writes, inspect that file by hand; otherwise it can be deleted.`
    );
  }
}

function removeFiles(paths) {
  for (const path of paths) {
    try { if (existsSync(path)) unlinkSync(path); } catch {}
  }
}

export function removeTempFiles(tempPath) {
  removeFiles(DB_SUFFIXES.map(suffix => tempPath + suffix));
}

function removeUnfinishedWrites(path) {
  const folder = dirname(path);
  if (!existsSync(folder)) return;
  const prefix = `.${basename(path)}.`;
  removeFiles(readdirSync(folder)
    .filter(name => name.startsWith(prefix) && name.endsWith('.tmp'))
    .map(name => join(folder, name)));
}

function readCheckedDatabase(path) {
  if (!isPlaintextSqlite(path)) throw new Error('not a SQLite database');
  const db = new Database(path, { fileMustExist: true });
  try {
    const result = db.pragma('quick_check(1)', { simple: true });
    if (result !== 'ok') throw new Error(result);
    return db.serialize();
  } finally {
    db.close();
  }
}

function recoverWorkingCopy(tempPath, dbPath, keyBuf) {
  logger.warn('[encrypt] Found newer temp DB from previous crash — restoring writes');
  let plain;
  try {
    plain = readCheckedDatabase(tempPath);
  } catch (err) {
    const kept = setAside(tempPath, 'aperio-damaged');
    if (!kept) throw err;
    logger.warn(`[encrypt] The working copy is damaged (${err.message}). It was moved to ${kept}, and the last saved database is used.`);
    return false;
  }
  try {
    saveEncrypted(plain, dbPath, keyBuf);
  } catch (err) {
    logger.warn(`[encrypt] Could not save the restored writes yet: ${err.message}. They stay in ${tempPath}`);
  }
  return true;
}

function encryptPlainDatabase(dbPath, keyBuf) {
  logger.info('[encrypt] Existing plaintext database detected — migrating to encrypted');
  const path = realpathSync(dbPath);
  const sidecars = DB_SUFFIXES.filter(Boolean).map(suffix => path + suffix);
  const plain = sidecars.some(sidecar => existsSync(sidecar)) ? readCheckedDatabase(path) : readFileSync(path);
  saveEncrypted(plain, path, keyBuf);
  removeFiles(sidecars);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Whether database encryption is enabled.
 */
export function isEncryptionEnabled() {
  return configOn("APERIO_DB_ENCRYPT");
}

/**
 * True if the file at `path` begins with the plaintext SQLite header. Used to
 * tell an encrypted blob from a normal SQLite file without opening it.
 */
export function isPlaintextSqlite(path) {
  try {
    return readFileSync(path).toString('utf8', 0, 16) === SQLITE_MAGIC;
  } catch {
    return false;
  }
}

/**
 * Read the EXISTING encryption key without ever generating one. Returns a
 * 32-byte Buffer, or null if no key exists. Throws KeyUnreadableError if a key
 * exists but cannot be read. Used by the "encryption disabled but file still
 * encrypted" reconcile in sqlite.js, which must decrypt with the original key
 * but must never mint a new one (that would orphan the data).
 * @returns {Buffer|null}
 */
export function readExistingKey() {
  const keyHex = getKey();
  return isKey(keyHex) ? keyToBuffer(keyHex) : null;
}

const isKey = (keyHex) => /^[0-9a-f]{64}$/i.test(keyHex ?? '');
const isEncryptedFile = (path) => existsSync(path) && statSync(path).size > 0 && !isPlaintextSqlite(path);

export function getOrCreateKey(dataFiles = []) {
  if (!isEncryptionEnabled()) return null;

  const stored = getKey();
  if (isKey(stored)) {
    logger.info('[encrypt] Key retrieved from platform key store');
    maybeUpgradeKeyAcl(stored);
    return keyToBuffer(stored);
  }

  const locked = dataFiles.find(isEncryptedFile);
  if (locked) {
    throw new KeyUnreadableError(
      `${locked} is encrypted, but its key is ${stored ? 'damaged' : 'missing'}. No new key was made, because a new key cannot open this file. ` +
      'Restore the old key. To start with an empty database, move this file to another folder first.'
    );
  }
  if (stored) logger.warn('[encrypt] The stored key is damaged and protects no database. A new key is made.');

  const keyHex = generateKey();
  storeKey(keyHex);
  logger.info('[encrypt] New encryption key generated and stored');
  return keyToBuffer(keyHex);
}

export function prepareDatabase(dbPath, keyBuf) {
  if (!keyBuf) return null;

  const tempPath = workingCopyPath(dbPath);
  quarantineAmbiguousLegacyTemp(getLegacyTempPath(dbPath), tempPath);
  removeUnfinishedWrites(tempPath);
  removeUnfinishedWrites(dbPath);

  if (!existsSync(dbPath)) {
    logger.info('[encrypt] No existing encrypted database — starting fresh');
    return tempPath;
  }

  const copyIsNewer = existsSync(tempPath) && statSync(tempPath).mtime > statSync(dbPath).mtime;
  if (copyIsNewer && recoverWorkingCopy(tempPath, dbPath, keyBuf)) return tempPath;

  if (isPlaintextSqlite(dbPath)) encryptPlainDatabase(dbPath, keyBuf);

  const plain = decrypt(readFileSync(dbPath), keyBuf);
  if (plain.toString('utf8', 0, 16) !== SQLITE_MAGIC) {
    throw new Error(
      'Decrypted file is not a valid SQLite database. ' +
      'This may mean the encryption key is wrong or the file is corrupted. ' +
      'If you changed computers, restore the old key. ' +
      `To start with an empty database, move ${dbPath} to another folder first.`
    );
  }
  removeTempFiles(tempPath);
  saveWhole(tempPath, plain);
  logger.info(`[encrypt] Database decrypted: ${tempPath}`);
  return tempPath;
}

export function finalizeDatabase(dbPath, tempPath, keyBuf) {
  if (!keyBuf || !tempPath) return;

  if (existsSync(tempPath)) {
    encryptFile(tempPath, dbPath, keyBuf);
    logger.info('[encrypt] Database encrypted and saved');
  }
  removeTempFiles(tempPath);
}
