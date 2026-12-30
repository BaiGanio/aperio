import express from "express";

const OWN_LIMIT = new Set(["/api/data/import", "/api/memories/import"]);

export function jsonBody() {
  const parse = express.json({ limit: "256kb", verify: (req, _res, buf) => { req.rawBody = buf; } });
  return (req, res, next) => {
    const path = req.path.toLowerCase().replace(/\/+$/, "");
    return OWN_LIMIT.has(path) ? next() : parse(req, res, next);
  };
}
