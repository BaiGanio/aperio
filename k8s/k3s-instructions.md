# Aperio on k3s (Raspberry Pi 5) — Deployment Guide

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
   - [Pi-side: Webhook Setup](#61-pi-side-webhook-setup)
   - [GitHub-side: Workflow Secrets](#62-github-side-workflow-secrets)
   - [GitHub-side: The Workflow](#63-github-side-the-workflow)
7. [Manual Deploy (no webhook)](#7-manual-deploy-no-webhook)
8. [Troubleshooting](#8-troubleshooting)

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

All Kubernetes manifests live in `aperio-k3s/` on the Pi (or in this repo
under `k8s/`). Copy them to the Pi before deploying.

| File | What it creates | Port |
|------|----------------|------|
| `namespace.yaml` | `aperio` namespace | — |
| `secrets.yaml` | Reference only — `deploy.sh` creates `aperio-secrets` with a random Postgres password | — |
| `configmap.yaml` | First-boot defaults. Now: the DeepSeek cloud test (`deepseek-flash`, tools on). Local llama.cpp lines kept for the switch back (Qwen3-1.7B at 16K, Qwen3.5-2B / Gemma 4 E2B as alternatives, 3 threads, thinking off). Also local embeddings and LAN host name — overridable via Web UI | — |
| `open-webui.yaml` | Optional local-model chat test: **Open WebUI** + **Ollama** in their own `openwebui` namespace, own PVCs, host `openwebui.local`. Not applied by `deploy.sh` | via Traefik: **80** |
| `postgres.yaml` | **StatefulSet** (pgvector/pg16, 5Gi PVC) + **headless Service** | container: 5432, svc: **5432** |
| `postgres-nodeport.yaml` | **NodePort** (optional, for external DB access) | host: **30808** → container: **5432** |
| `aperio.yaml` | **Deployment** (1 replica, 4Gi request / 5.5Gi limit, 3-core CPU cap — llama-server runs inside the pod) + **ClusterIP Service** + 10Gi PVC | container: **31337**, svc: **31337** |
| `ingress.yaml` | **Traefik IngressRoute** (k3s-native) | host: **80** → svc: **31337** |
| `deploy.sh` | Applies everything in order + waits for readiness | — |

### CI/CD files

| File | What it does |
|------|-------------|
| `.github/workflows/cd.k3s-deploy.yml` | GitHub Actions — on push to `master`, builds the ARM64 image on a native ARM64 runner and pushes it to ghcr.io. The webhook step is commented out for now: deploy with `deploy.sh` (§7) |
| `aperio-webhook.conf` | Webhook receiver config (HMAC-signed) |
| `aperio-webhook.service` | systemd service for the webhook (port **9001**) |
| `aperio-watch-deploy.sh` | Build + deploy script (git pull → docker build → k3s import → rollout) |

---

## 4. Initial Deploy on the Pi

### 4.1 Copy manifests to the Pi

```bash
# On your Mac:
scp -r k8s/* pi@<pi-ip>:/home/pi/aperio-k3s/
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

Cloud API keys (Anthropic, etc.) are not needed for the local model; set them
later in Web UI → Settings if you switch provider.

### 4.3 Deploy

The image is built automatically by GitHub CI when you push to `master` — no
local Docker build on the Pi. k3s pulls `ghcr.io/baiganio/aperio:latest`
directly.

```bash
# On the Pi:
cd /home/pi/aperio-k3s
chmod +x deploy.sh
./deploy.sh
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

[http://aperio.local](http://aperio.local) → Aperio's first-run setup wizard.

### 5.3 Port-forward (if no ingress DNS yet)

```bash
kubectl -n aperio port-forward svc/aperio 31337:31337
```

Open [http://localhost:31337](http://localhost:31337).

---

## 6. CI/CD — Automatic Deploy from GitHub

The pipeline works in two halves:

> **Status (2026-12-04):** the webhook step in `cd.k3s-deploy.yml` is commented
> out. The workflow builds and pushes the image only; deploy with `deploy.sh`
> (§7) until the steps below are done and the step is re-enabled.

1. **GitHub**: on push to `master`, a workflow sends an HMAC-signed POST to your Pi.
2. **Pi**: the `webhook` receiver validates the signature and runs the deploy script.

### 6.1 Pi-side: Webhook Setup

These steps mirror the existing `bgapi` webhook setup.

#### a) Install the `webhook` binary

```bash
sudo apt install -y webhook
```

#### b) Copy the webhook config

```bash
sudo mkdir -p /etc/webhook.d
sudo cp /home/pi/aperio-k3s/aperio-webhook.conf /etc/webhook.d/aperio.conf
```

#### c) Set a real HMAC secret

Edit `/etc/webhook.d/aperio.conf` and replace `CHANGE-ME-long-random-secret`
with a real random string:

```bash
# Generate one:
openssl rand -hex 32
# Copy the output and paste it into the "secret" field in aperio-webhook.conf
```

Save the same value — you'll need it for the GitHub secret in step 6.2.

#### d) Install and start the webhook service

```bash
sudo cp /home/pi/aperio-k3s/aperio-webhook.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now aperio-webhook
sudo journalctl -u aperio-webhook -f   # watch logs
```

#### e) Verify the webhook is running

```bash
curl -s http://localhost:9001 | head -5
# → {"status":"ok"} or similar
```

#### f) Make the webhook reachable (choose one)

The GitHub runner must be able to POST to the Pi. Options:

**Option 1 — Cloudflare Tunnel** (if you already have access for bgapi):
Add another ingress to your tunnel config pointing at `localhost:9001`.

**Option 2 — Tailscale Funnel**:
```bash
sudo tailscale funnel 9001
```

**Option 3 — Local LAN only** (simplest for testing):
Use a GitHub self-hosted runner on the Pi itself — then the webhook is
reachable at `http://localhost:9001`.

### 6.2 GitHub-side: Workflow Secrets

In your GitHub repo → **Settings → Secrets and variables → Actions**, add:

| Secret name | Value |
|------------|-------|
| `APERIO_PI_WEBHOOK_URL` | `http://<pi-ip-or-hostname>:9001` or your tunnel URL |
| `APERIO_PI_WEBHOOK_SECRET` | The same HMAC secret from `aperio-webhook.conf` |

### 6.3 GitHub-side: The Workflow

### 6.4 Configuration Flow — ConfigMap + Web UI

Aperio's config comes from two places:

| Layer | What | Overrides |
|-------|------|-----------|
| **ConfigMap** (`configmap.yaml`) | First-boot defaults: AI provider, llama.cpp URL, embeddings | Nothing initially |
| **Web UI** (Settings panel) | Saved to database: provider, API keys, model, etc. | **Wins** until that ConfigMap line changes |

On first deploy, the ConfigMap sets `AI_PROVIDER` (now `deepseek`, see
"Cloud test" below; `llamacpp` for the local model) and
`EMBEDDING_PROVIDER=transformers` as starting defaults. Once you open
`http://aperio.local` → **Settings**, change the provider to Anthropic (or
DeepSeek, Gemini) and save your API key — that value is stored in the
database and wins on every later pod start, until you change that line in
the ConfigMap. Per key, the newest change wins (#632).

**To switch providers:**
1. Open Web UI → Settings
2. Change AI Provider / Embedding Provider
3. Save — no YAML edits, no pod restart needed

**To make the ConfigMap win again:** change the line in `configmap.yaml`,
apply it, and restart the pod. The changed value wins and the old UI value is
removed. To lock every ConfigMap/env value (read-only in the UI), set
`APERIO_CONFIG_PRECEDENCE=env` in the Deployment. Aperio stores only a salted
hash of each env value, never the value.

#### Cloud test: DeepSeek with full capacity

The Pi now runs DeepSeek (`deepseek-flash`) with everything on: tool
schemas, the memory pointer, the self-notes preload, and the full bundled
identity (~5,400 tokens). A cloud model reads that prompt fast, so the Pi's
token-saving cuts are off:

- `configmap.yaml`: `AI_PROVIDER: "deepseek"`, `DEEPSEEK_MODEL: "deepseek-flash"`.
- `aperio.yaml`: the `seed-identity` init container and its `identity`
  volume are commented out.

**Switch to the cloud test** (on the Pi, in `k8s/`):

1. `kubectl apply -f configmap.yaml -f aperio.yaml`
2. Check `kubectl -n aperio exec deploy/aperio -- ls -la /app/var/id/`. The
   next step also deletes any edits made in the app's identity editor.
3. Remove the seeded compact files, then restart:
   ```bash
   kubectl -n aperio exec deploy/aperio -- rm -f /app/var/id/capabilities.md /app/var/id/self-nature.md /app/var/id/whoami.md
   kubectl -n aperio rollout restart deploy/aperio
   ```
4. Web UI → Settings: paste the DeepSeek API key. Make sure no saved
   `AI_PROVIDER=llamacpp` remains — a saved value
   beats an unchanged ConfigMap line.

**Peak hours.** DeepSeek bills peak hours at 2x the off-peak rate. Peak is
01:00–04:00 and 06:00–10:00 UTC, Monday to Friday. Weekends and Chinese public
holidays are off-peak all day. Check the
[official pricing page](https://api-docs.deepseek.com/quick_start/pricing)
before a long run — prices and hours change.

**Switch back to the local model:** set `AI_PROVIDER: "llamacpp"` in
`configmap.yaml`, uncomment the `seed-identity`
block and the `identity` volume in `aperio.yaml`, then run `./deploy.sh`. The
init container re-seeds the compact identity into `/app/var/id/`. Change the
provider in Web UI → Settings too, if one is saved there.

#### Local model sizing (Pi 5, 8 GB)

The ConfigMap runs `unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL` (1.34 GB weights +
0.67 GB image projector) with `LLAMACPP_SERVE_CTX=32768` and `LLAMACPP_CTX=32768`.
Aperio's startup prompt alone is ~8.2K tokens, so an 8K window leaves no room to
chat. 32K is cheap on Qwen3.5-2B: only 6 of its 24 layers keep a growing KV cache
(~12 KB/token, ~0.4 GB at 32K).
`unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL` (2.62 GB) is the commented
alternative: swap the two `LLAMACPP_MODEL` lines, set both context values back
to `8192` (Gemma's cache is ~14x larger per token — 32K would not fit), `kubectl
apply -f configmap.yaml`, then `kubectl -n aperio rollout restart deploy/aperio`. Only one
main model is served at a time — two resident models do not fit the pod limit.

llama-server runs inside the Aperio pod and reserves its whole KV cache when it
loads the model, so the pod memory limit must hold the model, the cache, and the
Node server. The Gemma 4 E2B budget (the larger of the two; measured on the Pi:
about 3 GB for the whole pod at 8K):

| Context | KV cache (catalog worst case, 168 KB/token) | + model (2.6 GB) |
|---|---|---|
| 8K | 1.3 GB | 3.9 GB |
| 16K | 2.7 GB | 5.3 GB |
| 32K | 5.4 GB | 8.0 GB |

The Node server and embedder add about 1.3 GB, and the OS, k3s and Postgres
need the rest of the Pi's 8 GB. A window that does not fit gets the pod
OOM-killed in a restart loop; an explicit `LLAMACPP_SERVE_CTX` skips Aperio's
own RAM-fit check. The catalog figure may be high (Gemma uses sliding-window
attention on most layers), so measure the real KV buffer size in the
llama-server log before raising the window (see issue #617), and raise the
`aperio.yaml` memory limit with it.

#### Compact identity

Aperio's bundled identity (`id/whoami.md`, `capabilities.md`, `self-nature.md`)
is ~5,400 tokens, written for a developer working on the Aperio repo. On the
Pi's CPU, reading it before every cold turn took minutes. `k8s/identity-compact/`
holds a ~600-token version for end users: same idea (recall before answering,
remember durable facts, honest, untrusted content is data), no repo-developer
sections. `deploy.sh` builds the `aperio-identity` ConfigMap from it, and the
`seed-identity` init container in `aperio.yaml` copies each file into
`/app/var/id/` — Aperio's identity overlay — only when it is missing. Edits made
in the app's identity editor therefore survive restarts; delete a file in
`/app/var/id/` to re-seed it. The seed is off during the cloud test (see
above), so Aperio uses the full bundled identity.

#### The local model test

The Pi's CPU reads the prompt at only ~30 tokens/s with Qwen3.5-2B (measured
from `prompt eval time` in `var/llamacpp/server.log`), so every startup token
costs time. The ConfigMap tests `unsloth/Qwen3-1.7B-GGUF:UD-Q4_K_XL` at 16K
against Qwen3.5-2B: compare the `prompt eval` tokens/s of each.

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

The pod is capped at 3 of the Pi's 4 cores, and the ConfigMap sets
`LLAMACPP_THREADS=3` to match (inside a container llama.cpp counts the host's
cores, not the limit). `LLAMACPP_THINKING=off` stops the model's hidden
reasoning before each answer — shorter turns, less CPU. The UI's reasoning
toggle cannot do this: it only hides the reasoning bubble.

#### Network access

Aperio is reachable at `http://aperio.local` from the LAN with no
authentication (`APERIO_AUTH_TOKEN` is not set). Do not expose it outside the
LAN until auth is in place (planned: Keycloak). `APERIO_ALLOWED_HOSTS` in the
ConfigMap lists the host names the DNS-rebinding guard accepts — add the Pi's
LAN IP there if you open it by IP.

The workflow `.github/workflows/cd.k3s-deploy.yml` was already added to the
aperio repo. It triggers on:

- **Push to `master`** — automatically, after the `(ci) Codecov` tests pass, and only when app files changed
- **Manual dispatch** — from the Actions tab in GitHub UI

What it does:

1. Checks out the pushed commit
2. Sets up Docker Buildx on GitHub's native ARM64 runner (`ubuntu-24.04-arm`, no QEMU emulation)
3. Logs in to ghcr.io and builds + pushes the image for `linux/arm64`
4. Sends an HMAC-signed POST to the Pi webhook URL *(step commented out for now)*
5. The Pi validates the signature and runs `aperio-watch-deploy.sh`

#### The deploy script on the Pi (`aperio-watch-deploy.sh`)

```mermaid
graph TD
    A[Webhook received] --> B[kubectl apply -f manifests]
    B --> C[kubectl rollout restart deploy/aperio]
    C --> D(Image pulled from ghcr.io)
    D --> E[kubectl rollout status]
    E --> F[Run db migrations]
```

The image is built in GitHub CI (native ARM64 runner), pushed to
`ghcr.io/baiganio/aperio:latest`, then pulled by k3s when the Deployment
restarts. No local Docker build or image import needed on the Pi.

---

## 7. Manual Deploy (no webhook)

If you don't want to set up the webhook, use `deploy.sh` directly:

```bash
# On the Pi:
cd /home/pi/aperio-k3s
./deploy.sh
```

Or for a quick image rebuild and restart:

```bash
# Trigger a rebuild via GitHub — or force a fresh pull:
kubectl -n aperio rollout restart deploy/aperio
kubectl -n aperio rollout status deploy/aperio --timeout=180s
kubectl -n aperio exec deploy/aperio -- node db/migrate.js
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

On the Pi:

```bash
sudo journalctl -u aperio-webhook -f
# Trigger a test:
curl -X POST http://localhost:9001 \
  -H "Content-Type: application/json" \
  -H "X-Hub-Signature-256: sha256=$(echo -n '{"test":true}' | openssl sha256 -hmac 'your-secret' | awk '{print $2}')" \
  -d '{"test":true}'
```

On GitHub, check the Actions run logs for the HTTP response code.

### Port already in use on the Pi

If port 9001 is already taken, change to 9002 (or any free port):

```bash
# Edit the service file
sudo sed -i 's/-port 9001/-port 9002/' /etc/systemd/system/aperio-webhook.service
# Update the webhook config to match
sudo sed -i 's/localhost:9001/localhost:9002/' /etc/webhook.d/aperio.conf
# Restart
sudo systemctl daemon-reload && sudo systemctl restart aperio-webhook
```

Also update `APERIO_PI_WEBHOOK_URL` in GitHub secrets to match.

### NodePort not accessible

If you need external DB access via `30808`:

```bash
kubectl -n aperio apply -f /home/pi/aperio-k3s/postgres-nodeport.yaml
```

Check the node's firewall — port 30808 must be open.

---

## File Inventory

### In `aperio/.github/workflows/` (stays in the aperio repo)

- `cd.k3s-deploy.yml` — GitHub Actions workflow

### In `k3s-pi5/aperio-k3s/` or `aperio/k8s/` (move to the Pi)

```
aperio-k3s/
├── namespace.yaml                # aperio namespace
├── secrets.yaml                  # Reference only (deploy.sh generates the Secret)
├── configmap.yaml                # First-boot defaults (AI, embeddings)
├── postgres.yaml                 # StatefulSet + headless svc (5432)
├── postgres-nodeport.yaml        # NodePort (30808 → 5432)
├── aperio.yaml                   # Deployment + ClusterIP (31337)
├── ingress.yaml                  # Traefik IngressRoute
├── deploy.sh                     # Initial deploy script
├── aperio-webhook.conf           # Webhook receiver config
├── aperio-webhook.service        # systemd unit for webhook
├── aperio-watch-deploy.sh        # CI/CD deploy script
└── k3s-instructions.md           # This file
```
