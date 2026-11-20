#!/bin/zsh
set -eu
cd -- "$(dirname -- "$0")/apps/web"
export PATH="/Users/heng/.nvm/versions/node/v22.22.2/bin:$PATH"
export OPENFILM_AD_LUNA_TRANSPORT="${OPENFILM_AD_LUNA_TRANSPORT:-codex}"
if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:3101/projects >/dev/null 2>&1; then
  open http://127.0.0.1:3101/projects
  exit 0
fi
echo 'OpenCut Classic: http://127.0.0.1:3101/projects'
echo 'Press Control-C in this window to stop.'
exec bun run dev --hostname 127.0.0.1 --port 3101
