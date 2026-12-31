export function makeWsEmitter(ws, opts = {}) {
  const { agentId = null, persona = null, cost = null } = opts;
  const tagged = agentId != null || persona != null;
  return {
    send(obj) {
      const payload = tagged
        ? {
            ...obj,
            agent_id: obj.agent_id ?? agentId,
            persona:  obj.persona  ?? persona,
            ...(cost && obj.type === "stream_end" ? { cost } : {}),
          }
        : obj;
      ws.send(JSON.stringify(payload));
    },
  };
}
