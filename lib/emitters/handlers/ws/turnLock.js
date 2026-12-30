const noop = () => {};

export function createTurnLock() {
  let abortController = null;
  let activeChatTurn = null;
  let runningTurn = null;
  let tail = Promise.resolve();
  let closed = false;

  function interruptAll() {
    if (runningTurn) runningTurn.interrupted = true;
    if (activeChatTurn) activeChatTurn.interrupted = true;
  }

  return {
    getAbort: () => abortController,
    setAbort: (c) => {
      abortController = c;
      if (c && runningTurn?.interrupted) c.abort();
    },
    runInit(promiseFactory) {
      const previous = tail;
      const initPromise = promiseFactory();
      tail = Promise.allSettled([previous, initPromise]).then(noop);
      return initPromise;
    },
    beginChatTurn(id) {
      const wasGenerating = !!abortController
        || !!(activeChatTurn && !activeChatTurn.started && activeChatTurn.wasGenerating);
      if (activeChatTurn) activeChatTurn.interrupted = true;
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      const previous = tail;
      let release;
      tail = new Promise((resolve) => { release = resolve; });
      const turn = { id, interrupted: false, started: false, wasGenerating, promise: null, _previous: previous, _release: release };
      activeChatTurn = turn;
      return turn;
    },
    async awaitPrevious(turn) {
      try { await turn._previous; } catch {}
    },
    startChatTurn(turn, startFn) {
      runningTurn = turn;
      turn.started = true;
      turn.promise = closed ? Promise.resolve() : startFn();
      return turn;
    },
    finishChatTurn(turn) {
      if (runningTurn === turn) {
        runningTurn = null;
        abortController = null;
      }
      if (activeChatTurn === turn) activeChatTurn = null;
      turn._release();
    },
    stop() {
      interruptAll();
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
    },
    abortForClose() {
      closed = true;
      interruptAll();
      if (abortController) {
        try { abortController.abort(); } catch {}
        abortController = null;
      }
    },
  };
}
