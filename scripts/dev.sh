#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DATA_DIR="${DATA_DIR:-$ROOT_DIR/data}"
EXPORT_DIR="${EXPORT_DIR:-$ROOT_DIR/web/public/data}"
DATA_MODE="${NEXT_PUBLIC_DATA_MODE:-api}"
API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-3000}"

mkdir -p "$DATA_DIR" "$EXPORT_DIR"

if [ ! -d "$ROOT_DIR/.venv" ]; then
  echo "[dev.sh] Creating Python virtual environment at .venv..."
  if command -v uv >/dev/null 2>&1; then
    uv venv "$ROOT_DIR/.venv"
    uv pip install --python "$ROOT_DIR/.venv/bin/python" -e ".[dev]"
  else
    python3 -m venv "$ROOT_DIR/.venv"
    "$ROOT_DIR/.venv/bin/pip" install --upgrade pip
    "$ROOT_DIR/.venv/bin/pip" install -e ".[dev]"
  fi
fi

PYTHON="$ROOT_DIR/.venv/bin/python"
export PYTHONPATH="$ROOT_DIR"
export DATA_DIR

echo "[dev.sh] Running initial 8-stage replay cycle across NFL, NBA, MLB, NHL..."
"$PYTHON" -m automation.runner \
  --sport all \
  --mode replay \
  --data-dir "$DATA_DIR" \
  --export-dir "$EXPORT_DIR" \
  --triggered-by startup

API_PID=""
WEB_PID=""

cleanup() {
  local exit_code=$?
  echo ""
  echo "[dev.sh] Shutting down TugDaddyBets services..."
  if [ -n "$WEB_PID" ] && kill -0 "$WEB_PID" 2>/dev/null; then
    kill -TERM "$WEB_PID" 2>/dev/null || true
    wait "$WEB_PID" 2>/dev/null || true
  fi
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then
    kill -TERM "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
  exit "$exit_code"
}
trap cleanup INT TERM EXIT

echo "[dev.sh] Starting FastAPI gateway on :$API_PORT..."
"$PYTHON" -m uvicorn backend.api.main:app --host 127.0.0.1 --port "$API_PORT" &
API_PID=$!

echo "[dev.sh] Waiting for FastAPI /healthz..."
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$API_PORT/healthz" >/dev/null 2>&1; then
    echo "[dev.sh] FastAPI ready at http://127.0.0.1:$API_PORT"
    break
  fi
  if [ "$i" -eq 40 ]; then
    echo "[dev.sh] ERROR: FastAPI failed readiness check." >&2
    exit 1
  fi
  sleep 0.5
done

echo "[dev.sh] Starting Next.js web app on :$WEB_PORT (NEXT_PUBLIC_DATA_MODE=$DATA_MODE)..."
NEXT_PUBLIC_DATA_MODE="$DATA_MODE" \
INTERNAL_API_ORIGIN="http://127.0.0.1:$API_PORT" \
NEXT_PUBLIC_STATIC_DATA_BASE_URL="/data" \
pnpm --dir "$ROOT_DIR/web" exec next dev --port "$WEB_PORT" &
WEB_PID=$!

echo "[dev.sh] Waiting for Next.js on :$WEB_PORT..."
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$WEB_PORT" >/dev/null 2>&1; then
    echo "[dev.sh] Next.js ready at http://127.0.0.1:$WEB_PORT"
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "[dev.sh] ERROR: Next.js failed readiness check." >&2
    exit 1
  fi
  sleep 0.5
done

echo "[dev.sh] TugDaddyBets v2.0 is running. Press Ctrl+C to stop."
wait -n "$API_PID" "$WEB_PID"
