#!/usr/bin/env bash
set -euo pipefail

exec 9>/run/aperio-deploy.lock
flock 9

image=ghcr.io/baiganio/aperio:latest
running="$(k3s kubectl -n aperio get pods -l app=aperio -o 'jsonpath={.items[*].status.containerStatuses[0].imageID}')"
k3s crictl pull "$image"
newest="$(k3s crictl inspecti -o go-template --template '{{index .status.repoDigests 0}}' "$image")" || newest=unknown
if [ "$running" = "$newest" ]; then
  echo "Aperio already runs the newest version."
  exit 0
fi

k3s kubectl -n aperio rollout restart deploy/aperio
k3s kubectl -n aperio rollout status deploy/aperio --timeout=10m
