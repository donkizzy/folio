#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -x .venv/bin/python ]]; then
  echo "Install the Python environment first (see README.md)." >&2; exit 1
fi
if [[ ! -e dist/index.html ]]; then npm run build; fi
exec .venv/bin/python -m uvicorn server.app:api --host 127.0.0.1 --port "${PORT:-8765}" --no-access-log
