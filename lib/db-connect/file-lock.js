// lib/db-connect/file-lock.js
//
// A dependency-free, cross-process advisory lock (#250 WS1, P1 review
// finding). Aperio explicitly supports several MCP processes per agent
// session, and Postgres as a multi-agent backend (mcp/index.js, AGENTS.md) —
// an in-process-only lock (a JS Map, as managed-sqlite.js used to have) does
// nothing to stop TWO SEPARATE processes from both decrypting the same
// APERIO_DB_ENCRYPT-managed file to the same deterministic plaintext temp
// path at once. Either process's close() can then delete that temp file out
// from under the other's still-open handle, silently losing a confirmed
// write. This lock is held for the FULL open→use→close (or provision)
// lifecycle, not just the initial call, so only one process — and, since the
// same primitive also serializes same-process callers (Node's fs 'Sync'
// calls plus the single-threaded event loop mean only one can be mid-attempt
// at a time), only one caller within that process — ever has the file
// decrypted and writable at once.
//
// Implementation: a lock FILE created with O_EXCL ('wx'), which the OS
// guarantees only one creator can succeed at, even across processes, on any
// local filesystem (this is the standard "lockfile" technique). A holder
// that crashes leaves the lock file behind. Reclamation is liveness-first:
// a lock whose pid is confirmably dead is reclaimed IMMEDIATELY, not after
// any elapsed-time threshold — a process that crashed and was restarted
// right away must not have its first operation guaranteed to time out
// waiting for a clock that never gated anything real (P2 review finding: the
// original single stale threshold was 30s, ABOVE the 15s acquire deadline,
// so a quick restart's reclaim attempt always lost the race against its own
// acquire deadline). A live pid is never stolen from
// regardless of elapsed time — a query that's merely slow (large file, disk
// contention) must not have its still-valid lock stolen by a second process,
// which could then delete or overwrite the first's still-open plaintext temp
// file (P1 review finding). UNREADABLE_LOCK_STALE_MS is only a fallback for a
// lock file whose pid can't be determined at all (e.g. a holder that crashed
// between creating the lock file and writing its pid into it, or a read
// caught mid-write) — it MUST stay well under ACQUIRE_TIMEOUT_MS: a threshold
// at or beyond the acquire deadline would let this exact crash scenario
// starve every acquirer's own attempt before the fallback ever got to fire
// (P2 review finding).
//
// A matching pid alone isn't proof of the SAME holder, though: after a crash
// (or reboot) leaves this lock file behind, the OS can and does reuse pids —
// an entirely unrelated later process can end up with the exact pid the dead
// holder had, and isAlive() would report it as still live forever, wedging
// every acquirer behind it until that unrelated process happens to exit (P2
// review finding). The lock file therefore also records the holder's process
// START TIME alongside its pid — stable for the life of that one process,
// and different for whatever process the OS later hands the same pid to.
// Read from /proc/<pid>/stat on Linux (plain fs, no subprocess, and this is
// the platform Aperio's actual multi-process scenario — several MCP
// processes / Postgres multi-agent, per the module comment above — runs on:
// Docker containers). Elsewhere, `ps -o lstart=` is used instead; only ever
// on this already-slow, already-polling reclaim path, never the hot
// uncontended acquire path. A mismatch means "this pid belongs to a
// different process now" and is reclaimed exactly like a confirmably-dead
// one; an undeterminable signature (lookup unavailable, or wasn't recorded
// by an older lock writer) falls back to trusting isAlive() alone, same as
// before this check existed — never a NEW way to steal a genuinely live
// holder's lock, only a way to stop trusting a pid that no longer means what
// it used to.
//
// The reclaim step is itself serialized by a reclaimer marker
// (${lockPath}.reclaim, created with O_EXCL — only one process can hold it at
// a time). Without it, several waiters inspecting the same PID-reused stale
// record could race: one unlinks it, a NEW holder acquires the path, and a
// second waiter — still mid processStartSignature() on its stale observation —
// then blindly unlinks the new holder's lock, allowing concurrent managed-
// SQLite access and possible data loss (P1 review finding). Under the marker a
// reclaimer re-reads the record and decides staleness while holding it, and a
// stale record is only ever removed by a marker-holding reclaimer (its
// recorded holder is dead, and a new holder cannot acquire the path while the
// stale record still exists), so the record examined is exactly the one
// unlinked — a fresh holder's lock can never be caught in the crossfire. A
// marker left by a reclaimer that crashed mid-reclaim is taken over once it
// is older than RECLAIM_MARKER_STALE_MS — atomically, by renaming it to a
// unique claim path the taker alone owns, and only deleted when the object
// actually removed still proves to be the abandoned marker; a fresh object
// (a live reclaimer's marker, or a replacement that appeared between the
// taker's stat and rename) is restored, never deleted. A stale observation
// can therefore never unlink a replacement marker and re-open the
// concurrent-reclaimer race (P1 review finding) — and a crash cannot wedge
// reclamation (or the 15s acquire deadline) forever.
//
// On Windows — which this repository explicitly supports — there is no /proc
// and `ps` is not a standard executable, so the start-time lookup uses
// PowerShell's Get-Process instead (P2 review finding). The holder's own
// signature is still computed at most once per process, so the uncontended
// acquire path never pays for repeated subprocess spawns on any platform.

