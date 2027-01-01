import logger from "../helpers/logger.js";

export async function runStep(name, work) {
  try {
    await work();
  } catch (err) {
    logger.warn(`[shutdown] ${name}: ${err.message}`);
  }
}

export function createCleanupList() {
  const steps = [];
  return {
    add(name, work) { steps.push([name, work]); },
    async run() {
      while (steps.length) {
        const [name, work] = steps.pop();
        await runStep(name, work);
      }
    },
  };
}
