let launchEnv = null;

export function rememberLaunchEnv() {
  launchEnv = { ...process.env };
}

export function envAtLaunch() {
  return { ...(launchEnv ?? process.env) };
}