import { openSync, closeSync, writeSync, readFileSync, unlinkSync, renameSync, statSync, existsSync } from "fs";
import { randomBytes } from "crypto";
import { platform } from "os";
import { execFileSync } from "child_process";

const POLL_MS = 50;
const ACQUIRE_TIMEOUT_MS = 15_000;
const UNREADABLE_LOCK_STALE_MS = 5_000; // << ACQUIRE_TIMEOUT_MS, so a fresh acquirer recovers within its own attempt

// A reclaimer holds `${lockPath}.reclaim` (O_EXCL) for the whole
// read→decide→unlink sequence, so at most one reclaimer is ever mid-reclaim
// for a given lock. Same staleness clock as an unreadable lock record: a live
// reclaimer's own work is a handful of fs calls plus at most one process
// signature lookup (sub-second), so a marker older than this was abandoned by
// a crash, not a slow-but-alive reclaimer.
const RECLAIM_MARKER_SUFFIX = ".reclaim";
const RECLAIM_MARKER_STALE_MS = UNREADABLE_LOCK_STALE_MS;

/** True if `pid` is a running process this OS user can see. EPERM means the
 *  process exists but is owned by someone else — still alive, just not
 *  signalable by us; only ESRCH means genuinely gone. */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** A per-process signal that changes whenever the OS hands `pid` to a
 *  DIFFERENT process, even though the pid number itself repeats. Returns
 *  null when it can't be determined (process already gone, platform lookup
 *  unsupported/failed) — callers must treat null as "unknown", not "no
 *  match". */
