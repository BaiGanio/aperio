import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export async function startFakeOidc({ clientId, clientSecret, redirectUris }) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map();
  let issuer;

  const sign = (claims, key = privateKey) =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(issuer).setSubject("owner").setIssuedAt().setExpirationTime("5m").sign(key);

  const scopedClaims = ({ scope, scoped }) =>
    Object.assign({}, ...scope.split(" ").map((name) => (Object.hasOwn(scoped, name) ? scoped[name] : {})));

  async function token(form) {
    const grant = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    const ok = grant && challenge === grant.challenge &&
      redirectUris.includes(form.get("redirect_uri")) && form.get("client_secret") === clientSecret;
    if (!ok) return [400, { error: "invalid_grant" }];
    return [200, {
      token_type: "Bearer",
      expires_in: 300,
      id_token: await sign({ ...grant.id, ...scopedClaims(grant), aud: clientId, azp: clientId, nonce: grant.nonce }),
      access_token: grant.access === null ? randomUUID() : await sign(grant.access, grant.badSignature ? other.privateKey : privateKey),
    }];
  }

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/.well-known/openid-configuration") {
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (req.url === "/jwks") return send(200, { keys: [jwk] });
    let body = "";
    for await (const chunk of req) body += chunk;
    return send(...(await token(new URLSearchParams(body))));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${server.address().port}`;

  const goodAccess = {
    aud: clientId,
    azp: clientId,
    resource_access: { [clientId]: { roles: ["aperio-user"] } },
  };

  return {
    issuer,
    goodAccess,
    approve(loginUrl, { access = goodAccess, id = {}, scoped = {}, badSignature = false, nonce } = {}) {
      const query = new URL(loginUrl).searchParams;
      const code = randomUUID();
      codes.set(code, {
        challenge: query.get("code_challenge"), nonce: nonce ?? query.get("nonce"), scope: query.get("scope") ?? "", scoped, access, id, badSignature,
      });
      return `/auth/callback?${new URLSearchParams({ code, state: query.get("state") })}`;
    },
    stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}
