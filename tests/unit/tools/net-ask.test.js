import "#require-box";
import { describe, test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { NET_ASK_MARK, readNetAsk } from "../../../lib/helpers/sandboxAsk.js";

const { withNetAsk, askNetwork, answerNetworkAsk, netAskPending, resetNetAsk } = await import("../../../mcp/tools/shell/netAsk.js");
const savedDomains = process.env.APERIO_SANDBOX_ALLOWED_DOMAINS;

function listener() {
  const sent = [];
  const extra = { _meta: { progressToken: 7 }, sendNotification: async (n) => { sent.push(n); } };
  return { extra, sent, asks: () => sent.map((n) => readNetAsk(n.params.message)).filter(Boolean) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  resetNetAsk();
  if (savedDomains === undefined) delete process.env.APERIO_SANDBOX_ALLOWED_DOMAINS;
  else process.env.APERIO_SANDBOX_ALLOWED_DOMAINS = savedDomains;
});

describe("network ask", () => {
  test("with nobody to ask, the host is denied with a reason", async () => {
    const answer = await askNetwork({ host: "pypi.org", port: 443 });
    assert.equal(answer.allow, false);
    assert.match(answer.reason, /pypi\.org.*APERIO_SANDBOX_ALLOWED_DOMAINS/);
  });

  test("Allow once lets this connection through and asks again next time", async () => {
    const l = listener();
    await withNetAsk(l.extra, async () => {
      const first = askNetwork({ host: "pypi.org", port: 443 });
      await settle();
      assert.equal(netAskPending(), true);
      const [ask] = l.asks();
      assert.equal(ask.host, "pypi.org");
      assert.deepEqual(await answerNetworkAsk(ask.id, "once"), { ok: true, host: "pypi.org" });
      assert.equal(await first, true);
      assert.equal(netAskPending(), false);
      const second = askNetwork({ host: "pypi.org", port: 443 });
      await settle();
      assert.equal(l.asks().length, 2);
      await answerNetworkAsk(l.asks()[1].id, "deny");
      assert.equal((await second).allow, false);
    });
  });

  test("Always allow remembers the host and saves the setting", async () => {
    process.env.APERIO_SANDBOX_ALLOWED_DOMAINS = "github.com";
    const store = { setSetting: mock.fn(async () => {}) };
    const l = listener();
    await withNetAsk(l.extra, async () => {
      const first = askNetwork({ host: "pypi.org", port: 443 });
      await settle();
      await answerNetworkAsk(l.asks()[0].id, "always", { store });
      assert.equal(await first, true);
      assert.equal(await askNetwork({ host: "pypi.org", port: 443 }), true);
      assert.equal(l.asks().length, 1);
    });
    assert.equal(process.env.APERIO_SANDBOX_ALLOWED_DOMAINS, "github.com,pypi.org");
    assert.deepEqual(store.setSetting.mock.calls[0].arguments, ["config.APERIO_SANDBOX_ALLOWED_DOMAINS", "github.com,pypi.org"]);
  });

  test("No answer in 2 minutes counts as No", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const l = listener();
    await withNetAsk(l.extra, async () => {
      const pending = askNetwork({ host: "pypi.org", port: 443 });
      t.mock.timers.tick(120_000);
      const answer = await pending;
      assert.equal(answer.allow, false);
      assert.match(answer.reason, /2 minutes/);
    });
  });

  test("a question ends when its run ends (F-R4-A17-2)", async () => {
    const l = listener();
    let question;
    await withNetAsk(l.extra, async () => {
      question = askNetwork({ host: "pypi.org", port: 443 });
      await settle();
    });
    assert.equal(netAskPending(), false);
    assert.equal((await question).allow, false);
  });

  test("an answer to an ended request does nothing", async () => {
    assert.equal((await answerNetworkAsk("net_000000000000", "once")).ok, false);
  });

  test("only a well-formed ask message is read", () => {
    assert.deepEqual(readNetAsk(NET_ASK_MARK + JSON.stringify({ id: "net_0123456789ab", host: "x.org", port: 443 })), { id: "net_0123456789ab", host: "x.org", port: 443 });
    assert.equal(readNetAsk(NET_ASK_MARK + JSON.stringify({ id: "net_zz", host: "x.org" })), null);
    assert.equal(readNetAsk("waiting for the user"), null);
  });
});
