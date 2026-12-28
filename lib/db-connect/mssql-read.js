import { maskLiteralsAndComments } from "./placeholders.js";

const STARTS_AS_READ = /^[\s(]*(select|with)\b/i;
const CAN_CHANGE_DATA = new RegExp(
  "\\b(" + [
    "add", "alter", "backup", "begin", "bulk", "checkpoint", "commit", "conversation", "create", "dbcc", "declare",
    "delete", "deny", "drop", "exec", "execute", "grant", "insert", "into", "kill", "merge", "opendatasource",
    "openquery", "openrowset", "receive", "reconfigure", "restore", "revert", "revoke", "rollback", "save", "set",
    "shutdown", "truncate", "update", "updatetext", "use", "waitfor", "writetext",
    "(?:enable|disable)\\s+trigger", "send\\s+on", "next\\s+value\\s+for",
  ].join("|") + ")\\b",
  "i",
);

export function mssqlReadProblem(sql) {
  const code = maskLiteralsAndComments(sql, "mssql");
  if (!STARTS_AS_READ.test(code)) return "SQL Server reads must start with SELECT or WITH.";
  if (code.includes(";")) return "Run ONE read statement at a time on SQL Server.";
  const [word] = code.match(CAN_CHANGE_DATA) ?? [];
  if (word) return `"${word}" is not allowed in a SQL Server read. Put a column with this name in [brackets].`;
  return null;
}
