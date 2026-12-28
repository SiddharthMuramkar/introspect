#!/usr/bin/env bash
set -euo pipefail

# Single local command to run look-lock checks/updates inside the exact pinned
# linux/amd64 Playwright container image used in CI.
#
# Usage:
#   bash scripts/look-lock.sh check [--base-ref origin/main]
#   bash scripts/look-lock.sh update

IMAGE="mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199"
PNPM_VERSION="12.21.0"

MODE="${1:-check}"
if [[ "$MODE" != "check" && "$MODE" != "update" ]]; then
  echo "Usage: $0 [check|update] [extra args for look-lock-verify.ts]" >&2
  exit 2
fi
shift || true

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_OS="$(uname -s)"

# If already running inside the Linux x86_64 Playwright container (e.g. GitHub Actions `container:`),
# invoke directly without nested Docker.
if [[ "$HOST_OS" == "Linux" && "$(uname -m)" == "x86_64" && -d "/ms-playwright" && -f "/.dockerenv" ]]; then
  exec pnpm exec tsx scripts/look-lock-verify.ts --mode "$MODE" "$@"
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is required to run look-lock screenshots inside the pinned linux/amd64 container." >&2
  exit 1
fi

# Stable per-worktree hash so concurrent worktrees never share node_modules or .next volumes,
# while sharing the immutable pnpm store cache across runs and clean checkouts.
if command -v sha256sum >/dev/null 2>&1; then
  WORKTREE_HASH="$(printf '%s' "$REPO_ROOT" | sha256sum | cut -c1-12)"
elif command -v shasum >/dev/null 2>&1; then
  WORKTREE_HASH="$(printf '%s' "$REPO_ROOT" | shasum -a 256 | cut -c1-12)"
else
  WORKTREE_HASH="default"
fi

NM_VOLUME="introspect-look-lock-nm-${WORKTREE_HASH}"
NEXT_VOLUME="introspect-look-lock-next-${WORKTREE_HASH}"
PNPM_VOLUME="introspect-look-lock-pnpm"

DEFAULT_DB_URL="postgresql://introspect:introspect@127.0.0.1:5439/introspect_test"
RAW_DB_URL="${TEST_DATABASE_URL:-${DATABASE_URL:-$DEFAULT_DB_URL}}"
PW_PORT="${PLAYWRIGHT_PORT:-3241}"

DOCKER_NET_ARGS=()
CONTAINER_DB_URL="$RAW_DB_URL"
HOST_UID_ARGS=()

if [[ "$HOST_OS" == "Linux" ]]; then
  # On Linux, --network host lets the container reach local Postgres on 127.0.0.1:5439 directly.
  DOCKER_NET_ARGS=(--network host)
  HOST_UID_ARGS=(-e "HOST_UID=$(id -u)" -e "HOST_GID=$(id -g)")
else
  # On macOS (or Windows Docker Desktop), rewrite localhost/127.0.0.1 to host.docker.internal.
  DOCKER_NET_ARGS=(--add-host=host.docker.internal:host-gateway)
  CONTAINER_DB_URL="${RAW_DB_URL//127.0.0.1/host.docker.internal}"
  CONTAINER_DB_URL="${CONTAINER_DB_URL//localhost/host.docker.internal}"
fi

