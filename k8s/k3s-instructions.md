# Aperio on k3s (Raspberry Pi 5) — Deployment Guide

> **The live setup (aperio.live: login, automatic deploy, where each setting lives) is in
> [`id/reference/aperio-live.md`](../id/reference/aperio-live.md).** This guide covers the k3s details.
>
> Deploy Aperio to your local k3s cluster running on a Raspberry Pi 5.
> Part of the [k3s-pi5](https://github.com/BaiGanio/k3s-pi5) infrastructure.

---

## Table of Contents

1. [Architecture](#1-architecture)
2. [Prerequisites](#2-prerequisites)
3. [Manifests Overview](#3-manifests-overview)
4. [Initial Deploy on the Pi](#4-initial-deploy-on-the-pi)
5. [Connect via Ingress](#5-connect-via-ingress)
6. [CI/CD — Automatic Deploy from GitHub](#6-cicd---automatic-deploy-from-github)
   - [Set up the webhook](#61-set-up-the-webhook)
7. [Manual Deploy (no webhook)](#7-manual-deploy-no-webhook)
8. [Troubleshooting](#8-troubleshooting)
9. [Move from Postgres 16 to 17](#9-move-from-postgres-16-to-17)

---

## 1. Architecture

```
┌────────────────────────────────────────────────────────────┐
│  Raspberry Pi 5 (ARM64, 8 GB)                              │
│  ┌──────────────────────────────────────────────────────┐  │
│  │  k3s (lightweight Kubernetes)                        │  │
│  │                                                      │  │
│  │  ┌──────────────┐ ┌──────────────┐                  │  │
│  │  │  postgres    │ │   aperio     │                  │  │
│  │  │  StatefulSet │ │  Deployment  │                  │  │
│  │  │  :5432┬┘     │ │  :31337      │                  │  │
│  │  │  svc:5432    │ │  svc:31337   │                  │  │
│  │  │    pgvector  │ │  Node.js    │                  │  │
│  │  └──────┬───────┘ └──────┬──────┘                  │  │
│  │         │  aperio DB     │                          │  │
│  │         └────────────────┘                          │  │
│  │                                                      │  │
│  │  ┌────────────────────────────────────────────┐      │  │
│  │  │  Traefik Ingress (built into k3s)          │      │  │
│  │  │  aperio.local → aperio:31337                │      │  │
│  │  └────────────────────────────────────────────┘      │  │
│  │                                                      │  │
│  │  ┌────────────────────────────────────────────┐      │  │
│  │  │  Webhook Receiver (port 9001)              │      │  │
│  │  │  GitHub → POST → aperio-watch-deploy.sh   │      │  │
│  │  │  → pull ghcr.io image → rollout → migrate   │      │  │
│  │  └────────────────────────────────────────────┘      │  │
│  └──────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────┘
```

### Port mapping for PostgreSQL

The Aperio Postgres listens on the standard **port 5432**, and the app connects
on 5432. Each pod has its own IP, so it does not collide with the bgapi or
keycloak Postgres.

```
Postgres container:       5432
Headless Service:         5432  (in-cluster DNS → pod IP, no port remap)
NodePort (external):     30808  (host → container 5432, optional)
```

The Aperio app connects to `postgres.aperio.svc.cluster.local:5432`. An earlier
version used port 8008 on the headless Service; a headless Service cannot remap
ports, so every connection to :8008 was refused.

---

## 2. Prerequisites

- Raspberry Pi 5 with **64-bit OS** (Raspberry Pi OS Lite or Ubuntu Server)
- **k3s** installed and running
- `kubectl` configured to reach the cluster
- **Docker** installed on the Pi (for building images)
- `node` and `npm` on the Pi (for dependency install before Docker build)
- Access to [BaiGanio/aperio](https://github.com/BaiGanio/aperio) on GitHub

---

## 3. Manifests Overview

All Kubernetes manifests live in this repo under `k8s/`. On the Pi they are in
`~/aperio-deploy/k8s/`, a clone of this repo.

| File | What it creates | Port |
|------|----------------|------|
| `namespace.yaml` | `aperio` namespace | — |
| `secrets.yaml` | Reference only — `deploy.sh` creates `aperio-secrets` with a random Postgres password | — |
| `configmap.yaml` | Settings for both modes: login, local embeddings, host names, llama.cpp threads | — |
| `mode-cloud.yaml`, `mode-local.yaml` | The `aperio-mode` ConfigMap: which AI model runs. `deploy.sh` applies one of them (see §6.4) | — |
| `seed-identity.sh` | Runs before Aperio starts: short identity in local mode, full identity in cloud mode | — |
| `open-webui.yaml` | Optional local-model chat test: **Open WebUI** + **Ollama** in their own `openwebui` namespace, own PVCs, host `openwebui.local`. Not applied by `deploy.sh` | via Traefik: **80** |
| `postgres.yaml` | **StatefulSet** (pgvector/pg17, 5Gi PVC) + **headless Service** | container: 5432, svc: **5432** |
| `postgres-nodeport.yaml` | **NodePort** (optional, for external DB access) | host: **30808** → container: **5432** |
| `aperio.yaml` | **Deployment** (1 replica, 1Gi request / 5.5Gi limit, 4-core CPU cap — llama-server runs inside the pod) + **ClusterIP Service** + 10Gi PVC | container: **31337**, svc: **31337** |
| `ingress.yaml` | **Traefik IngressRoute** (k3s-native) | host: **80** → svc: **31337** |
| `deploy.sh [local\|cloud]` | Sets the mode, applies everything in order, waits for readiness | — |

### CI/CD files

| File | What it does |
|------|-------------|
| `.github/workflows/cd.k3s-deploy.yml` | GitHub Actions — after green tests on `master`, builds the ARM64 image on a native ARM64 runner and pushes it to ghcr.io |
| `install-webhook.sh` | Sets up the webhook on the Pi (program, user, secret, service) |
| `aperio-webhook.conf` | Webhook rules: GitHub's signature, and a successful `(cd) K3s Deploy` |
| `aperio-webhook.service` | systemd service for the webhook (port **9001**) |
| `aperio-watch-deploy.sh` | Deploy script: download the new image, then restart Aperio. Installed as `/usr/local/bin/aperio-deploy` |

---

## 4. Initial Deploy on the Pi

### 4.1 Get the files on the Pi

```bash
# On the Pi:
git clone --depth 1 https://github.com/BaiGanio/aperio.git ~/aperio-deploy
```

### 4.2 The Postgres password

Nothing to do. `deploy.sh` creates the `aperio-secrets` Secret on the first
deploy, with a random `postgres-password`, and keeps it on every re-run. Do not
apply `secrets.yaml`: its example password (`aperio_secret`) makes Aperio
refuse to start (`db/postgres/store.js`), and applying it would overwrite the
generated value.

If the cluster already has an `aperio-secrets` Secret that still holds
`aperio_secret`, `deploy.sh` stops. Postgres already uses that password, so
change it in Postgres first (`ALTER USER aperio PASSWORD '...'`), then in the
Secret.

The cloud mode needs a DeepSeek API key: set it in Web UI → Settings. The local
mode needs no key.

### 4.3 Deploy

The image is built automatically by GitHub CI when you push to `master` — no
local Docker build on the Pi. k3s pulls `ghcr.io/baiganio/aperio:latest`
directly.

```bash
# On the Pi:
cd ~/aperio-deploy/k8s
sudo ./deploy.sh cloud   # asks once for the aperio-web client secret from Keycloak
```

### 4.4 Run database migrations

```bash
kubectl -n aperio exec deploy/aperio -- node db/migrate.js
```

### 4.5 Verify

```bash
kubectl -n aperio get pods,svc,ingressroute
```

Expected output:

```
NAME                           READY   STATUS    RESTARTS   AGE
pod/aperio-xxxxxxxxx-yyyyy     1/1     Running   0          1m
pod/postgres-0                 1/1     Running   0          2m

NAME                         TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)    AGE
service/aperio               ClusterIP   10.43.x.x      <none>        31337/TCP   1m
service/postgres             ClusterIP   None           <none>        5432/TCP   2m

NAME                                        AGE
ingressroute.traefik.io/aperio              1m
```

---

## 5. Connect via Ingress

### 5.1 Add DNS

On your laptop, add to `/etc/hosts`:

```
<raspberry-pi-ip>  aperio.local
```

### 5.2 Open in browser

[https://aperio.live](https://aperio.live) → the login, then Aperio. `http://aperio.local` sends you there too.

### 5.3 Port-forward (if no ingress DNS yet)

```bash
kubectl -n aperio port-forward svc/aperio 31337:31337
```

Open [http://localhost:31337](http://localhost:31337).

---

## 6. CI/CD — Automatic Deploy from GitHub

After a green `(cd) K3s Deploy`, GitHub's webhook calls the Pi. The Pi checks the signature,
downloads the new image and restarts Aperio. Details: `id/reference/aperio-live.md`, "Deploy".

### 6.1 Set up the webhook

1. On the Pi: `sudo ./k8s/install-webhook.sh`. It prints the secret.
2. On the Pi: make `hook.baiganio.io` reach `http://localhost:9001` through the Cloudflare Tunnel.
3. On GitHub → **Settings → Webhooks → Add webhook**: URL `https://hook.baiganio.io/hooks/aperio-deploy`,
   content type `application/json`, the secret, and only the event **Workflow runs**.

### 6.4 Configuration Flow — Modes + Web UI

| Layer | What |
|-------|------|
| **Mode** (`mode-cloud.yaml` or `mode-local.yaml`) | AI provider, model, context window |
| **ConfigMap** (`configmap.yaml`) | Everything else: login, embeddings, host names |
| **Web UI** (Settings panel) | API keys and other changes, saved to the database |

Per key, the newest change wins (#632). A value saved in the Web UI wins until
that line changes in the mode file or the ConfigMap. To lock every env value
(read-only in the UI), set `APERIO_CONFIG_PRECEDENCE=env` in the Deployment.
Aperio stores only a salted hash of each env value, never the value.

#### Local or cloud

On the Pi:

```bash
cd ~/aperio-deploy
sudo ./k8s/deploy.sh cloud
sudo ./k8s/deploy.sh local
```

| | `cloud` | `local` |
|---|---|---|
| `AI_PROVIDER` | `deepseek` | `llamacpp` |
| Model | `deepseek-flash` | `unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL` |
| Identity | full (~5,400 tokens) | short (~600 tokens) |
| Background memory jobs | off (privacy) | on |

- Without a word, `deploy.sh` keeps the mode that runs now. The first time, that is `cloud`.
- The mode is saved in the label `mode` of the `aperio-mode` ConfigMap. The webhook does not change it.
- Memories, wiki and chats are the same in both modes.
- Both mode files must set the same keys (`tests/unit/k8s/deploy-mode.test.js` checks it). A key in only one file
  would stay on its default in the other mode.
- Change the provider with `deploy.sh`, not in Web UI → Settings. A provider saved there wins when you run
  `deploy.sh` with the mode it already has.
- Do not apply `aperio.yaml` alone on a new cluster: the pod needs the `aperio-mode` and `aperio-identity`
  ConfigMaps, and `deploy.sh` makes both.

**Peak hours.** DeepSeek bills peak hours at 2x the off-peak rate. Peak is
01:00–04:00 and 06:00–10:00 UTC, Monday to Friday. Weekends and Chinese public
holidays are off-peak all day. Check the
[official pricing page](https://api-docs.deepseek.com/quick_start/pricing)
before a long run — prices and hours change.

#### Local mode test (Pi 5, 8 GB, 2026-12-11)

The local mode is a proof of concept. **It works, but it is too slow for chat on the Pi.** Use `cloud` there. The
local mode stays for a faster server.

| Measured with Qwen3.5-2B, 3 threads | Result |
|---|---|
| Memory of the whole pod | 3.2 GB |
| Pod restarts | 0 |
| Temperature | 69 °C |
| Reads the prompt | ~30 tokens/s |
| Writes the answer | ~6 tokens/s |
| First answer to "hi" | 4–6 minutes (estimated from the log; the test was stopped) |

Memory was not the problem. The processor was:

- One chat turn is about 6,200 tokens, also with the short identity, because it carries the tool schemas. Reading it
  takes about 3.5 minutes.
- The warm-up does not include the tool schemas, so the first message reads its whole prompt again.

**On a bigger server**, more memory alone does not make it faster: it needs a GPU or a much faster processor. Then
change the model and the context in `mode-local.yaml`, `LLAMACPP_THREADS` in `configmap.yaml`, and the memory and
CPU limits in `aperio.yaml`.

#### Local model sizing

llama-server runs inside the Aperio pod and reserves its whole KV cache when it loads the model. The pod's memory
limit (5.5 GB) must hold the model, the cache and the Node server. A window that does not fit gets the pod
OOM-killed in a restart loop. Only one main model fits at a time.

| Model | Files | KV cache per token | Window in use |
|---|---|---|---|
| `unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL` (now) | 1.34 GB + 0.67 GB image projector | ~12 KB | 32K (~0.4 GB) |
| `unsloth/Qwen3-1.7B-GGUF:UD-Q4_K_XL` | 1.1 GB | ~112 KB | 16K (~1.8 GB) |
| `unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL` | 2.62 GB | ~168 KB (worst case) | 8K (~1.3 GB) |

To try another model, change `LLAMACPP_MODEL`, `LLAMACPP_SERVE_CTX` and `LLAMACPP_CTX` in `mode-local.yaml`, then
run `sudo ./k8s/deploy.sh local`. Read the speed here:

```bash
sudo kubectl -n aperio exec deploy/aperio -c aperio -- grep "eval time" /app/var/llamacpp/server.log
```

#### Short identity

Aperio's bundled identity (`id/whoami.md`) is ~1,150 tokens. `k8s/identity-compact/whoami.md` holds a
~600-token version for small local models.

`deploy.sh` builds the `aperio-identity` ConfigMap from it. Before Aperio starts, the `seed-identity` init container
runs `seed-identity.sh`:

- **local:** it copies the short files into `/app/var/id/`, which Aperio reads before `id/`.
- **cloud:** it removes them again, so Aperio uses the full identity.
- **A file edited in the app's identity editor stays**, in both modes. Delete it in `/app/var/id/` to get the shipped
  one back.

See what it did: `sudo kubectl -n aperio logs deploy/aperio -c seed-identity`

#### Open WebUI + Ollama (local-model chat test)

`open-webui.yaml` runs Open WebUI (`:main-slim`) and Ollama next to Aperio,
in their own `openwebui` namespace. It is a plain-chat test of small local
models — no shared memory, no Aperio tools. Run it with Aperio scaled to 0:
the Pi's free RAM does not hold Aperio's pod and a local model at once.

**Start** (on the Pi, in `k8s/`):

```bash
sudo kubectl -n aperio scale deploy/aperio --replicas=0
sudo kubectl apply -f open-webui.yaml
sudo kubectl -n openwebui create secret generic openwebui-secrets \
  --from-literal=webui-secret-key="$(openssl rand -hex 32)"
sudo kubectl -n openwebui exec deploy/ollama -- ollama pull qwen3:1.7b
sudo kubectl -n openwebui exec deploy/ollama -- ollama pull nomic-embed-text
```

Add `<pi-ip>  openwebui.local` to your laptop's `/etc/hosts`
(`echo "<pi-ip>  openwebui.local" | sudo tee -a /etc/hosts` — an editor cannot
save that file without root), then open http://openwebui.local. **The first
account you sign up becomes admin.**

**Why it is fast now.** A plain "hi" first reached Ollama as a 5,913-token
prompt (`task.n_tokens` in the Ollama log). Open WebUI's native function
calling sends every built-in tool's schema (time, notes, chats, knowledge,
files, …) with every message, and the Pi reads only ~50 prompt tokens/s. The
manifest turns that off: `DEFAULT_MODEL_PARAMS={"function_calling":"legacy"}`
plus the `ENABLE_*=false` switches (code interpreter, memories, web search,
image generation, title/tags/follow-up/autocomplete jobs). Measured on
2026-12-04 with qwen3:1.7b: the same message dropped to 48 prompt tokens,
~50 prompt tokens/s, ~9 answer tokens/s, ~8 s per short answer.
`ENABLE_PERSISTENT_CONFIG=false` makes these env values win over the DB, so
Admin Panel changes to them reset on restart — change them in the file.

**Thinking.** qwen3 thinks before every answer by default. Turn it off once
for all chats: your avatar → **Settings** (not Admin Panel) → **General** →
**Advanced Parameters** → **think (Ollama)** = Off → Save. A new chat's own
panel still shows "Default" — that means "use the setting above".

**Ollama settings.** 16K context with an 8-bit KV cache
(`OLLAMA_KV_CACHE_TYPE=q8_0` + flash attention), all 4 cores (Ollama starts one
thread per host core and has no env var for it, so a 3-core cap throttles it),
4.5Gi limit. `gemma4:e2b` is close to that limit at 16K: if its pod is
OOMKilled, raise the limit before cutting the context.

**Check what Ollama is doing** (Ollama is only inside the pod, not on the Pi):

```bash
sudo kubectl -n openwebui exec deploy/ollama -- ollama ps     # loaded models
sudo kubectl -n openwebui exec deploy/ollama -- ollama list   # downloaded models
sudo kubectl -n openwebui logs deploy/ollama --tail=50 | grep "task.n_tokens"
```

Ollama runs one request at a time (`OLLAMA_NUM_PARALLEL=1`): a terminal
`ollama run` waits behind a chat that is still answering.

**Stop / back to Aperio:**

```bash
sudo kubectl -n openwebui scale deploy/open-webui deploy/ollama --replicas=0
sudo kubectl -n aperio scale deploy/aperio --replicas=1
```

Remove it completely (deletes models and chats):
`sudo kubectl delete namespace openwebui`.

#### CPU and heat

The pod may use all 4 of the Pi's cores (`cpu: "4"` in `aperio.yaml`), and `LLAMACPP_THREADS=4` in
`configmap.yaml` matches. Keep the two numbers equal: inside a container llama.cpp counts the host's cores, not the
limit. While a local model answers, the Pi runs hotter and the other apps can be slower. To leave one core free, set
both to 3. `LLAMACPP_THINKING=off` stops the model's hidden reasoning before each answer: shorter turns, less CPU.
The UI's reasoning toggle cannot do this; it only hides the reasoning bubble.

#### Network access

Aperio is public at `https://aperio.live`, behind its own Keycloak login
(`APERIO_REQUIRE_AUTH=on`). `http://aperio.local` has the same lock.
`APERIO_ALLOWED_HOSTS` in the ConfigMap lists the host names the DNS-rebinding
guard accepts.

---

## 7. Manual Deploy (no webhook)

The newest image (Aperio runs its own migrations when it starts):

```bash
sudo /usr/local/bin/aperio-deploy
```

Everything, for a first install or after a change in `k8s/`. It restarts Aperio and keeps the mode (local or cloud):

```bash
cd ~/aperio-deploy && git pull
sudo ./k8s/deploy.sh
```

---

## 8. Troubleshooting

### Pod stuck in `ImagePullBackOff` or `ErrImagePull`

The image is pulled from `ghcr.io/baiganio/aperio:latest` with
`imagePullPolicy: Always`. If the pull fails:

```bash
kubectl -n aperio describe pod -l app=aperio | grep "Failed to pull image"
kubectl -n aperio logs -l app=aperio --tail=20
```

Common causes:
- **ghcr.io rate limit** — wait a few minutes and restart
- **Network** — verify the Pi can reach `ghcr.io`: `curl -s https://ghcr.io | head`
- **Private repo** — if the aperio repo is private, add `imagePullSecrets` to
  the Deployment referencing a GitHub PAT with `read:packages` scope

### Postgres won't start

Check the logs:

```bash
kubectl -n aperio logs postgres-0
```

Common issues:
- PersistentVolumeClaim stuck — check `kubectl get pvc -n aperio`
- Password mismatch — the `aperio-secrets` value doesn't match the password Postgres was initialised with (Postgres reads it only on first start of an empty volume)

### Aperio can't connect to Postgres

```bash
kubectl -n aperio logs deploy/aperio
```

Check the `DATABASE_URL` env var:

```bash
kubectl -n aperio exec deploy/aperio -- env | grep DATABASE_URL
```

Expected: `postgresql://aperio:<password>@postgres.aperio.svc.cluster.local:5432/aperio`

### Webhook not firing

1. GitHub → Settings → Webhooks → **Recent Deliveries**: a green check means the Pi answered.
   A red 403 with a "Just a moment..." page means Cloudflare blocked the call.
   A red 500 means the secret is wrong.
2. On the Pi: `sudo journalctl -u aperio-webhook -n 30`. `hook triggered successfully` means the deploy started.
   `trigger rules were not satisfied` is normal for every other workflow.

### NodePort not accessible

If you need external DB access via `30808`:

```bash
sudo kubectl -n aperio apply -f ~/aperio-deploy/k8s/postgres-nodeport.yaml
```

Check the node's firewall — port 30808 must be open.

---

## 9. Move from Postgres 16 to 17

Postgres 17 cannot open the data of Postgres 16. Do this once on a Pi that ran 16.
`deploy.sh` stops until it is done. Both versions use the same 5Gi volume: 16 in the folder
`pgdata`, 17 in the new folder `pgdata17`. Check that the volume has room for both.

```bash
cd ~/aperio-deploy && git pull
k() { sudo kubectl -n aperio "$@"; }
k exec postgres-0 -- du -sh /var/lib/postgresql/data/pgdata
k scale deploy/aperio --replicas=0
k wait --for=delete pod -l app=aperio --timeout=120s
k exec postgres-0 -- pg_dump -U aperio -d aperio -Fc > ~/aperio-pg16.dump
k exec -i postgres-0 -- psql -U aperio -d aperio -At < scripts/postgres-row-counts.sql > ~/rows-16.txt

k apply -f k8s/postgres.yaml
k rollout status statefulset/postgres --timeout=300s
k exec -i postgres-0 -- pg_restore -U aperio -d aperio --single-transaction --exit-on-error < ~/aperio-pg16.dump
k exec postgres-0 -- psql -U aperio -d aperio -c ANALYZE
k exec -i postgres-0 -- psql -U aperio -d aperio -At < scripts/postgres-row-counts.sql > ~/rows-17.txt
diff ~/rows-16.txt ~/rows-17.txt && echo "Same row counts"
```

If you see `Same row counts`, start Aperio with `sudo ./k8s/deploy.sh` and search for a memory.

**The way back.** The folder `pgdata` is not changed. Memories saved after the move are only in 17.

```bash
k patch statefulset postgres -p '{"spec":{"template":{"spec":{"containers":[{"name":"postgres","image":"pgvector/pgvector:pg16","env":[{"name":"PGDATA","value":"/var/lib/postgresql/data/pgdata"}]}]}}}}'
k delete pod postgres-0
k rollout status statefulset/postgres --timeout=300s
k scale deploy/aperio --replicas=1
```

Do not run `deploy.sh` after that: it goes to 17 again.
Keep `pgdata` and `~/aperio-pg16.dump` until you are sure. The dump holds all your memories, so keep it private.

---

## File Inventory

### In `aperio/.github/workflows/` (stays in the aperio repo)

- `cd.k3s-deploy.yml` — GitHub Actions workflow

### In `aperio/k8s/` (on the Pi: `~/aperio-deploy/k8s/`)

```
k8s/
├── namespace.yaml                # aperio namespace
├── secrets.yaml                  # Reference only (deploy.sh generates the Secret)
├── configmap.yaml                # Settings for both modes (login, embeddings)
├── mode-cloud.yaml               # AI model: DeepSeek
├── mode-local.yaml               # AI model: llama.cpp on the Pi
├── seed-identity.sh              # Short identity (local) or full identity (cloud)
├── identity-compact/             # The short identity files
├── postgres.yaml                 # StatefulSet + headless svc (5432)
├── postgres-nodeport.yaml        # NodePort (30808 → 5432)
├── aperio.yaml                   # Deployment + ClusterIP (31337)
├── ingress.yaml                  # Traefik IngressRoute
├── deploy.sh                     # Deploy script: deploy.sh [local|cloud]
├── install-webhook.sh            # Sets up the webhook on the Pi
├── aperio-webhook.conf           # Webhook rules
├── aperio-webhook.service        # systemd unit for webhook
├── aperio-watch-deploy.sh        # CI/CD deploy script
└── k3s-instructions.md           # This file
```
