# Brief: BaiGanio Account (aperio)

> Status: APPROVED 2026-12-08. Copied from baiganio-platform `plans/accounts/brief-aperio.md`. Do not edit it here.
> To change it, open an issue in `BaiGanio/baiganio-platform` (template "Change request").
> Master plan: baiganio-platform `plans/accounts/README.md` (private).
> Issue: BaiGanio/baiganio-platform#15. Aperio plan: BaiGanio/aperio#633.
> This brief has all you need. You do not need the platform repo.

## Goal

Aperio is reachable at **`https://aperio.live`**. Only the owner, signed in to Keycloak, can open it.
Aperio's code does not change.

## Facts

| Item | Value |
|---|---|
| Host | `https://aperio.live` (decided 2026-12-08; not `aperio.baiganio.io`) |
| Issuer | `https://auth.baiganio.io/realms/baiganio` |
| Client | `aperio-web`, confidential, code flow. Redirect `https://aperio.live/oauth2/callback`. Dev: `http://localhost:4180/oauth2/callback`, secret `aperio-web-secret` |
| Role | client role `aperio-web` → `aperio-user`. Owner only. |
| Token `aud` | holds `aperio-web` |

## Work

1. `oauth2-proxy` in namespace `aperio`, provider `keycloak-oidc`, allowed role `aperio-web:aperio-user`.
2. Traefik `ForwardAuth` middleware on the Aperio IngressRoute for `aperio.live`. It guards HTTP and the WebSocket upgrade.
3. `APERIO_ALLOWED_HOSTS` gets `aperio.live`.
4. Client secret and cookie secret in a k8s Secret. Never in the repo (public repo).

## Works when

1. No cookie → redirect to Keycloak.
2. Signed in without `aperio-user` → 403.
3. Signed in with `aperio-user` → chat works, WebSocket streams.
4. `curl https://aperio.live` with no cookie → 302 or 401 only.

## Out of scope

Aperio calling BGAPI (later: its own machine client). One memory store per user.