# Forward optional git-dir mount if running inside a git worktree so git commands work inside /work.
EXTRA_MOUNTS=()
if [[ -f "$REPO_ROOT/.git" ]]; then
  GIT_COMMON_DIR="$(git -C "$REPO_ROOT" rev-parse --git-common-dir)"
  if [[ "$GIT_COMMON_DIR" != /* ]]; then
    GIT_COMMON_DIR="$(cd "$REPO_ROOT/$GIT_COMMON_DIR" && pwd)"
  fi
  EXTRA_MOUNTS+=(-v "$GIT_COMMON_DIR:$GIT_COMMON_DIR:ro")
fi

# Forward optional private content repo (read-only) if present alongside the repo for overlap checks.
PRIVATE_DIR_ENV=()
for candidate in \
  "${INTROSPECT_PRIVATE_CONTENT_DIR:-}" \
  "$REPO_ROOT/content-private" \
  "$REPO_ROOT/../introspect-content" \
  "$REPO_ROOT/../../../../introspect-content"; do
  if [[ -n "$candidate" && -d "$candidate" && ( -d "$candidate/topic-tests" || -d "$candidate/mock-exams" ) ]]; then
    ABS_PRIVATE="$(cd "$candidate" && pwd)"
    EXTRA_MOUNTS+=(-v "$ABS_PRIVATE:/private-content:ro")
    PRIVATE_DIR_ENV=(-e "INTROSPECT_PRIVATE_CONTENT_DIR=/private-content")
    break
  fi
done

# Forward optional GitHub credentials for PR issue verification when present in environment.
GH_ENV=()
if [[ -n "${GITHUB_TOKEN:-}" ]]; then
  GH_ENV+=(-e "GITHUB_TOKEN=$GITHUB_TOKEN")
fi
if [[ -n "${GITHUB_REPOSITORY:-}" ]]; then
  GH_ENV+=(-e "GITHUB_REPOSITORY=$GITHUB_REPOSITORY")
fi

# Pre-create mountpoint directories as the host user so Docker never creates root-owned
# directories inside the repository on a clean checkout.
mkdir -p "$REPO_ROOT/node_modules" "$REPO_ROOT/.next"

exec docker run --rm \
  --platform linux/amd64 \
  --init \
  --ipc=host \
  "${DOCKER_NET_ARGS[@]}" \
  "${HOST_UID_ARGS[@]}" \
  "${PRIVATE_DIR_ENV[@]}" \
  "${GH_ENV[@]}" \
  -e "CI=${CI:-}" \
  -e "TZ=UTC" \
  -e "NEXT_TELEMETRY_DISABLED=1" \
  -e "PLAYWRIGHT_PORT=$PW_PORT" \
  -e "TEST_DATABASE_URL=$CONTAINER_DB_URL" \
  -e "DATABASE_URL=$CONTAINER_DB_URL" \
  -e "DATABASE_URL_UNPOOLED=$CONTAINER_DB_URL" \
  -e "PNPM_HOME=/pnpm-cache/bin" \
  -e "PNPM_VERSION=$PNPM_VERSION" \
  -e "LOOK_LOCK_MODE=$MODE" \
  -v "$REPO_ROOT:/work" \
  -v "$NM_VOLUME:/work/node_modules" \
  -v "$NEXT_VOLUME:/work/.next" \
  -v "$PNPM_VOLUME:/pnpm-cache" \
  "${EXTRA_MOUNTS[@]}" \
  -w /work \
  "$IMAGE" \
  bash -c '
    set -euo pipefail
    export PATH="/pnpm-cache/bin:$PATH"
    git config --global --add safe.directory /work >/dev/null 2>&1 || true
    git config --global --add safe.directory /private-content >/dev/null 2>&1 || true

    cleanup_ownership() {
      if [[ -n "${HOST_UID:-}" && -n "${HOST_GID:-}" ]]; then
        for p in tests/visual/baselines tests/visual/design-tokens.baseline.json test-results next-env.d.ts; do
          if [[ -e "/work/$p" ]]; then
            chown -R "${HOST_UID}:${HOST_GID}" "/work/$p" 2>/dev/null || true
          fi
        done
      fi
    }
    trap cleanup_ownership EXIT

    if [[ ! -x /pnpm-cache/bin/pnpm ]] || [[ "$(/pnpm-cache/bin/pnpm --version 2>/dev/null || true)" != "$PNPM_VERSION" ]]; then
      mkdir -p /pnpm-cache/bin /pnpm-cache/store
      npm install --no-fund --no-audit --prefix /pnpm-cache -g "pnpm@${PNPM_VERSION}"
    fi

    LOCK_SHA="$(sha256sum /work/pnpm-lock.yaml | cut -d" " -f1)"
    if [[ ! -f /work/node_modules/.look-lock-sha ]] || [[ "$(cat /work/node_modules/.look-lock-sha)" != "$LOCK_SHA" ]]; then
      pnpm config set store-dir /pnpm-cache/store >/dev/null 2>&1 || true
      pnpm install --frozen-lockfile --prefer-offline
      printf "%s" "$LOCK_SHA" > /work/node_modules/.look-lock-sha
    fi

    pnpm exec tsx scripts/look-lock-verify.ts --mode "$LOOK_LOCK_MODE" "$@"
  ' -- "$@"
