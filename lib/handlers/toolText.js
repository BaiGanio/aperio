export function asText(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

export function errText(msg) {
  return { content: [{ type: "text", text: `❌ ${msg}` }], isError: true };
}
