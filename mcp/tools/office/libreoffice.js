import { spawn } from "child_process";
import { existsSync, rmSync } from "fs";
import { cp, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { pathToFileURL } from "url";
import { scriptChildEnv } from "../shell/childEnv.js";
import { collectOutput } from "../shell.js";
import { groupOptions } from "../shell/childGroup.js";
import { callSignal } from "../../call-context.js";
import { OFFICE_JOB_TIMEOUT_MS, OFFICE_SETUP_TIMEOUT_MS } from "../../../lib/helpers/officeTimeouts.js";

const MAC_APP = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
const WIN_APP = "C:\\Program Files\\LibreOffice\\program\\soffice.exe";

const MACRO_URL = (name) => `vnd.sun.star.script:Standard.Module1.${name}?language=Basic&location=application`;
export const MACROS = {
  recalc: MACRO_URL("RecalculateAndSave"),
  accept_changes: MACRO_URL("AcceptAllTrackedChanges"),
};

const MODULE1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">
Sub RecalculateAndSave()
  ThisComponent.calculateAll()
  ThisComponent.store()
  ThisComponent.close(True)
End Sub

Sub AcceptAllTrackedChanges()
  Dim document As Object
  Dim dispatcher As Object
  document = ThisComponent.CurrentController.Frame
  dispatcher = createUnoService("com.sun.star.frame.DispatchHelper")
  dispatcher.executeDispatch(document, ".uno:AcceptAllTrackedChanges", "", 0, Array())
  ThisComponent.store()
  ThisComponent.close(True)
End Sub
</script:module>`;

export function findSoffice({ env = process.env, exists = existsSync, platform = process.platform } = {}) {
  const names = platform === "win32" ? ["soffice.exe"] : ["soffice", "libreoffice"];
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  const bundled = platform === "darwin" ? MAC_APP : platform === "win32" ? WIN_APP : null;
  return bundled && exists(bundled) ? bundled : null;
}

const profileArg = (dir) => `-env:UserInstallation=${pathToFileURL(dir).href}`;

async function runSoffice(soffice, args, profile, timeoutMs) {
  const env = { ...scriptChildEnv(), SAL_USE_VCLPLUGIN: "svp", TMPDIR: profile };
  let child;
  try {
    child = spawn(soffice, [profileArg(profile), "--headless", "--norestore", ...args], { stdio: ["ignore", "pipe", "pipe"], env, ...groupOptions });
  } catch (spawnError) {
    return { spawnError };
  }
  return collectOutput(child, "office_convert", timeoutMs);
}

let template = null;

async function buildTemplate(soffice) {
  const dir = await mkdtemp(join(tmpdir(), "aperio-lo-profile-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  const init = await runSoffice(soffice, ["--terminate_after_init"], dir, OFFICE_SETUP_TIMEOUT_MS);
  if (init.spawnError) throw init.spawnError;
  const standard = join(dir, "user", "basic", "Standard");
  if (!existsSync(join(standard, "script.xlb"))) {
    throw new Error(`LibreOffice did not create its profile (exit ${init.exitCode}): ${init.stderr || "no output"}`);
  }
  await writeFile(join(standard, "Module1.xba"), MODULE1);
  return dir;
}

function profileTemplate(soffice) {
  template ??= buildTemplate(soffice).catch((err) => {
    template = null;
    throw err;
  });
  return template;
}

let queue = Promise.resolve();

function oneAtATime(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

export function runOfficeJob(soffice, args, { timeoutMs = OFFICE_JOB_TIMEOUT_MS } = {}) {
  return oneAtATime(async () => {
    callSignal()?.throwIfAborted();
    const source = await profileTemplate(soffice);
    callSignal()?.throwIfAborted();
    const profile = await mkdtemp(join(tmpdir(), "aperio-lo-run-"));
    try {
      await cp(source, profile, { recursive: true });
      return await runSoffice(soffice, args, profile, timeoutMs);
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  });
}
