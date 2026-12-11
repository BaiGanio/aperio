#!/usr/bin/env bash
set -euo pipefail

exec 9>/run/aperio-deploy.lock
flock 9

k3s crictl pull ghcr.io/baiganio/aperio:latest
k3s kubectl -n aperio rollout restart deploy/aperio
k3s kubectl -n aperio rollout status deploy/aperio --timeout=10m
