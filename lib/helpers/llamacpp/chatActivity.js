const MAX_WAIT_MS = 120_000;
const MAX_ATTEMPTS = 3;

let active = 0;
let waiters = [];
const runningJobs = new Set();

function wakeWaiters() {
  const ready = waiters;
  waiters = [];
  for (const wake of ready) wake();
}

export function holdBackgroundJobs() {
  active++;
  for (const controller of runningJobs) controller.abort();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active--;
    if (!active) wakeWaiters();
  };
}

export function whenChatIdle({ maxWaitMs = MAX_WAIT_MS } = {}) {
  if (!active) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = idle => {
      clearTimeout(timer);
      waiters = waiters.filter(wake => wake !== onIdle);
      resolve(idle);
    };
    const onIdle = () => finish(true);
    const timer = setTimeout(() => finish(false), maxWaitMs);
    timer.unref?.();
    waiters.push(onIdle);
  });
}

export async function runWhenChatIdle(task, { maxWaitMs = MAX_WAIT_MS, maxAttempts = MAX_ATTEMPTS } = {}) {
  for (let attempt = 1; ; attempt++) {
    await whenChatIdle({ maxWaitMs });
    const controller = new AbortController();
    runningJobs.add(controller);
    try {
      return await task(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted || attempt >= maxAttempts) throw err;
    } finally {
      runningJobs.delete(controller);
    }
  }
}
