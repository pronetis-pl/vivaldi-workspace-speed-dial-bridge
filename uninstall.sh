#!/usr/bin/env bash
set -euo pipefail

target_dir="${VIVALDI_RESOURCE_DIR:-/opt/vivaldi/resources/vivaldi}"
bridge_file="$target_dir/workspace-speeddial-bridge.js"

run() {
  if [ -w "$target_dir" ]; then
    "$@"
  else
    sudo "$@"
  fi
}

restore_if_present() {
  local file="$1"
  local backup="$file.workspace-speeddial-bridge.bak"
  if [ -f "$backup" ]; then
    run cp "$backup" "$file"
  else
    echo "No backup found for $file; leaving it unchanged." >&2
  fi
}

restore_if_present "$target_dir/window.html"
restore_if_present "$target_dir/main.html"
if [ -f "$bridge_file" ]; then
  run rm "$bridge_file"
fi

echo "Uninstalled. Restart Vivaldi to finish."
