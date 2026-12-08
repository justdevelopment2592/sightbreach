#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

ASEPRITE_BIN=""
if command -v aseprite >/dev/null 2>&1; then
  ASEPRITE_BIN="$(command -v aseprite)"
elif [ -x "/Applications/Aseprite.app/Contents/MacOS/aseprite" ]; then
  ASEPRITE_BIN="/Applications/Aseprite.app/Contents/MacOS/aseprite"
elif [ -x "$HOME/Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite" ]; then
  ASEPRITE_BIN="$HOME/Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite"
fi

if [ -n "$ASEPRITE_BIN" ]; then
  echo "Found Aseprite at: $ASEPRITE_BIN"
  "$ASEPRITE_BIN" -b --script aseprite/generate_all.lua
else
  echo "Aseprite CLI not installed — running built-in Aseprite-compatible pixel generator..."
  node scripts/generate-pixel-assets.mjs
fi
