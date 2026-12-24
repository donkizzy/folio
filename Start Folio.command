#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
echo "Folio runs at http://127.0.0.1:8765"
echo "Keep this window open while writing. Press Ctrl+C to stop."
exec bash scripts/start.sh
