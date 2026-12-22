#!/bin/sh
# Glassbox guided installer.
# Run from anywhere: ./setup.sh [--yes] [--dry-run] [--no-browser] [--no-path] [--no-mcp]
set -eu

# Resolve this script's folder without relying on readlink -f (macOS lacks it).
case "$0" in
  */*) SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) ;;
  *) SCRIPT_DIR=$(CDPATH= cd -- . && pwd) ;;
esac
BIN="$SCRIPT_DIR/bin/glassbox.js"

DRY_RUN=0
for arg in "$@"; do
  if [ "$arg" = "--dry-run" ]; then DRY_RUN=1; fi
done

say() { printf '%s\n' "$*"; }
fail() { printf 'glassbox setup: %s\n' "$*" >&2; exit 1; }

# 1. Node.js 20 or newer.
if ! command -v node >/dev/null 2>&1; then
  say "Node.js 20 or newer is required, but 'node' was not found on PATH."
  say "Install it from https://nodejs.org (or with your package manager), then rerun ./setup.sh."
  exit 1
fi
NODE_MAJOR=$(node -p "Number(process.versions.node.split('.')[0])")
if [ "$NODE_MAJOR" -lt 20 ]; then
  fail "Node.js 20 or newer is required. Found $(node -v). Install a newer Node.js, then rerun ./setup.sh."
fi
say "Node.js $(node -v) detected."

if [ ! -f "$BIN" ]; then
  fail "CLI entry not found at $BIN. Run setup.sh from a complete Glassbox checkout."
fi

# 2. Runtime dependencies (read-only check).
deps_present() {
  (cd "$SCRIPT_DIR" && node --input-type=module -e "
    try {
      await import('@modelcontextprotocol/sdk/server/mcp.js');
      await import('zod');
      await import('@electron/asar');
      await import('playwright');
    } catch {
      process.exit(1);
    }
  " >/dev/null 2>&1)
}

if deps_present; then
  say "Runtime packages are already installed."
else
  if [ "$DRY_RUN" -eq 1 ]; then
    say "Runtime packages are not installed. A dry run will not change that."
    say "Run ./setup.sh without --dry-run to install them first."
    exit 0
  fi
  say "Runtime packages are missing (the MCP SDK, zod, Playwright, and the ASAR reader)."
  say "They are installed locally into: $SCRIPT_DIR/node_modules"
  printf 'Install required packages now? (y/N) '
  ANSWER=''
  IFS= read -r ANSWER || ANSWER=''
  case "$ANSWER" in
    y|Y|yes|YES)
      if [ -f "$SCRIPT_DIR/package-lock.json" ]; then
        say "Running npm ci --omit=dev ..."
        (cd "$SCRIPT_DIR" && npm ci --omit=dev) || fail "npm ci failed. Check your network connection, then rerun ./setup.sh."
      else
        say "Running npm install --omit=dev ..."
        (cd "$SCRIPT_DIR" && npm install --omit=dev) || fail "npm install failed. Check your network connection, then rerun ./setup.sh."
      fi
      ;;
    *)
      say "No changes made. Rerun ./setup.sh when you are ready."
      exit 1
      ;;
  esac
  if ! deps_present; then
    fail "Dependencies are still incomplete after install. Run 'npm ci --omit=dev' in $SCRIPT_DIR, then rerun ./setup.sh."
  fi
  say "Runtime packages installed."
fi

# 3. Hand over to the guided setup (checks, asks before each change, writes history).
exec node "$BIN" setup "$@"
