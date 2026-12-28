export function visionRoute(env = process.env) {
  const kind = String(env.VISION_PROVIDER ?? "").trim().toLowerCase();
  if (kind === "off") return { kind: "off" };
  if (kind !== "cloud") return { kind: "local" };
  return {
    kind: "cloud",
    baseUrl: String(env.VISION_BASE_URL ?? "").trim().replace(/\/+$/, ""),
    apiKey: String(env.VISION_API_KEY ?? "").trim(),
    model: String(env.VISION_MODEL ?? "").trim(),
  };
}

export function usesLocalVision(env = process.env) {
  return visionRoute(env).kind === "local";
}

export function missingCloudVisionSettings(route) {
  return [["VISION_BASE_URL", route.baseUrl], ["VISION_MODEL", route.model]]
    .filter(([, value]) => !value)
    .map(([key]) => key);
}
