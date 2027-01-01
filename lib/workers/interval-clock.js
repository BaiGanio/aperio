import logger from "../helpers/logger.js";

const INITIAL_DELAY_MS = 30_000;
const LONGEST_WAIT_MS = 60 * 60_000;
export const SHORTEST_INTERVAL_MS = 1000;

export function createIntervalClock({ run, lastRunAt }) {
  const lastRuns = new Map();
  const firstSeen = new Map();
  let jobs = [];
  let timer = null;
  let round = 0;
  let readyAt = null;

  function dueAt({ id, trigger }) {
    const last = lastRuns.get(id) ?? null;
    const due = last === null
      ? firstSeen.get(id) + INITIAL_DELAY_MS
      : last + Math.max(trigger.everyMs, SHORTEST_INTERVAL_MS);
    return Math.max(due, readyAt);
  }

  async function loadLastRun(id) {
    let time = NaN;
    try {
      time = Date.parse(await lastRunAt(id));
    } catch (err) {
      logger.warn(`[agent-scheduler] could not read the last run of ${id}: ${err.message}`);
    }
    if (!lastRuns.has(id)) lastRuns.set(id, Number.isNaN(time) ? null : Math.min(time, Date.now()));
  }

  function arm() {
    clearTimeout(timer);
    if (!jobs.length) return;
    const wait = Math.min(...jobs.map(dueAt)) - Date.now();
    timer = setTimeout(tick, Math.min(Math.max(wait, 1), LONGEST_WAIT_MS));
    timer.unref?.();
  }

  async function tick() {
    const mine = round;
    const unknown = lastRunAt ? jobs.filter(({ id }) => !lastRuns.has(id)) : [];
    if (unknown.length) await Promise.all(unknown.map(({ id }) => loadLastRun(id)));
    if (mine !== round) return;
    const now = Date.now();
    for (const job of jobs.filter((candidate) => dueAt(candidate) <= now)) {
      noteRun(job.id);
      run(job);
    }
    arm();
  }

  function noteRun(id) {
    lastRuns.set(id, Date.now());
  }

  function start(nextJobs) {
    round++;
    jobs = nextJobs;
    readyAt ??= Date.now() + INITIAL_DELAY_MS;
    const ids = new Set(jobs.map(({ id }) => id));
    for (const known of [lastRuns, firstSeen]) {
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
    }
    for (const id of ids) if (!firstSeen.has(id)) firstSeen.set(id, Date.now());
    arm();
  }

  function stop() {
    round++;
    clearTimeout(timer);
    jobs = [];
    readyAt = null;
    firstSeen.clear();
  }

  return { start, stop, noteRun };
}
