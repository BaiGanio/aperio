#!/usr/bin/env bash
# deploy.sh — apply all Aperio k3s manifests in order.
#
# Usage:
#   chmod +x deploy.sh
#   ./deploy.sh
#
# Or apply a single file:
#   kubectl apply -f aperio.yaml

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KUBECTL="${KUBECTL:-kubectl}"

echo "=== Aperio k3s deploy ==="
echo "Using kubectl: $(command -v "$KUBECTL")"
echo

apply() {
  local file="$1"
  echo "→ Applying $file ..."
  "$KUBECTL" apply -f "$SCRIPT_DIR/$file"
}

# Create aperio-secrets once, with random values, instead of applying the
# committed secrets.yaml: its example password (aperio_secret) makes the app
# refuse to start (db/postgres/store.js assertNonDefaultDbUrl), and a real
# password must never live in the repo. Re-runs keep the existing value.
ensure_secrets() {
  local ns=aperio name=aperio-secrets
  if ! "$KUBECTL" -n "$ns" get secret "$name" >/dev/null 2>&1; then
    echo "→ Creating secret $name with a random postgres-password ..."
    "$KUBECTL" -n "$ns" create secret generic "$name" \
      --from-literal=postgres-password="$(openssl rand -hex 24)"
    "$KUBECTL" -n "$ns" label secret "$name" app.kubernetes.io/part-of=aperio
    return
  fi
  local pw
  pw="$("$KUBECTL" -n "$ns" get secret "$name" -o jsonpath='{.data.postgres-password}' | base64 -d)"
  if [ "$pw" = "aperio_secret" ]; then
    echo "✗ $name still holds the example Postgres password (aperio_secret)." >&2
    echo "  Aperio refuses to start with it. Postgres already uses it, so change it" >&2
    echo "  in Postgres first (ALTER USER aperio PASSWORD '...'), then in the secret." >&2
    exit 1
  fi
}

ensure_login_secret() {
  local ns=aperio name=aperio-oidc secret
  if "$KUBECTL" -n "$ns" get secret "$name" >/dev/null 2>&1; then return; fi
  read -rsp "Paste the aperio-web client secret from Keycloak (it stays hidden), then press Enter: " secret
  echo
  if [ -z "$secret" ]; then
    echo "✗ No client secret. Aperio cannot start without it." >&2
    exit 1
  fi
  printf '%s' "$secret" | "$KUBECTL" -n "$ns" create secret generic "$name" --from-file=client-secret=/dev/stdin
  "$KUBECTL" -n "$ns" label secret "$name" app.kubernetes.io/part-of=aperio
}

# Order matters: namespace first, then secrets, then infrastructure, then app.
apply namespace.yaml
ensure_secrets
ensure_login_secret
apply configmap.yaml
# The compact Pi identity, seeded into var/id/ by aperio.yaml's init container.
echo "→ Building configmap aperio-identity from identity-compact/ ..."
"$KUBECTL" -n aperio create configmap aperio-identity \
  --from-file="$SCRIPT_DIR/identity-compact/" --dry-run=client -o yaml \
  | "$KUBECTL" apply -f -
apply postgres.yaml
# Optional — uncomment if you need external DB access:
# apply postgres-nodeport.yaml

echo
echo "→ Waiting for PostgreSQL to be ready..."
# rollout status, not "wait pod -l": right after apply the StatefulSet has not
# created its pod yet, and "kubectl wait" on a selector that matches nothing
# fails at once ("no matching resources found"), aborting the script.
"$KUBECTL" -n aperio rollout status statefulset/postgres --timeout=300s

apply aperio.yaml
apply ingress.yaml

echo
echo "→ Waiting for Aperio to be ready..."
# First start can be slow on a Pi (migrations, embedder warm-up).
"$KUBECTL" -n aperio rollout status deploy/aperio --timeout=600s

echo
echo "=== Deploy complete ==="
echo
"$KUBECTL" -n aperio get pods,svc,ingressroute
echo
echo "Port-forward to test:  kubectl -n aperio port-forward svc/aperio 31337:31337"
echo "Ingress (if DNS set):  https://aperio.live"
echo
echo "Run migrations:"
echo "  # Build the migration image or exec into the pod:"
echo "  kubectl -n aperio exec deploy/aperio -- node db/migrate.js"
echo
echo "First-run setup:"
echo "  # Aperio's bootstrap wizard runs on first request. Open https://aperio.live"