function processStartSignature(pid) {
  if (platform() === "linux") {
    try {
      // /proc/<pid>/stat: fields are space-separated, but the 2nd field
      // (comm, the executable name in parens) can itself contain spaces and
      // parens — skip past its closing ')' before splitting the rest.
      // Field 22 overall (starttime, clock ticks since boot) is then index
      // 19 of the fields AFTER comm.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const afterComm = stat.slice(stat.lastIndexOf(")") + 2);
      return afterComm.split(" ")[19] || null;
    } catch {
      return null;
    }
  }
  if (platform() === "win32") {
    // Windows has no /proc and no `ps`; PowerShell's Get-Process exposes the
    // process's start time, which is stable for the same process and
    // different for whatever process later reuses its pid. Only ever on the
    // already-slow, already-polling reclaim path (never the uncontended
    // acquire), and the holder's OWN signature is computed once and cached.
    // `pid` here is a parseInt'd integer, never interpolated user input.
    try {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().ToString("o")`],
        { encoding: "utf8", windowsHide: true },
      ).trim();
      return out || null;
    } catch {
      return null;
    }
  }
  try {
    // macOS/BSD: no /proc. `ps -o lstart=` prints the process's absolute
    // wall-clock start time — stable across re-queries of the SAME process,
    // different for whatever process later reuses its pid.
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", windowsHide: true }).trim();
    return out || null;
  } catch {
    return null;
  }
}

// This process's OWN start signature never changes for its lifetime, so it's
// computed at most once and cached — acquireLock's common, uncontended path
// (the first openSync('wx') just succeeds) must stay a plain fs call, not pay
// for a `ps` subprocess spawn on every single db_execute/db_query. Only the
// (rare, already-slow, already-polling) reclaim path below looks up ANOTHER
// process's signature fresh each time, since that pid's identity is exactly
// what's in question there.
let ownStartSignature; // undefined = not yet computed
function myStartSignature() {
  if (ownStartSignature === undefined) ownStartSignature = processStartSignature(process.pid) || "";
  return ownStartSignature;
}

function readHolderRecord(lockPath) {
  try {
    const [pidLine, sigLine] = readFileSync(lockPath, "utf8").split("\n");
    const pid = parseInt(pidLine, 10);
    return { pid: Number.isInteger(pid) ? pid : null, signature: sigLine || null };
  } catch {
    return { pid: null, signature: null };
  }
}

export function writeHolderRecord(path) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, `${process.pid}\n${myStartSignature()}`);
  } finally {
    closeSync(fd);
  }
}

export function holderState(path) {
  const { pid, signature } = readHolderRecord(path);
  if (pid === null) return "unknown";
  if (!isAlive(pid)) return "gone";
  const current = signature && processStartSignature(pid);
  return current && current !== signature ? "gone" : "alive";
}

/** Decide the fate of the object a taker just renamed away from the marker
 *  path (now at claimPath). Returns true when it was a genuinely abandoned
 *  marker and is deleted; false when it was a FRESH marker (a live
 *  reclaimer's, or a replacement that appeared between the taker's stat and
 *  rename) and is restored to the marker path instead — a stale observation
 *  can never delete a replacement marker (P1 review finding). Exported for
 *  tests. */
export function decideTakeoverClaim(claimPath, markerPath) {
  // Safest default is FRESH: if the claim cannot be statted, restore it rather
  // than risk deleting a live reclaimer's marker.
  let abandoned = false;
  try {
    abandoned = Date.now() - statSync(claimPath).mtimeMs > RECLAIM_MARKER_STALE_MS;
  } catch { /* cannot stat our own claim — treat as fresh; restore it below */ }
  if (abandoned) {
    try {
      unlinkSync(claimPath);
      return true;
    } catch { /* fall through to restore */ }
  }
  // What we grabbed is FRESH — restore it. The marker path is empty until some
  // waiter's next poll recreates a marker, but a poll could land in the
  // instant we hold the claim: never clobber the occupant, drop ours instead.
  try {
    if (existsSync(markerPath)) unlinkSync(claimPath);
    else renameSync(claimPath, markerPath);
  } catch { try { unlinkSync(claimPath); } catch { /* already gone */ } }
  return false;
}

/** Take over an abandoned reclaimer marker, ownership-preservingly.
 *  Returns true when the abandoned marker was removed (the caller may proceed
 *  to reclaim the lock); false when the marker was still fresh (a live
 *  reclaimer is working — defer) or already gone (the owner released it, or
 *  another taker won the race — retry on the next poll).
 *
 *  The staleness decision is made from the object actually renamed away, never
 *  from the stat taken before it: a taker can be preempted after observing an
 *  abandoned marker, and by the time its rename executes the marker path may
 *  already hold a FRESH marker. Deleting that fresh marker from the stale
 *  observation would reopen the concurrent-reclaimer race — two reclaimers
 *  active at once, one unlink able to hit a new holder's lock. So the claim is
 *  deleted only when its own mtime proves it is the abandoned marker (see
 *  decideTakeoverClaim). Exported for tests. */
export function takeoverStaleMarker(markerPath) {
  // Fresh marker: a live reclaimer is working — defer without touching it
  // (avoid churning a live marker in and out of the path).
  let claimPath;
  try {
    if (Date.now() - statSync(markerPath).mtimeMs <= RECLAIM_MARKER_STALE_MS) return false;
    claimPath = `${markerPath}.steal-${process.pid}-${randomBytes(6).toString("hex")}`;
    renameSync(markerPath, claimPath); // atomic grab — only one taker can succeed
  } catch {
    return false; // marker already gone (owner released it, another taker moved it) — retry next poll
  }
  return decideTakeoverClaim(claimPath, markerPath);
}

function reclaimIfStale(lockPath) {
  const markerPath = lockPath + RECLAIM_MARKER_SUFFIX;
  try {
    const markerFd = openSync(markerPath, "wx");
    writeSync(markerFd, `${process.pid}\n`);
    closeSync(markerFd);
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    takeoverStaleMarker(markerPath);
    return false;
  }
  let removed = false;
  try {
    const state = holderState(lockPath);
    const stale = state === "gone"
      || (state === "unknown" && Date.now() - statSync(lockPath).mtimeMs > UNREADABLE_LOCK_STALE_MS);
    if (stale) {
      unlinkSync(lockPath);
      removed = true;
    }
  } catch {
    removed = false;
  } finally {
    try {
      const pidLine = readFileSync(markerPath, "utf8").split("\n")[0];
      if (Number.parseInt(pidLine, 10) === process.pid) unlinkSync(markerPath);
    } catch {}
  }
  return removed;
}

export async function acquireLock(lockPath) {
  const deadline = Date.now() + ACQUIRE_TIMEOUT_MS;
  for (;;) {
    try {
      writeHolderRecord(lockPath);
      return () => { try { unlinkSync(lockPath); } catch {} };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (reclaimIfStale(lockPath)) continue;
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for the lock at ${lockPath} — another process may be stuck holding it.`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}
