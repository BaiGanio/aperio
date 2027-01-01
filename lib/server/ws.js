import { WebSocketServer, WebSocket } from "ws";
import logger from "../helpers/logger.js";
import { onSessionEnd } from "../auth/loginSessions.js";
import { isAuthorized } from "../helpers/authGuard.js";
import { wsMaxPayloadBytes } from "../helpers/attachmentLimits.js";

const DEFAULT_PING_INTERVAL_MS = 30_000;

export function createWsServer({
  httpServer,
  allowedHosts,
  makeWsHandler,
  agent,
  roundtable,
  store,
  isShuttingDown,
  onPathsChanged,
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
}) {
  const verifyClient = ({ origin, req }, cb) => {
    if (origin) {
      try {
        const { hostname } = new URL(origin);
        if (!allowedHosts.has(hostname.toLowerCase())) return cb(false, 403, "Forbidden");
      } catch {
        return cb(false, 400, "Bad Request");
      }
    }
    if (!isAuthorized(req)) return cb(false, 401, "Unauthorized");
    cb(true);
  };

  const wss = new WebSocketServer({
    server: httpServer,
    verifyClient,
    maxPayload: wsMaxPayloadBytes(),
  });

  wss.on("connection", (ws, { url, headers }) => {
    ws.isAlive = true;
    ws.stillAuthorized = () => isAuthorized({ url, headers });
    ws.on("pong", () => { ws.isAlive = true; });
    ws.on("error", (err) => logger.warn(`[ws] connection closed after an error: ${err.message}`));
  });

  const cutSignedOut = () => {
    for (const ws of wss.clients) {
      if (ws.stillAuthorized?.() === false) ws.terminate();
    }
  };
  const offSessionEnd = onSessionEnd(cutSignedOut);

  const pingSweep = () => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false || ws.stillAuthorized?.() === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { ws.terminate(); }
    }
  };

  const pingTimer = setInterval(pingSweep, pingIntervalMs);
  pingTimer.unref?.();
  wss.on("close", () => {
    clearInterval(pingTimer);
    offSessionEnd();
  });

  const liveClientCount = () => {
    let n = 0;
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) n++;
    }
    return n;
  };

  wss.on("connection", makeWsHandler({
    agent, roundtable,
    store, isShuttingDown, onPathsChanged,
  }));

  const broadcastToClients = (msg) => {
    const data = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try { client.send(data); } catch { /* dead socket */ }
      }
    }
  };

  return {
    wss,
    broadcastToClients,
    liveClientCount,
    _verifyClient: verifyClient,
    _pingSweep: pingSweep,
    _pingTimer: pingTimer,
  };
}
