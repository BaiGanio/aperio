import { watchFailure } from "../emitters/watchFailure.js";

export async function askModel(runAgentLoop, prompt, { emitter, opts, getAbort = () => null, setAbort = () => {} }) {
  let stopped = false;
  const watched = watchFailure(emitter);
  const register = (controller) => {
    controller?.signal.addEventListener("abort", () => { stopped = true; });
    setAbort(controller);
  };
  try {
    const answer = await runAgentLoop([{ role: "user", content: prompt }], watched.emitter, opts, getAbort, register);
    if (stopped) throw new Error("Stopped.");
    if (watched.failure) throw new Error(watched.failure);
    return answer;
  } finally {
    setAbort(null);
  }
}
