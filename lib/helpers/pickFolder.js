import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);
const TITLE = "Select a folder for Aperio";
const DIALOG = { timeout: 60_000 };
const LINUX_DIALOGS = [
  `zenity --file-selection --directory --title="${TITLE}"`,
  `kdialog --getexistingdirectory "$HOME" --title "${TITLE}"`,
];
const WINDOWS_DIALOG = [
  "Add-Type -AssemblyName System.Windows.Forms;",
  "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
  `$d.Description = '${TITLE}';`,
  "if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }",
].join(" ");

async function pickOnMac(run) {
  try {
    const { stdout } = await run(`osascript -e 'POSIX path of (choose folder with prompt "${TITLE}")'`, DIALOG);
    return stdout.trim().replace(/\/$/, "");
  } catch (err) {
    if (/-128/.test(err.stderr ?? "")) return null;
    throw err;
  }
}

async function pickOnLinux(run) {
  for (const command of LINUX_DIALOGS) {
    try {
      return (await run(command, DIALOG)).stdout.trim();
    } catch (err) {
      if (err.code === 1) return null;
      if (err.code !== 127 && !/not found|command/i.test(err.message)) throw err;
    }
  }
  throw Object.assign(new Error("No folder picker available (install zenity or kdialog)"), { status: 501 });
}

async function pickOnWindows(run) {
  return (await run(`powershell -NoProfile -Command "${WINDOWS_DIALOG}"`, DIALOG)).stdout.trim();
}

const PICKERS = { darwin: pickOnMac, linux: pickOnLinux, win32: pickOnWindows };

export async function pickFolder({ platform = process.platform, run = execAsync } = {}) {
  const pick = PICKERS[platform];
  if (!pick) throw new Error(`Unsupported platform: ${platform}`);
  return (await pick(run)) || null;
}
