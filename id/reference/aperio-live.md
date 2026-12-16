# aperio.live: login, deploy and setup

What runs at https://aperio.live, how it is configured, and how to change it.
Built on 2026-12-11. Issue: #633. Contract with Keycloak: `docs/briefs/accounts.md`.
No secret is in this file or in the repo. The repo is public.

## Overview

```mermaid
graph LR
    U[Browser or phone] -->|https| CF[Cloudflare]
    CF -->|tunnel| T[Traefik on the Pi :80]
    T --> A[Aperio pod :31337]
    A --> P[(Postgres pod)]
    A -->|chat| D[DeepSeek API]
    U -->|sign in| K[Keycloak auth.baiganio.io]
    A -->|checks the login| K
    GH[GitHub] -->|webhook, hook.baiganio.io| W[Webhook on the Pi :9001]
    W -->|download, restart| A
```

| Part | Where |
|---|---|
| Aperio + Postgres | k3s on the Raspberry Pi 5, namespace `aperio`, files in `k8s/` |
| Login server | Keycloak, realm `baiganio`, client `aperio-web`, client role `aperio-user` |
| AI model | DeepSeek (cloud). A local model on the Pi works too, but it is too slow: see "Local or cloud". |
| Image reading | DeepSeek cannot read images. Set `VISION_PROVIDER=cloud` with a cloud model, or `off`. The local vision model is too big for the Pi. |
| Public access | Cloudflare Tunnel `3i-atlas` |

Everyone who signs in shares **one** memory. So only the owner has the role `aperio-user`.

## Where each setting lives

| Setting | Place | In git? |
|---|---|---|
| `APERIO_REQUIRE_AUTH`, `APERIO_PUBLIC_URL`, `APERIO_OIDC_ISSUER`, `APERIO_OIDC_CLIENT_ID`, `APERIO_OIDC_ROLE`, `APERIO_ALLOWED_HOSTS` | `k8s/configmap.yaml` | yes |
| `AI_PROVIDER`, `DEEPSEEK_MODEL`, `LLAMACPP_MODEL`, `LLAMACPP_CTX`, `LLAMACPP_SERVE_CTX` | `k8s/mode-cloud.yaml` and `k8s/mode-local.yaml` | yes |
| Keycloak client secret | k8s Secret `aperio-oidc`, key `client-secret`. `deploy.sh` asks for it once. | no |
| Postgres password | k8s Secret `aperio-secrets`. `deploy.sh` makes it. | no |
| `DEEPSEEK_API_KEY`, `TAVILY_API_KEY` | Aperio → Config (saved in the database on the Pi) | no |
| `VISION_PROVIDER`, `VISION_BASE_URL`, `VISION_API_KEY`, `VISION_MODEL` | Aperio → Config → Advanced, category Provider (saved in the database on the Pi). Restart to apply. | no |
| Webhook secret | `/etc/aperio-webhook.json` on the Pi, and GitHub → Settings → Webhooks | no |
| Tunnel host names | `~/.cloudflared/config.yml` on the Pi | no |
| DNS records | Cloudflare zones `aperio.live` and `baiganio.io` | no |

All login settings are Tier 0: only the environment sets them, never the Settings page.
The full list is in `.env.example`, section **LOGIN with an OIDC server (on / off)**.

## Login

`APERIO_REQUIRE_AUTH=on` closes every page, file, API call and WebSocket. `off` (the default) means no login.

1. A page without a session goes to Keycloak (OIDC code flow with state, nonce and PKCE). Aperio asks for the scope `openid`, plus the scopes in `APERIO_OIDC_SCOPES` (empty on aperio.live).
2. Keycloak sends the person back to `/auth/callback`.
3. Aperio looks for the role in the ID token, and in the access token when that token is a JWT made for Aperio (signature, issuer, `aud`, `azp`). `APERIO_OIDC_ROLE_CLAIM` names the claim; empty means the Keycloak client roles. A login server without roles (Google) uses `APERIO_OIDC_ALLOWED_EMAILS` (checked emails in the ID token only) or `APERIO_OIDC_ALLOWED_DOMAINS` (the `hd` claim); these lists are empty on aperio.live.
4. With the role: a session cookie, valid for `APERIO_LOGIN_HOURS` (default 12). Without it: 403.

