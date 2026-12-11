#!/bin/sh
set -eu

source_dir="$1"
var_dir="$2"
live_dir="$var_dir/id"
seed_dir="$var_dir/.identity-seed"
mkdir -p "$live_dir" "$seed_dir"

for file in "$source_dir"/*.md; do
  name="$(basename "$file")"
  live="$live_dir/$name"
  seed="$seed_dir/$name"
  if [ -e "$live" ] && ! cmp -s "$seed" "$live" && ! cmp -s "$file" "$live"; then
    echo "keep your edit: $live"
  elif [ "${AI_PROVIDER:-}" = llamacpp ]; then
    cp "$file" "$live"
    cp "$file" "$seed"
    echo "short prompt: $name"
  else
    rm -f "$live" "$seed"
    echo "full prompt: $name"
  fi
done
