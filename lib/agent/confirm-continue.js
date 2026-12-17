import { SYNTHETIC_USER } from "./tool-profiles.js";

export function confirmedActionNote(tool) {
  return {
    role: "user",
    content:
      `The user approved the pending \`${tool}\` action and Aperio ran it. Its result is in the message above. ` +
      "Continue the task from where you stopped. Do not run this action again. " +
      "If the task is already done, say so in one short line.",
    [SYNTHETIC_USER]: true,
  };
}