| File | Job |
|---|---|
| `lib/auth/loginConfig.js` | Reads and checks the settings. Any value that is not a clear "off" turns the login on. |
| `lib/auth/oidcClient.js` | Talks to the login server (libraries `openid-client` and `jose`) |
| `lib/auth/roleClaim.js` | Reads the role claim by name or dot path |
| `lib/auth/loginSessions.js` | Sessions, in memory only, at most 100 |
| `lib/auth/loginGate.js` | The gate, `/auth/callback` and `/auth/logout` |
| `lib/helpers/authGuard.js` | `isAuthorized()`: one check for HTTP, files and WebSocket |

Good to know:

- **Fail closed.** With the login on, Aperio does not start when a setting is missing, or when a URL is not `https://`. `http://` works only for `localhost`.
- **A restart ends all sessions.** Keycloak remembers the person, so the next sign-in is often silent.
- **Sign out** is in the power menu. It shows only when the login is on. It also ends the Keycloak session.
- **Machine clients** use `APERIO_AUTH_TOKEN`. The Pi sets none.
- `/api/github/webhook` has no login. It checks its own signature.
- An answer of 401 with the header `X-Aperio-Login: required` makes the browser reload and sign in again.

Tests: `tests/unit/auth/`, `tests/integration/server/login.test.js` (with a fake login server, `tests/helpers/fake-oidc.js`).

## Login on your own computer

1. Start Keycloak: `docker compose up -d` in the `keycloak` repo.
2. In your `.env`:
   ```
   APERIO_REQUIRE_AUTH=on
   APERIO_PUBLIC_URL=http://localhost:31337
   APERIO_OIDC_ISSUER=http://localhost:8080/realms/baiganio-dev
   APERIO_OIDC_CLIENT_ID=aperio-web
   APERIO_OIDC_CLIENT_SECRET=aperio-web-secret
   APERIO_OIDC_ROLE=aperio-user
   LLAMACPP_PORT=8081
   LLAMACPP_BASE_URL=http://127.0.0.1:8081
   ```
   Keycloak uses port 8080, so the local AI engine must move to 8081. That secret is the public one of the dev realm.
3. In the dev realm, add to client `aperio-web`: redirect URI `http://localhost:31337/auth/callback` and post-logout URI `http://localhost:31337/`. Give your test user the role `aperio-user`. A reset of the dev realm removes both.
4. `npm run start:local`. The test users are in the keycloak repo, `DEV_REALM.md`. Use the full email.

## Deploy

Push to `master`. The rest is automatic:

1. `(ci) Codecov` runs the tests.
2. `(cd) K3s Deploy` builds `ghcr.io/baiganio/aperio:latest`, but only after green tests and only when app files changed.
3. GitHub's webhook (Settings → Webhooks, event **Workflow runs**) calls `https://hook.baiganio.io/hooks/aperio-deploy`.
4. The Pi checks the signature, and that `(cd) K3s Deploy` ended with success.
5. The Pi downloads the image **first**, then restarts Aperio. If the image is not new, it does nothing.
6. When the new pod is up, the Pi deletes the old Aperio images that have no tag (`<none>`). If the deploy fails, they stay.

| File | Job |
|---|---|
| `k8s/install-webhook.sh` | Sets up the Pi side. Safe to run again; it keeps the secret. |
| `k8s/aperio-webhook.conf` | The rules: who may start a deploy |
| `k8s/aperio-webhook.service` | The webhook program, only on `127.0.0.1:9001`, user `aperio-hook` |
| `k8s/aperio-watch-deploy.sh` | The deploy. Installed as `/usr/local/bin/aperio-deploy`. `aperio-hook` may run only this as root. |

**Why GitHub's webhook and not a call from GitHub Actions?** Cloudflare stopped the call from Actions with its "Just a moment..." robot check (most likely Bot Fight Mode). It lets GitHub's own webhook in. Keep Bot Fight Mode on: it also protects Keycloak.

**Why is there a short break?** The Deployment uses `Recreate`. Two pods must not share `/app/var`: the document extraction lock cannot see a second pod.

