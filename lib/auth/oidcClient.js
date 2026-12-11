import * as oidc from "openid-client";
import { createRemoteJWKSet, jwtVerify } from "jose";

export const CALLBACK_PATH = "/auth/callback";

export function createOidcClient(settings) {
  const { issuer, clientId, clientSecret, publicOrigin, role } = settings;
  let connection = null;

  async function connect() {
    const options = issuer.protocol === "http:" ? { execute: [oidc.allowInsecureRequests] } : undefined;
    const config = await oidc.discovery(issuer, clientId, clientSecret, undefined, options);
    const keys = createRemoteJWKSet(new URL(config.serverMetadata().jwks_uri));
    return { config, keys };
  }

  function connected() {
    connection ??= connect().catch((err) => {
      connection = null;
      throw err;
    });
    return connection;
  }

  async function startLogin() {
    const { config } = await connected();
    const attempt = {
      verifier: oidc.randomPKCECodeVerifier(),
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
    };
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: publicOrigin + CALLBACK_PATH,
      scope: "openid",
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: "S256",
      state: attempt.state,
      nonce: attempt.nonce,
    });
    return { url: url.href, attempt };
  }

  async function mayUseAperio({ config, keys }, accessToken) {
    const { payload } = await jwtVerify(accessToken, keys, {
      issuer: config.serverMetadata().issuer,
      audience: clientId,
    });
    const roles = payload.resource_access?.[clientId]?.roles;
    return payload.azp === clientId && Array.isArray(roles) && roles.includes(role);
  }

  async function finishLogin(callbackUrl, attempt) {
    const link = await connected();
    const tokens = await oidc.authorizationCodeGrant(link.config, callbackUrl, {
      pkceCodeVerifier: attempt.verifier,
      expectedState: attempt.state,
      expectedNonce: attempt.nonce,
      idTokenExpected: true,
    });
    return { allowed: await mayUseAperio(link, tokens.access_token), idToken: tokens.id_token };
  }

  async function logoutUrl(idToken) {
    const { config } = await connected();
    return oidc.buildEndSessionUrl(config, {
      post_logout_redirect_uri: publicOrigin + "/",
      ...(idToken ? { id_token_hint: idToken } : {}),
    }).href;
  }

  return { startLogin, finishLogin, logoutUrl };
}
