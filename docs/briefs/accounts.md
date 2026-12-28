# Brief: BaiGanio Account (aperio)

> Status: APPROVED 2026-12-08. Changed 2026-12-09 (#16, #17), 2026-12-16 (#19), 2026-12-28 (#25). Copied from baiganio-platform `plans/accounts/brief-aperio.md`. Do not edit it here.
> To change it, open an issue in `BaiGanio/baiganio-platform` (template "Change request").
> Master plan: baiganio-platform `plans/accounts/README.md` (private).
> Issues: BaiGanio/baiganio-platform#15, #16, #17, #19, #25. Aperio plan: BaiGanio/aperio#633.
> This brief has all you need. You do not need the platform repo.

## Goal

Aperio is reachable at **`https://aperio.live`**. Only the owner, signed in to Keycloak, can open it.
Aperio checks the login itself when `APERIO_REQUIRE_AUTH=on` (OIDC code flow, PKCE). With the default `off`, Aperio has no login.

## Facts

| Item | Value |
|---|---|
| Host | `https://aperio.live` (decided 2026-12-08; not `aperio.baiganio.io`) |
| Issuer | `https://auth.baiganio.io/realms/baiganio` |
| Client | `aperio-web`, confidential, code flow, PKCE `S256`. Redirect `https://aperio.live/auth/callback`, post-logout `https://aperio.live/`. Dev: `http://localhost:3000/auth/callback` and `http://localhost:31337/auth/callback`, post-logout `http://localhost:3000/` and `http://localhost:31337/`, secret `aperio-web-secret` |
| Role | client role `aperio-web` → `aperio-user`. Owner only. |
| Token | `aud` holds `aperio-web` and `azp` is `aperio-web`. `aperio-web` has `fullScopeAllowed: false`: its token carries only `aperio-web` roles, never `bgapi-api` roles or `aud: bgapi-api`. |
| Login theme | `aperio`, client login theme of `aperio-web`. Design: `aperio/design/keycloak-login/login.html`. The keycloak team builds it. No code change in aperio. |

## Work

1. Aperio env: `APERIO_REQUIRE_AUTH=on`, `APERIO_OIDC_ISSUER`, `APERIO_OIDC_CLIENT_ID`, `APERIO_OIDC_ROLE`, `APERIO_PUBLIC_URL=https://aperio.live`.
   The login (library `openid-client`) gives a session cookie. A valid session cookie passes `isAuthorized()`
   for `/api/*`, the WebSocket upgrade and the static files. Machine clients (MCP, webhook) keep `APERIO_AUTH_TOKEN`.
   Accept a token only when `aud` holds `aperio-web` **and** `azp` is `aperio-web` (BaiGanio/baiganio-platform#19).
   Why `azp`: tokens from other clients (for example `baiganio-web`) can also hold `aud: aperio-web` for a user with `aperio-user`.
2. No proxy and no ForwardAuth.
3. Fail closed. With `on`, Aperio does not start when an OIDC setting is missing or `APERIO_PUBLIC_URL` does not start with `https://`.
   On the Pi, HTTPS ends at Cloudflare: Aperio gets plain HTTP. So check `APERIO_PUBLIC_URL`, not the incoming connection.
   Build the redirect URI from `APERIO_PUBLIC_URL`, not from the `Host` header. Set the session cookie `Secure` from `APERIO_PUBLIC_URL`.
4. `APERIO_ALLOWED_HOSTS` gets `aperio.live`.
5. Client secret (`APERIO_OIDC_CLIENT_SECRET`) in a k8s Secret. Never in the repo (public repo).
6. Tests: state and PKCE, role check (403), `aud` and `azp` check, safe return path, cookie flags, logout, fail closed.

## Works when

1. No cookie → redirect to Keycloak.
2. Signed in without `aperio-user` → 403.
3. Signed in with `aperio-user` → chat works, WebSocket streams.
4. `curl https://aperio.live` with no cookie → 302 or 401 only.
5. `APERIO_REQUIRE_AUTH=on` with `APERIO_PUBLIC_URL=http://...` or a missing OIDC setting → Aperio does not start.
6. A token with `aud: aperio-web` but `azp` not `aperio-web` (for example from `baiganio-web`) → refused.

## Out of scope

Aperio calling BGAPI (later: its own machine client). One memory store per user: everyone who signs in shares one memory, so the role holds only the owner.
