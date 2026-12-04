#!/usr/bin/env bash
# Start Metro on Node 22+: Expo 58 / Metro use Promise.withResolvers (Node >= 22),
# so plain `npx expo start` crashes on Node 20. Picks Node 22 if nvm has it.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE22="${NODE22:-/c/Users/rahul/AppData/Local/nvm/v22.20.0/node.exe}"

if [ -x "$NODE22" ]; then
  node_bin="$NODE22"
else
  node_bin="$(command -v node)"
fi

# Clear the injected NODE_OPTIONS so Metro binds 0.0.0.0, not 127.0.0.1.
NODE_OPTIONS= exec "$node_bin" "$here/node_modules/expo/bin/cli" start --host lan "$@"
