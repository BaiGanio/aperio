import "#require-box";
import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { closeSession, hasSession, onSessionEnd, openSession, SESSION_COOKIE } from "../../../lib/auth/loginSessions.js";

const withCookie = (id) => ({ headers: { cookie: `other=1; ${SESSION_COOKIE}=${id}` } });

afterEach(() => mock.timers.reset());

describe("login sessions", () => {
  test("a new session is valid and its id is hard to guess", () => {
    const id = openSession({ idToken: "t", lifetimeMs: 1000 });
    assert.ok(id.length >= 43);
    assert.equal(hasSession(withCookie(id)), true);
  });

  test("no cookie, a wrong cookie and broken encoding are not a session", () => {
    assert.equal(hasSession({ headers: {} }), false);
    assert.equal(hasSession(withCookie("nope")), false);
    assert.equal(hasSession(withCookie("%E0%A4%A")), false);
  });

  test("a session ends after its lifetime", () => {
    mock.timers.enable({ apis: ["Date"] });
    const id = openSession({ idToken: "t", lifetimeMs: 1000 });
    mock.timers.tick(1000);
    assert.equal(hasSession(withCookie(id)), false);
  });

  test("closing gives back the id token once and ends the session", () => {
    const id = openSession({ idToken: "the-token", lifetimeMs: 1000 });
    assert.equal(closeSession(withCookie(id)), "the-token");
    assert.equal(hasSession(withCookie(id)), false);
    assert.equal(closeSession(withCookie(id)), null);
  });

  test("listeners hear the end of a session, until they stop listening", () => {
    const heard = mock.fn();
    const off = onSessionEnd(heard);
    const [one, two] = [1, 2].map(() => openSession({ idToken: "t", lifetimeMs: 1000 }));
    closeSession(withCookie("nope"));
    assert.equal(heard.mock.callCount(), 0);
    closeSession(withCookie(one));
    assert.equal(heard.mock.callCount(), 1);
    off();
    closeSession(withCookie(two));
    assert.equal(heard.mock.callCount(), 1);
  });

  test("the store is bounded: the oldest session goes first", () => {
    const first = openSession({ idToken: "t", lifetimeMs: 60_000 });
    for (let i = 0; i < 100; i++) openSession({ idToken: "t", lifetimeMs: 60_000 });
    assert.equal(hasSession(withCookie(first)), false);
  });
});
