export function useEmbedder(t, provider) {
  const before = process.env.EMBEDDING_PROVIDER;
  process.env.EMBEDDING_PROVIDER = provider;
  t.after(() => {
    if (before === undefined) delete process.env.EMBEDDING_PROVIDER;
    else process.env.EMBEDDING_PROVIDER = before;
  });
}