**Why are downloads small?** `docker/Dockerfile` packs `node_modules` once, and the build cache (`aperio:buildcache` on ghcr.io) keeps it the same while the libraries do not change. Then a deploy is about 30 MB. With new libraries it is about 470 MB. Do not add `chown -R /app`: it doubles the image.

**Why delete old images?** k3s deletes unused images only when the disk is 85 % full. Before step 6, 50 old images filled 83 GB (2026-12-16, baiganio-platform#23). To roll back, pull the commit tag from ghcr.io; you do not need an old copy on the Pi:

```bash
kubectl -n aperio set image deploy/aperio seed-identity=ghcr.io/baiganio/aperio:<sha> aperio=ghcr.io/baiganio/aperio:<sha>
```

Set both back to `:latest` afterwards; until then a deploy restarts the old commit.

**The webhook does not apply `k8s/*.yaml`.** After a change there, on the Pi:

```bash
cd ~/aperio-deploy && git pull
sudo ./k8s/deploy.sh
```

It applies every file, keeps the mode (local or cloud) and restarts Aperio.

## Local or cloud

One command on the Pi picks the AI model. Memories stay the same.

```bash
cd ~/aperio-deploy
sudo ./k8s/deploy.sh cloud
sudo ./k8s/deploy.sh local
```

| | `cloud` | `local` |
|---|---|---|
| Model | DeepSeek | Qwen3.5-2B on the Pi |
| Identity | full | short |

Automatic deploys keep the mode. Switch with the command, not on the Settings page.

**Use `cloud` on the Pi.** The test on 2026-12-11 showed that `local` works (3.2 GB, no restarts), but the first answer
takes 4–6 minutes: the Pi's processor is too slow. `local` stays for a faster server. Numbers and how to tune it:
`k8s/k3s-instructions.md`, §6.4.

Nothing stops when you sign out: Aperio and a loaded local model keep running (`IDLE_SHUTDOWN` is `off`).

## Common tasks (on the Pi)

| Task | Command |
|---|---|
| Is Aperio up? | `sudo kubectl -n aperio get pods` |
| Aperio's log | `sudo kubectl -n aperio logs deploy/aperio --tail=50` |
| Did the webhook run? | `sudo journalctl -u aperio-webhook -n 30` |
| Deploy by hand | `sudo /usr/local/bin/aperio-deploy` |
| Is the door locked? | `curl -sI -H 'Host: aperio.live' http://localhost/` → 302 to `auth.baiganio.io` |
| First install | `sudo ./k8s/deploy.sh cloud`, then `sudo ./k8s/install-webhook.sh` |
| Switch the AI model | `sudo ./k8s/deploy.sh cloud` or `sudo ./k8s/deploy.sh local` |
| Which AI model runs? | `sudo kubectl -n aperio exec deploy/aperio -c aperio -- printenv AI_PROVIDER` |

Give a person access: Keycloak admin → realm `baiganio` → Users → the user → Role mapping → Assign role → `aperio-user`.

## Public DNS and tunnel

Each host needs two things: a line in `~/.cloudflared/config.yml` (above the last rule) and a DNS record.

| Host | Goes to | DNS record |
|---|---|---|
| `aperio.live` | `http://localhost:80` | In the Cloudflare website: CNAME `@` → `<tunnel-id>.cfargotunnel.com`, proxy on |
| `hook.baiganio.io` | `http://localhost:9001` | `cloudflared tunnel route dns 3i-atlas hook.baiganio.io` |

Run `cloudflared tunnel ingress validate` before a restart. A bad file takes down every site.
Do not use `route dns` for `aperio.live`: the Pi's certificate is for `baiganio.io`, so the record can land in the wrong zone.

## Phone layout

`public/styles/mobile.css` (screens up to 760 px) and the sidebar code in `public/index.js`. The sidebar slides in, the theme buttons move into it, and every panel fills the screen. Test: `tests/browser/smoke/phone.spec.js`.

## Known limits

- One memory for everyone who signs in.
- DeepSeek cannot see images. An image makes Aperio start a local model on the Pi, which needs much more memory. That is why the pod's limit is 5.5 GB while it books 1 GB.
- BGAPI calls `/api/vision/extract` and `/api/documents/resolve`. Aperio has no such routes.
- `docs/briefs/accounts.md` allows only `https://`. The code also allows `http://localhost`. The platform plan needs that update.
