import { SHORTEST_INTERVAL_MS } from "../workers/interval-clock.js";
import { buildBackgroundJobSpec } from "./job-spec.js";

const OWN_TOOL_PROVIDER = "codex";

const isSet = (list) => Array.isArray(list) && list.length > 0;
const refuse = (why) => { throw new TypeError(`Invalid background job limits: ${why}`); };
const specOf = (job) => (job.spec ? buildBackgroundJobSpec(job) : null);

export function jobEnforcement(job) {
  const spec = specOf(job);
  const filesystem = isSet(spec?.filesystem.read) || isSet(spec?.filesystem.write);
  const memory = isSet(spec?.memoryScopes);
  return filesystem || memory ? { filesystem, memory } : false;
}

export const jobTimeoutMs = (job) => job.timeoutMs ?? specOf(job)?.timeoutMs ?? null;

export function assertJobTrigger({ trigger }) {
  if (trigger?.kind !== "interval") return;
  if (!Number.isSafeInteger(trigger.everyMs) || trigger.everyMs < SHORTEST_INTERVAL_MS) {
    refuse(`trigger.everyMs must be a whole number of milliseconds, ${SHORTEST_INTERVAL_MS} or more.`);
  }
}

export function assertJobLimits(job, providerName) {
  const spec = specOf(job);
  if (!spec) return;
  const { mode, allowEdit, timeoutMs } = spec.interruptPolicy;
  if (mode !== "default" || !allowEdit || timeoutMs !== null) refuse("interruptPolicy does not work for background jobs. Remove it.");
  if (isSet(spec.filesystem.execute)) refuse("filesystem.execute does not work for background jobs. Remove it.");
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const outside = spec.toolAllowlist && steps.find(({ tool }) => !spec.toolAllowlist.includes(tool));
  if (outside) refuse(`the step "${outside.tool}" is not in toolAllowlist.`);
  const provider = providerName ?? spec.provider.name;
  if (!steps.length && provider === OWN_TOOL_PROVIDER && (spec.toolAllowlist || jobEnforcement(job))) {
    refuse(`the "${OWN_TOOL_PROVIDER}" provider uses its own tools, so toolAllowlist, filesystem and memoryScopes cannot limit it. Choose another provider.`);
  }
}
