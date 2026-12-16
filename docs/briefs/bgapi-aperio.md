# Brief: BGAPI calls Aperio (aperio)

> Status: APPROVED 2026-12-16. Copied from baiganio-platform `plans/bgapi-aperio/brief-aperio.md`. Do not edit it here.
> To change it, open an issue in `BaiGanio/baiganio-platform` (template "Change request").
> Master plan: baiganio-platform `plans/bgapi-aperio/README.md` (private).
> This brief has all you need. You do not need the platform repo.

## Goal

BGAPI (the BaiGanio .NET API) runs on the same k3s Pi. Its ScroogeCorp module asks Aperio to read trade documents.
Aperio gets 2 routes for it, a token that opens only these 2 routes, and a read-only intake folder.

## Facts

| Item | Value |
|---|---|
| Caller | BGAPI pod, namespace `bgapi`, calls `http://aperio.aperio.svc.cluster.local:31337` (already in `APERIO_ALLOWED_HOSTS`) |
| Headers | `Authorization: Bearer <APERIO_SERVICE_TOKEN>`, `X-Aperio-Client: bgapi` (so `netGuard` does not change) |
| Token | `APERIO_SERVICE_TOKEN`, env from k8s Secret `aperio-service-token` (key `token`). Works **only** on the 2 routes below. |
| Intake folder | `APERIO_INTAKE_DIR=/intake`, read-only `hostPath` mount of `/srv/scroogecorp/intake`. BGAPI writes the files. |
| BGAPI timeout | 3 minutes per call |
| Vision model on the Pi | None found on 2026-12-16 (no `mmproj` in the log). Then `vision/extract` must answer 503 `no_vision_model`, not hang. |
| Nodes | One node, `jupiter`. `hostPath` is safe. |

## Contract

Both routes: JSON in, JSON out, camelCase. No token or a wrong token → 401 `{ "error": "unauthorized" }`.
The service token on any other route → 401.

### `POST /api/vision/extract`

| Field | Type | Rule |
|---|---|---|
| `data` | string | Base64 of the image. Max 8 MB after decoding. |
| `prompt` | string | Max 8000 characters. |
| `model` | string | A hint (BGAPI sends `qwen3-vl:8b`). You may use Aperio's own vision model instead. |

- 200 `{ "response": "<text>" }`. The text should hold one JSON object with the fields the prompt asks for.
- 400 `{ "error": "bad_request" }`: a field is missing or not base64.
- 413 `{ "error": "too_large" }`: over 8 MB. Give this route its own body limit (about 12 MB); the global `express.json` limit is 256 kB.
- 503 `{ "error": "no_vision_model" }`: no model that reads images.

### `POST /api/documents/resolve`

| Field | Type | Rule |
|---|---|---|
| `documentId` | string | File name in the intake folder. Use only the base name (no `/`, no `..`). |
| `hash` | string | SHA-256 of the file, hex. BGAPI sends upper case. Compare without case. |
| `gaps` | string[] | Field names BGAPI still needs. |
| `prompt` | string | Max 8000 characters. |

- Read `<APERIO_INTAKE_DIR>/<documentId>`. Index it in docgraph if it is not indexed yet.
  You may use other documents in the intake folder (for example the matching Letter of Credit).
- 200 `{ "response": "<text>", "sources": ["<file name>", ...] }`. `sources` lists the files used.
- 404 `{ "error": "document_not_found" }`.
- 409 `{ "error": "hash_mismatch" }`.

## Work

1. The 2 routes, as above.
2. `APERIO_SERVICE_TOKEN`: accept it (constant-time compare, like `APERIO_AUTH_TOKEN`) on these 2 routes only,
   also when `APERIO_REQUIRE_AUTH=on`. A signed-in owner may call them too.
3. `APERIO_INTAKE_DIR`: add it to the allowed paths. Not set → `resolve` answers 404.
4. `k8s/aperio.yaml`: `hostPath` volume `/srv/scroogecorp/intake` (type `DirectoryOrCreate`), mounted read-only at `/intake`;
   env `APERIO_INTAKE_DIR=/intake`; env `APERIO_SERVICE_TOKEN` from Secret `aperio-service-token`, key `token`.
   No secret value in the repo (public repo).
5. Tests: 401 without token, 401 with the service token on another route, 400, 413, 404, 409, 200 with a fake model.

## Works when

1. `curl` in the cluster with the token and header: `/api/vision/extract` with a small invoice image → 200 and a `response`.
2. `/api/documents/resolve` for a file in `/intake` → 200 with `sources`. A wrong `hash` → 409.
3. The service token on `/api/memories` (or any other route) → 401.
4. No token → 401.

## Out of scope

BGAPI code. Calls from outside the cluster. Storing files by hash.
