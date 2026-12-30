import express from "express";
import { join } from "node:path";
import { isInside, isSecretFile, realpathSafe } from "../routes/paths.js";

function decodePath(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

export function serveInside(dir, { isRefused = isSecretFile } = {}) {
  const serve = express.static(dir, { index: false, redirect: false });
  return async (req, res, next) => {
    try {
      const path = decodePath(req.path);
      if (path === null) return res.sendStatus(404);
      const [root, real] = await Promise.all([realpathSafe(dir), realpathSafe(join(dir, path))]);
      if (!isInside(real, root) || isRefused(real)) return res.sendStatus(404);
      return serve(req, res, next);
    } catch (err) {
      return next(err);
    }
  };
}
