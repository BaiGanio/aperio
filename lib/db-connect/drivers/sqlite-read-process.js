import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import Database from "better-sqlite3";
import { readRows } from "./sqlite-read.js";

function answer(job) {
  let db;
  try {
    db = new Database(job.file, { readonly: true, fileMustExist: true });
    return { result: readRows(db, job.sql, job.params, job.limit) };
  } catch (err) {
    return { error: { message: err.message, code: err.code } };
  } finally {
    db?.close();
  }
}

function serve() {
  const reply = (message) => process.send(message, () => process.exit(0));
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
  process.once("message", (job) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: job });
    worker.once("message", reply);
    worker.once("error", (err) => reply({ error: { message: err.message, code: err.code } }));
  });
}

if (isMainThread) serve();
else parentPort.postMessage(answer(workerData));
