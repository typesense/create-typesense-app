#!/usr/bin/env bash
# Records docs/demo.gif with vhs.
#
#   docs/record-demo.sh
#
# Uses a private working directory and the bundled products fixture.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

command -v vhs >/dev/null || { echo "vhs is not installed: brew install vhs"; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running."; exit 1; }

# Keep these in sync with the command and framework in demo.tape.
for port in 8110 5173; do
  if (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null; then
    echo "The demo needs a free port $port."
    exit 1
  fi
done

docker image inspect typesense/typesense:30.2 >/dev/null 2>&1 ||
  docker pull --quiet typesense/typesense:30.2 >/dev/null

echo "==> Building"
npm run build >/dev/null

export npm_config_prefer_offline=true

# Commands that the recorded run finds first on PATH.
shim="$(mktemp -d)"
export PATH="$shim:$PATH"

# Run this checkout for the demo command, even before the release reaches npm.
# Framework scaffolders still use the real npx.
real_npx="$(command -v npx)"
cat > "$shim/npx" <<SHIM
#!/bin/sh
case "\$1" in
  create-typesense-app*)
    shift
    exec node "$repo/dist/index.js" "\$@"
    ;;
esac
exec "$real_npx" "\$@"
SHIM
chmod +x "$shim/npx"

# After the run, the CLI opens the app in the browser. These stand-ins keep a
# browser window from opening on the recording machine; the GIF shows only the
# terminal anyway.
for opener in open xdg-open; do
  printf '#!/bin/sh\nexit 0\n' > "$shim/$opener"
  chmod +x "$shim/$opener"
done

# The dev server prints a Network: line with this machine's LAN address. Hide
# the machine's network interfaces from every Node process in the recording, so
# that the address does not end up in a public GIF.
cat > "$shim/hide-network.cjs" <<'PRELOAD'
const os = require('node:os')
const all = os.networkInterfaces
os.networkInterfaces = () =>
  Object.fromEntries(
    Object.entries(all()).map(([name, addresses]) => [name, addresses.filter((a) => a.internal)]),
  )
PRELOAD
export NODE_OPTIONS="--require $shim/hide-network.cjs"

CTA_DEMO_DIR="$(mktemp -d /tmp/cta-demo.XXXXXX)"
export CTA_DEMO_DIR
remove_demo() {
  if [ -f "$CTA_DEMO_DIR/my-search-app/docker-compose.yml" ]; then
    (cd "$CTA_DEMO_DIR/my-search-app" && docker compose down --volumes >/dev/null 2>&1) || true
  fi
  rm -rf "$CTA_DEMO_DIR" "$shim"
}
trap remove_demo EXIT
cp test/fixtures/products.json "$CTA_DEMO_DIR/products.json"
echo "==> Recording in $CTA_DEMO_DIR"

vhs docs/demo.tape

echo "==> Done: $(du -h docs/demo.gif | cut -f1) at docs/demo.gif"
