import { AsyncLocalStorage } from "node:async_hooks";
import { CLOUD_CALL } from "../lib/helpers/cloudCall.js";

const calls = new AsyncLocalStorage();

export const servesCloudModel = () => calls.getStore()?.cloud === true;

export const callSignal = () => calls.getStore()?.signal;

export function callDeadline(timeoutMs) {
  return AbortSignal.any([AbortSignal.timeout(timeoutMs), callSignal()].filter(Boolean));
}

export function whenCallStops(onStop) {
  const signal = callSignal();
  if (signal?.aborted) onStop();
  else signal?.addEventListener("abort", onStop, { once: true });
  return () => signal?.removeEventListener("abort", onStop);
}

export function trackCalls(server) {
  const registerTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) =>
    registerTool(name, config, (...args) => {
      const extra = args.at(-1);
      return calls.run({ cloud: extra?._meta?.[CLOUD_CALL] === true, signal: extra?.signal }, () => handler(...args));
    });
}
