import { ensureLlamaCpp, stopLlamaCpp } from "../lib/helpers/startLlamaCpp.js";
import { registerRunnerCleanup } from "./model-tier-bench/process.js";

export async function withEngine(work, { start = ensureLlamaCpp, stop = stopLlamaCpp, onSignal = registerRunnerCleanup } = {}) {
  onSignal({ cleanup: () => stop() });
  try {
    if (await start() === false) throw new Error("the local AI engine did not start");
    return await work();
  } finally {
    await stop();
  }
}
