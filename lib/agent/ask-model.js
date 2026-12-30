export async function askModel(runAgentLoop, prompt, { emitter, opts, getAbort = () => null, setAbort = () => {} }) {
  let failure = null;
  let stopped = false;
  const watched = {
    send(event) {
      if (event.failed || event.type === "error") failure = event.text || "The request failed.";
      emitter.send(event);
    },
  };
  const register = (controller) => {
    controller?.signal.addEventListener("abort", () => { stopped = true; });
    setAbort(controller);
  };
  try {
    const answer = await runAgentLoop([{ role: "user", content: prompt }], watched, opts, getAbort, register);
    if (stopped) throw new Error("Stopped.");
    if (failure) throw new Error(failure);
    return answer;
  } finally {
    setAbort(null);
  }
}
