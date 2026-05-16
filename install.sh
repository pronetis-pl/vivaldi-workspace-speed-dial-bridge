#!/usr/bin/env bash
set -euo pipefail

src_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target_dir="${VIVALDI_RESOURCE_DIR:-/opt/vivaldi/resources/vivaldi}"
bridge_file="$target_dir/workspace-speeddial-bridge.js"
window_file="$target_dir/window.html"
main_file="$target_dir/main.html"

run() {
  if [ -w "$target_dir" ]; then
    "$@"
  else
    sudo "$@"
  fi
}

require_file() {
  if [ ! -f "$1" ]; then
    echo "Missing required Vivaldi file: $1" >&2
    exit 1
  fi
}

backup_once() {
  local file="$1"
  local backup="$file.workspace-speeddial-bridge.bak"
  if [ ! -f "$backup" ]; then
    run cp "$file" "$backup"
  fi
}

inject_script() {
  local file="$1"
  if ! grep -q 'workspace-speeddial-bridge.js' "$file"; then
    run python3 - "$file" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text()
tag = '    <script src="workspace-speeddial-bridge.js"></script>\n'
if '</body>' not in text:
    raise SystemExit(f'Cannot find </body> in {path}')
path.write_text(text.replace('</body>', f'{tag}</body>', 1))
PY
  fi
}

require_file "$window_file"
require_file "$main_file"
backup_once "$window_file"
backup_once "$main_file"
run cp "$src_dir/workspace-speeddial-bridge.js" "$bridge_file"
inject_script "$window_file"
inject_script "$main_file"

echo "Installed. Restart Vivaldi to load the bridge."
