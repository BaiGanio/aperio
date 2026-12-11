import express from "express";
import logger from "../helpers/logger.js";
import { readCookie } from "../helpers/cookies.js";
import { parseHostHeader } from "../helpers/netGuard.js";
import { closeSession, openSession, SESSION_COOKIE } from "./loginSessions.js";
import { CALLBACK_PATH } from "./oidcClient.js";

export const ATTEMPT_COOKIE = "__Host-aperio_login";
export const LOGIN_HEADER = "X-Aperio-Login";

const ATTEMPT_MS = 10 * 60 * 1000;
const MAX_RETURN_PATH = 1024;
const COOKIE_FLAGS = { path: "/", httpOnly: true, secure: true, sameSite: "lax" };

export function safeReturnPath(raw) {
  if (typeof raw !== "string" || raw.length > MAX_RETURN_PATH || !/^\/(?![/\\])/.test(raw)) return "/";
  if (!URL.canParse(raw, "https://aperio.invalid")) return "/";
  const url = new URL(raw, "https://aperio.invalid");
  if (url.hostname !== "aperio.invalid" || url.pathname.startsWith("//")) return "/";
  if (url.pathname.toLowerCase().startsWith("/auth/")) return "/";
  return url.pathname + url.search;
}

const packAttempt = (attempt) => Buffer.from(JSON.stringify(attempt)).toString("base64url");

function readAttempt(req) {
  try {
    const attempt = JSON.parse(Buffer.from(readCookie(req.headers.cookie, ATTEMPT_COOKIE) ?? "", "base64url"));
    return attempt?.state && attempt.nonce && attempt.verifier ? attempt : null;
  } catch {
    return null;
  }
}

function wantsPage(req) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (req.path.toLowerCase().startsWith("/api/")) return false;
  const target = req.get("sec-fetch-dest");
  return !target || target === "document";
}

function sendNotice(res, status, text, link) {
  res.status(status).type("html").send(
    `<!doctype html><meta charset="utf-8"><title>Aperio</title><p>${text}</p><p><a href="${link.href}">${link.label}</a></p>`,
  );
}

const TRY_AGAIN = { href: "/", label: "Try again" };
const SIGN_OUT = { href: "/auth/logout", label: "Sign out" };

export function createLoginGate({ settings, client, isAuthorized }) {
  const { publicOrigin, publicHost, sessionMs } = settings;
  const router = express.Router();

  async function sendToLogin(req, res) {
    const returnTo = safeReturnPath(req.originalUrl);
    if (parseHostHeader(req.headers.host) !== publicHost) return res.redirect(publicOrigin + returnTo);
    let login;
    try {
      login = await client.startLogin();
    } catch (err) {
      logger.warn(`[login] the login server does not answer: ${err.message}`);
      return sendNotice(res, 503, "The login server does not answer.", TRY_AGAIN);
    }
    res.cookie(ATTEMPT_COOKIE, packAttempt({ ...login.attempt, returnTo }), { ...COOKIE_FLAGS, maxAge: ATTEMPT_MS });
    res.redirect(login.url);
  }

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-cache");
    next();
  });

  router.get(CALLBACK_PATH, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.clearCookie(ATTEMPT_COOKIE, COOKIE_FLAGS);
    const attempt = readAttempt(req);
    let login;
    try {
      if (!attempt) throw new Error("no login attempt in this browser");
      login = await client.finishLogin(new URL(publicOrigin + req.originalUrl), attempt);
    } catch (err) {
      logger.warn(`[login] sign-in failed: ${err.message}`);
      return sendNotice(res, 400, "The sign-in did not work.", TRY_AGAIN);
    }
    if (!login.allowed) {
      logger.warn("[login] a signed-in person without the Aperio role was refused");
      return sendNotice(res, 403, "Your account cannot use Aperio.", SIGN_OUT);
    }
    const id = openSession({ idToken: login.idToken, lifetimeMs: sessionMs });
    res.cookie(SESSION_COOKIE, id, { ...COOKIE_FLAGS, maxAge: sessionMs });
    res.redirect(publicOrigin + safeReturnPath(attempt.returnTo));
  });

  router.get("/auth/logout", async (req, res) => {
    const from = req.get("sec-fetch-site");
    if (from && from !== "same-origin" && from !== "none") return res.status(403).json({ error: "forbidden" });
    res.setHeader("Cache-Control", "no-store");
    const idToken = closeSession(req);
    res.clearCookie(SESSION_COOKIE, COOKIE_FLAGS);
    try {
      res.redirect(await client.logoutUrl(idToken));
    } catch (err) {
      logger.warn(`[login] the login server does not answer: ${err.message}`);
      sendNotice(res, 503, "You are signed out of Aperio. The login server does not answer.", TRY_AGAIN);
    }
  });

  router.use((req, res, next) => {
    if (isAuthorized(req) || req.path === "/api/github/webhook") return next();
    res.setHeader("Cache-Control", "no-store");
    if (wantsPage(req)) return sendToLogin(req, res);
    res.setHeader(LOGIN_HEADER, "required");
    res.status(401).json({ error: "unauthorized" });
  });

  return router;
}
