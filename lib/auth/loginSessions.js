import { randomBytes } from "crypto";
import { readCookie } from "../helpers/cookies.js";

export const SESSION_COOKIE = "__Host-aperio_session";

const MAX_SESSIONS = 100;
const sessions = new Map();

function dropExpired() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
}

const sessionId = (req) => readCookie(req.headers?.cookie, SESSION_COOKIE);

export function openSession({ idToken, lifetimeMs }) {
  dropExpired();
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  const id = randomBytes(32).toString("base64url");
  sessions.set(id, { idToken, expiresAt: Date.now() + lifetimeMs });
  return id;
}

export function hasSession(req) {
  const id = sessionId(req);
  const session = sessions.get(id);
  if (!session) return false;
  if (session.expiresAt > Date.now()) return true;
  sessions.delete(id);
  return false;
}

export function closeSession(req) {
  const id = sessionId(req);
  const idToken = sessions.get(id)?.idToken ?? null;
  sessions.delete(id);
  return idToken;
}
