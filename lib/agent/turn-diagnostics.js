import { isLocalProvider, recommendPerfFix, resolvePerfProfile, SLOW_GEN_TPS } from "../providers/index.js";

const SLOW_TURN_EVIDENCE = 3;

export function createTurnEvidence() {
  const byMessages = new WeakMap();
  return {
    forTurn(messages, { name, model }) {
      const known = byMessages.get(messages);
      const goesOn = known?.name === name && known.model === model && messages.includes(known.lastMessage);
      const evidence = goesOn ? known : {
        name, model, noToolStreak: 0, toolWarningEmitted: false, slowTurnStreak: 0, slowTurnWarningEmitted: false,
      };
      evidence.lastMessage = messages.at(-1);
      byMessages.set(messages, evidence);
      return evidence;
    },
  };
}

export function checkNoToolUse({ evidence, provider, emitter, finalText, toolCallCount, answerArtifactCount = 0, noTools, hadMutationToolOffered = false }) {
  if (noTools) return;
  if (toolCallCount > 0 || answerArtifactCount > 0) {
    evidence.noToolStreak = 0;
    return;
  }
  if (!hadMutationToolOffered) return;
  const proseWithCode =
    toolCallCount === 0 &&
    answerArtifactCount === 0 &&
    typeof finalText === "string" &&
    finalText.includes("```");
  if (!proseWithCode) return;
  evidence.noToolStreak += 1;
  if (evidence.noToolStreak >= 2 && !evidence.toolWarningEmitted) {
    evidence.toolWarningEmitted = true;
    emitter.send({ type: "no_tool_use_detected", model: provider.model });
  }
}

export function checkSlowTurn({ evidence, timings, provider, emitter }) {
  if (!isLocalProvider(provider.name)) return;
  const genTps = timings?.predicted_per_second;
  if (typeof genTps !== "number" || !Number.isFinite(genTps)) return;
  if (genTps >= SLOW_GEN_TPS) {
    evidence.slowTurnStreak = 0;
    return;
  }
  evidence.slowTurnStreak += 1;
  if (evidence.slowTurnStreak >= SLOW_TURN_EVIDENCE && !evidence.slowTurnWarningEmitted) {
    evidence.slowTurnWarningEmitted = true;
    const hint = recommendPerfFix({ genTps, profile: resolvePerfProfile() });
    emitter.send({
      type: "slow_local_turn_detected",
      model: provider.model,
      genTps: Math.round(genTps * 10) / 10,
      hint,
    });
  }
}
