const MAX_WAIT_MS = 120_000;

let active = 0;
let waiters = [];

function wakeWaiters() {
  const ready = waiters;
  waiters = [];
  for (const wake of ready) wake();
}

export function holdBackgroundJobs() {
  active++;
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
