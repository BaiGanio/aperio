import { fork } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeRow } from "./normalizeRow.js";

const READ_PROCESS = fileURLToPath(new URL("./sqlite-read-process.js", import.meta.url));
const CHILD_ENV = ["PATH", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP"];

const childEnv = () => Object.fromEntries(CHILD_ENV.filter((name) => process.env[name]).map((name) => [name, process.env[name]]));

export function readRows(db, sql, params, limit) {
  const stmt = db.prepare(sql);
  let columns = [];
  try { columns = stmt.columns().map((column) => column.name); } catch {}
  const rows = [];
  let truncated = false;
  for (const row of stmt.iterate(...params)) {
    if (rows.length >= limit) { truncated = true; break; }
    rows.push(normalizeRow(row));
  }
  if (!columns.length && rows.length) columns = Object.keys(rows[0]);
  return { columns, rows, rowCount: rows.length, truncated };
}

export function readInProcess({ file, sql, params, limit, timeoutMs }) {
  return new Promise((done, fail) => {
    const child = fork(READ_PROCESS, [], {
      env: childEnv(),
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const settle = (finish, value) => {
      clearTimeout(timer);
      child.removeAllListeners();
      child.on("error", () => {});
      child.kill("SIGKILL");
      finish(value);
    };
    const timer = setTimeout(() => settle(fail, Object.assign(
      new Error(`the query was stopped at the time limit of ${timeoutMs / 1000} s. Read fewer rows, or add a WHERE.`),
      { userFacing: true },
    )), timeoutMs);
    child.once("message", ({ result, error }) => (error
      ? settle(fail, Object.assign(new Error(error.message), { code: error.code }))
      : settle(done, result)));
    child.once("error", (err) => settle(fail, err));
    child.once("exit", (code, signal) => settle(fail, new Error(`the read process ended early (${signal ?? code})`)));
    child.send({ file: resolve(file), sql, params, limit }, (err) => { if (err) settle(fail, err); });
  });
}
