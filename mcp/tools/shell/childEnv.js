const PASS_THROUGH = new Set([
  "PATH", "PATHEXT", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "TZ",
  "TMPDIR", "TEMP", "TMP",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "HOMEDRIVE", "HOMEPATH", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
  "COMMONPROGRAMFILES", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
]);

const passes = (name) => PASS_THROUGH.has(name.toUpperCase()) || /^LC_[A-Z]+$/.test(name);

export function scriptChildEnv(parent = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && passes(name)) env[name] = value;
  }
  env.APERIO_AGENT_RUN = "1";
  return env;
}
