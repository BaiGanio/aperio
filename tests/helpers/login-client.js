import { request as httpRequest } from "node:http";

export const RETRIED = "; __Host-aperio_login-retry=1";

export const jar = (cookies) => cookies.map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");

export function loginClient({ idp, port }) {
  function call(path, { method = "GET", headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ port: port(), host: "127.0.0.1", path, method, headers: { host: "aperio.test", ...headers } }, (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body, cookies: res.headers["set-cookie"] ?? [] }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  async function signIn(path = "/", approval) {
    const start = await call(path);
    const callback = await call(idp().approve(start.headers.location, approval), { headers: { cookie: jar(start.cookies) + RETRIED } });
    return { start, callback, cookie: jar(callback.cookies) };
  }

  return { call, signIn };
}
