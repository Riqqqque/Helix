#!/usr/bin/env bash
# Build the simulated player image the way the broker does and prove that its
# unprivileged user can load the client. No Minecraft server is involved.
# Usage: test-player-image.sh [0|1]  (DOCKER_BUILDKIT value, both by default)
set -Eeuo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
staging="$(mktemp -d)"
image="helix-benchmark-check:$$-$RANDOM"
cleanup() {
  docker image rm --force "$image" >/dev/null 2>&1 || true
  rm -rf -- "$staging"
}
trap cleanup EXIT

# The broker stages exactly these files, private to root. See ASSETS in
# crates/helix-privd/src/native/benchmark.rs.
for name in Dockerfile package.json package-lock.json client.mjs; do
  install -m 0600 "$repo/deploy/benchmark/$name" "$staging/$name"
done

# The same restrictions as the broker, without any network to reach.
run_client() {
  docker run --rm --network none --user 1000:1000 --cap-drop ALL \
    --security-opt no-new-privileges --read-only \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m \
    --memory 1024m --memory-swap 1024m --pids-limit 64 --cpus 1 "$@"
}

# Hosts without buildx use the legacy builder, so check both.
for buildkit in ${1:-0 1}; do
  DOCKER_BUILDKIT="$buildkit" docker build --quiet --tag "$image" "$staging" >/dev/null

  run_client --entrypoint /bin/sh "$image" -c \
    'for f in client.mjs package.json package-lock.json; do test -r "$f" || { echo "uid $(id -u) cannot read $f" >&2; exit 1; }; done'

  # Nothing listens on this port. Exit code 20 means the client started, tried to
  # join and gave up. Any other code means that it never got that far.
  code=0
  run_client --env MC_VERSION=1.21.1 --env GAME_PORT=25565 --env PLAYERS=1 \
    --env DURATION_SECONDS=10 "$image" >/dev/null || code=$?
  if [[ "$code" != 20 ]]; then
    echo "the player client exited with $code instead of 20 (DOCKER_BUILDKIT=$buildkit)" >&2
    exit 1
  fi
  docker image rm --force "$image" >/dev/null
  echo "player image ok (DOCKER_BUILDKIT=$buildkit)"
done
