import { randomBytes } from "crypto";
import { readCookie } from "../helpers/cookies.js";

export const SESSION_COOKIE = "__Host-aperio_session";
export const LOCAL_SESSION_COOKIE = "aperio_session";

const MAX_SESSIONS = 100;
const sessions = new Map();
const endListeners = new Set();

export function onSessionEnd(listener) {
  endListeners.add(listener);
  return () => endListeners.delete(listener);
}

function endSession(id) {
  if (sessions.delete(id)) endListeners.forEach((listener) => listener());
}

function dropExpired() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
}

function sessionId(req) {
  const cookies = req.headers?.cookie;
  return readCookie(cookies, SESSION_COOKIE) ?? readCookie(cookies, LOCAL_SESSION_COOKIE);
}

export function openSession({ idToken, lifetimeMs }) {
  dropExpired();
  if (sessions.size >= MAX_SESSIONS) endSession(sessions.keys().next().value);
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
  endSession(id);
  return idToken;
}
