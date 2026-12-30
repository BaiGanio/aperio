import "#require-box";
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { WebSocket } from "ws";
import { startFakeOidc } from "../../helpers/fake-oidc.js";
import { loginClient } from "../../helpers/login-client.js";

const SECRET = "fake-client-secret";
const runtimeRoot = mkdtempSync(join(tmpdir(), "aperio-logout-"));
const ENV = {
  APERIO_REQUIRE_AUTH: "on",
  APERIO_PUBLIC_URL: "https://aperio.test",
  APERIO_OIDC_CLIENT_ID: "aperio-web",
  APERIO_OIDC_CLIENT_SECRET: SECRET,
  APERIO_RUNTIME_ROOT: runtimeRoot,
  APERIO_NO_LLAMA_LOG: "1",
};
const KEYS = [...Object.keys(ENV), "APERIO_OIDC_ISSUER", "APERIO_AUTH_TOKEN"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const FINISHED_TURNS = 3;

let idp;
let server;
let wsServer;
let getSession;
const turn = { count: 0, controller: null };
let hangingTurnStarted;
const hanging = new Promise((resolve) => { hangingTurnStarted = resolve; });

const { call, signIn } = loginClient({ idp: () => idp, port: () => server.address().port });

const agent = {
  provider: { name: "deepseek", model: "deepseek-flash", contextWindow: 128000 },
  callTool: async () => "OK",
  handleRememberIntent: async () => {},
  fetchMemories: async () => ({ raw: "", parsed: [] }),
  buildGreeting: async () => ({ memCtx: "", preloadedMemCount: 0, staticGreeting: "Hi" }),
  warmCache: async () => false,
  mcpTools: [],
  alwaysOnSkillNames: [],
  async runAgentLoop(messages, _emitter, _opts, _getAbort, setAbort) {
    turn.count += 1;
    if (turn.count <= FINISHED_TURNS) {
      messages.push({ role: "assistant", content: `Answer ${turn.count} about the deploy pipeline on the Pi.` });
      return "";
    }
    turn.controller = new AbortController();
    setAbort(turn.controller);
    hangingTurnStarted();
    await new Promise((_resolve, reject) => {
      turn.controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  },
};

before(async () => {
  idp = await startFakeOidc({ clientId: "aperio-web", clientSecret: SECRET, redirectUris: ["https://aperio.test/auth/callback"] });
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, ENV, { APERIO_OIDC_ISSUER: idp.issuer });
  const [{ createAuthGuard }, { createWsServer }, { makeWsHandler }, sessions] = await Promise.all([
    import("../../../lib/helpers/authGuard.js"),
    import("../../../lib/server/ws.js"),
    import("../../../lib/emitters/handlers/wsHandler.js"),
    import("../../../lib/helpers/sessions.js"),
  ]);
  getSession = sessions.getSession;
  const app = express();
  app.use(createAuthGuard());
  app.use((_req, res) => res.send("app"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  wsServer = createWsServer({
    httpServer: server,
    allowedHosts: new Set(["aperio.test"]),
    makeWsHandler: (deps) => makeWsHandler({ ...deps, varRoot: runtimeRoot }),
    agent,
    roundtable: null,
    store: { listAll: async () => [] },
    isShuttingDown: () => false,
    pingIntervalMs: 60_000,
  });
});

after(async () => {
  wsServer?.wss.close();
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  await idp?.stop();
  if (runtimeRoot) rmSync(runtimeRoot, { recursive: true, force: true });
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function openChat(cookie) {
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/`, { headers: { host: "aperio.test", cookie } });
  const events = [];
  const waiters = [];
  socket.on("message", (raw) => {
    const event = JSON.parse(raw);
    events.push(event);
    for (const waiter of waiters.splice(0)) waiter();
  });
  const closed = new Promise((resolve) => socket.on("close", resolve));
  async function next(match) {
    for (;;) {
      const found = events.find(match);
      if (found) return found;
      await new Promise((resolve) => waiters.push(resolve));
    }
  }
  return { socket, closed, next, send: (msg) => socket.send(JSON.stringify(msg)) };
}

async function waitFor(check, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
}

function closedSoon(chat) {
  return Promise.race([chat.closed, new Promise((_r, reject) => setTimeout(() => reject(new Error("socket stayed open")), 2000))]);
}

async function openChats(...cookies) {
  const chats = cookies.map(openChat);
  await Promise.all(chats.map((chat) => chat.next((e) => e.type === "session_created")));
  return chats;
}

test("sign-out closes every chat of that session at once, and no other chat", async () => {
  const [mine, other] = [await signIn(), await signIn()];
  const [one, two, stays] = await openChats(mine.cookie, mine.cookie, other.cookie);
  await call("/auth/logout", { headers: { cookie: mine.cookie, "sec-fetch-site": "same-origin" } });
  assert.deepEqual(await Promise.all([closedSoon(one), closedSoon(two)]), [1006, 1006]);
  assert.equal(stays.socket.readyState, WebSocket.OPEN);
  stays.socket.close();
  await stays.closed;
});

test("a message after the session ran out is not handled", async () => {
  const { cookie } = await signIn();
  const [chat] = await openChats(cookie);
  const before = turn.count;
  const later = Date.now() + 13 * 3_600_000;
  const clock = mock.method(Date, "now", () => later);
  try {
    chat.send({ type: "chat", text: "Is anyone still there?", turnId: "late" });
    assert.equal(await closedSoon(chat), 1006);
  } finally {
    clock.mock.restore();
  }
  assert.equal(turn.count, before);
});

test("sign-out mid-answer cuts the chat socket, stops the answer and saves the long chat", async () => {
  const { cookie } = await signIn();
  const chat = openChat(cookie);
  const { id } = await chat.next((e) => e.type === "session_created");

  for (let i = 1; i <= FINISHED_TURNS; i++) {
    chat.send({ type: "chat", text: `Question ${i}: how does the deploy webhook check the signature?`, turnId: `t${i}` });
    await chat.next((e) => e.type === "turn_complete" && e.turnId === `t${i}`);
  }
  const lastQuestion = "Question 4: explain the Recreate strategy for the pod in detail";
  chat.send({ type: "chat", text: lastQuestion, turnId: "t4" });
  await hanging;

  const logout = await call("/auth/logout", { headers: { cookie, "sec-fetch-site": "same-origin" } });
  assert.equal(logout.status, 302);

  assert.equal(await closedSoon(chat), 1006, "the server cut the socket");
  assert.ok(await waitFor(() => turn.controller.signal.aborted), "the running answer was stopped");

  const session = await waitFor(() => getSession(id)?.endedAt && getSession(id));
  const userTexts = session.messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content));
  assert.equal(userTexts.length, FINISHED_TURNS + 1);
  assert.ok(userTexts.some((text) => text.includes(lastQuestion)), "the cut question is saved");
  assert.equal(wsServer.liveClientCount(), 0);

  const again = await call("/api/x", { headers: { cookie } });
  assert.equal(again.status, 401);
});
