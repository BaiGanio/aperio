// Loader hook to redirect @anthropic-ai/claude-agent-sdk to the mock.
// Used via module.register() in the test setup.

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@anthropic-ai/claude-agent-sdk") {
    return {
      shortCircuit: true,
      url: new URL("./claude-agent-sdk.js", import.meta.url).href,
    };
  }
  return nextResolve(specifier, context);
}
