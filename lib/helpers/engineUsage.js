const PROCESS_LIST_COMMAND = "LC_ALL=C ps -axo pid=,ppid=,rss=,time=,comm=";
const PROCESS_LIST_OPTIONS = { timeout: 1500, maxBuffer: 8 * 1024 * 1024 };
const PROCESS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(.+?)\s*$/;
const ENGINE_COMMAND = /(?:^|\/)llama-server$/;
const SECONDS_PER_DAY = 86_400;

export function parseProcessRows(stdout) {
  return String(stdout).split("\n").flatMap(line => {
    const match = PROCESS_ROW.exec(line);
    if (!match) return [];
    const [, pid, ppid, rssKb, days, clock, command] = match;
    const clockSeconds = clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
    return [{
      pid: Number(pid),
      ppid: Number(ppid),
      rssKb: Number(rssKb),
      cpuSeconds: Number(days ?? 0) * SECONDS_PER_DAY + clockSeconds,
      command,
    }];
  });
}

export function processTreePids(rootPid, rows) {
  const owned = new Set([Number(rootPid)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { pid, ppid } of rows) {
      if (owned.has(ppid) && !owned.has(pid)) { owned.add(pid); changed = true; }
    }
  }
  return owned;
}

function cpuPercent(previous, tree, at) {
  const elapsedSeconds = (at - previous.at) / 1000;
  if (elapsedSeconds <= 0) return null;
  const usedSeconds = tree.reduce(
    (total, { pid, cpuSeconds }) => total + Math.max(0, cpuSeconds - (previous.cpuSeconds.get(pid) ?? 0)), 0);
  return Math.round(usedSeconds / elapsedSeconds * 100);
}

export function createEngineUsageReader({ execImpl, getEnginePid, platform = process.platform, now = Date.now }) {
  let previous = null;

  async function readTree() {
    if (platform === "win32") return null;
    const rootPid = await getEnginePid();
    if (!rootPid) return null;
    const { stdout } = await execImpl(PROCESS_LIST_COMMAND, PROCESS_LIST_OPTIONS);
    const rows = parseProcessRows(stdout);
    if (!rows.some(({ pid }) => pid === rootPid)) return null;
    const pids = processTreePids(rootPid, rows);
    const tree = rows.filter(({ pid }) => pids.has(pid));
    return tree.some(({ command }) => ENGINE_COMMAND.test(command)) ? { rootPid, tree } : null;
  }

  return async function readEngineUsage() {
    const found = await readTree().catch(() => null);
    if (!found) { previous = null; return null; }
    const { rootPid, tree } = found;
    const at = now();
    const cpu = previous?.rootPid === rootPid ? cpuPercent(previous, tree, at) : null;
    previous = { rootPid, at, cpuSeconds: new Map(tree.map(({ pid, cpuSeconds }) => [pid, cpuSeconds])) };
    return { cpu, rss: Math.round(tree.reduce((total, { rssKb }) => total + rssKb, 0) / 1024) };
  };
}
