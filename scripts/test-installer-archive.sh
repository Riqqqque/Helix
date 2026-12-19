#!/usr/bin/env bash
# Exercise the real download, extraction and cached handoff with a tiny local release.
set -euo pipefail
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
src="$root/helix-1.17.0"
mkdir -p "$src/deploy/nginx" "$src/scripts"
touch "$src/compose.yaml" "$src/deploy/nginx/"{15-helix-tls.envsh,default.conf.template}
cat > "$src/scripts/install.sh" <<'EOF'
set -eu
test "$1" = --source
test "$(stat -c %a "$2/deploy/nginx/15-helix-tls.envsh")" = 555
test "$(stat -c %a "$2/deploy/nginx/default.conf.template")" = 444
EOF
chmod 0664 "$src"/deploy/nginx/*
(cd "$root" && tar -czf helix-source-1.17.0.tar.gz helix-1.17.0 && sha256sum helix-source-1.17.0.tar.gz >SHA256SUMS)
# Only substitute the network and privilege boundaries. The handoff runs in a subshell.
run_fixture() (
  set -- --version "${1:-1.17.0}"
  # shellcheck disable=SC1090
  source <(sed '/^main$/d' scripts/install.sh)
  # bootstrap_release is sourced above and uses these three test overrides.
  # shellcheck disable=SC2034
  INSTALL_ROOT="$root/installer"
  # shellcheck disable=SC2317
  need_root() { :; }
  # shellcheck disable=SC2317
  download() { cp "$root/${1##*/}" "$2"; }
  bootstrap_release
)
run_fixture
if run_fixture bad-release >/dev/null 2>&1; then exit 1; fi
release="$root/installer/releases/1.17.0"
rm "$release/compose.yaml"
touch "$release/keep-me"
run_fixture
test -f "$release".incomplete.*/release/keep-me
cached="$root/installer/releases/1.17.0/deploy/nginx"
chmod 0664 "$cached"/*
run_fixture
# Never change permissions through a symlink when retrying from the cache.
touch "$root/untouched"
chmod 0600 "$root/untouched"
ln -sf "$root/untouched" "$cached/15-helix-tls.envsh"
if run_fixture >/dev/null 2>&1; then exit 1; fi
test "$(stat -c %a "$root/untouched")" = 600
rm "$cached/15-helix-tls.envsh"
ln "$root/untouched" "$cached/15-helix-tls.envsh"
if run_fixture >/dev/null 2>&1; then exit 1; fi
test "$(stat -c %a "$root/untouched")" = 600
