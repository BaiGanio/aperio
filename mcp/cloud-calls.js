import { AsyncLocalStorage } from "node:async_hooks";
import { CLOUD_CALL } from "../lib/helpers/cloudCall.js";

const cloudCalls = new AsyncLocalStorage();

export const servesCloudModel = () => cloudCalls.getStore() === true;

export function trackCloudCalls(server) {
  const registerTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) =>
    registerTool(name, config, (...args) =>
      cloudCalls.run(args.at(-1)?._meta?.[CLOUD_CALL] === true, () => handler(...args)));
}
