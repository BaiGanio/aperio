const PROVIDERS_WITH_SESSIONS = new Set(["codex", "claude-code"]);

export const keepsProviderSession = provider => PROVIDERS_WITH_SESSIONS.has(provider?.name);

export function openProviderSession({ opts, providerName, state, getProviderSessionId, updateProviderSessionId }) {
  const isolated = opts.isolatedProviderSession === true;
  const chatId = opts.aperioSessionId;
  const key = opts.providerSessionKey || providerName;
  const savedId = () => chatId ? getProviderSessionId?.(chatId, key) : state?.sessionId;
  return {
    isolated,
    resumeId: isolated ? null : savedId() ?? null,
    remember(id) {
      if (isolated) return;
      if (chatId) updateProviderSessionId?.(chatId, key, id);
      else if (state) state.sessionId = id;
    },
  };
}

export function continuedByOther(session, provider) {
  if (!keepsProviderSession(provider)) return false;
  const last = session.messages?.findLast(message => message.role === "assistant" && message.provider);
  return Boolean(last) && last.provider !== provider.name;
}
