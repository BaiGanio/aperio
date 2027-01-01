import "#require-box";

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "compare") {
    const { compareModels } = await import("./local-compare.js");
    return compareModels(rest);
  }
  const { withEngine } = await import("./with-engine.js");
  const { resolveProvider, resolvePerfProfile } = await import("../lib/providers/index.js");
  const { runBenchmark, formatReport } = await import("../lib/helpers/localBench.js");

  console.log("Starting a separate local AI engine…");
  await withEngine(async () => {
    const provider = resolveProvider({ name: "llamacpp" });
    const profile = resolvePerfProfile();
    const requestModel = provider.requestModel || provider.model;
    const servedCtx = process.env.LLAMACPP_SERVE_CTX ? parseInt(process.env.LLAMACPP_SERVE_CTX, 10) : null;

    console.log(`Benchmarking ${provider.model} (profile=${profile})…\n`);
    const result = await runBenchmark({
      baseURL: provider.llamacppBaseURL,
      model: requestModel,
      profile,
      servedCtx,
    });

    console.log(formatReport(result));
  });
}

main().catch((err) => {
  console.error(`\nlocal:bench failed: ${err.message}`);
  process.exit(1);
});
