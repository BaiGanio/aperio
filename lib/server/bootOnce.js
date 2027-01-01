export function createBootOnce({ boot, isReady, onFailure }) {
  let running = null;
  let error = null;

  async function failed(err) {
    await onFailure(err);
    error = err;
    running = null;
    throw err;
  }

  return {
    bootOnce() {
      if (running) return running;
      if (isReady()) return Promise.resolve();
      error = null;
      running = boot().catch(failed);
      return running;
    },
    get running() { return running; },
    get error() { return error; },
  };
}
