#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --policy-only ) ]]; then
  echo 'Usage: reproduce.sh [--policy-only]' >&2
  exit 2
fi
mode=${1:-full}
root=$PWD
bench=comparison/agenttx
peer=data/agenttx-comparison
if [[ -d /Library/Developer/CommandLineTools ]]; then
  export DEVELOPER_DIR="${DEVELOPER_DIR:-/Library/Developer/CommandLineTools}"
fi
export PATH="$root/.tools/node_modules/node/bin:$root/.tools/node_modules/pnpm/bin:$PATH"
if [[ $(node -p 'process.versions.node.split(".")[0]') != 24 ]]; then
  echo 'Use Node.js 24.x' >&2
  exit 1
fi
if [[ -f .tools/node_modules/pnpm/bin/pnpm.cjs ]]; then
  pnpm_cmd=(node "$root/.tools/node_modules/pnpm/bin/pnpm.cjs")
else
  pnpm_cmd=(pnpm)
fi
"${pnpm_cmd[@]}" install --frozen-lockfile
export COMPARISON_PNPM_VERSION=$("${pnpm_cmd[@]}" --version)
commit=$(node -p "require('./$bench/fixtures.json').agentTxCommit")
mkdir -p data
if [[ ! -d "$peer/.git" ]]; then
  git clone --no-checkout https://github.com/bazibaziaghan/agenttx-firewall.git "$peer"
  git -C "$peer" checkout --detach "$commit"
fi
[[ $(git -C "$peer" rev-parse 'HEAD^{commit}') == "$commit" ]] || { echo 'Peer checkout has a different HEAD' >&2; exit 1; }
[[ -z $(git -C "$peer" status --porcelain) ]] || { echo 'Peer checkout has local changes' >&2; exit 1; }
(cd "$peer" && npm ci --workspace agenttx-firewall --ignore-scripts --no-audit --no-fund && npm run build --workspace agenttx-firewall)
surfpool_bin="${SURFPOOL_BIN:-$root/.tools/surfpool}"
if [[ ! -x "$surfpool_bin" ]]; then surfpool_bin=$(command -v surfpool); fi
export COMPARISON_SURFPOOL_VERSION=$("$surfpool_bin" --version)
logdir=$(mktemp -d "${TMPDIR:-/tmp}/cheatsol-agenttx.XXXXXX")
rpc=http://127.0.0.1:18899
if curl -s -m 1 "$rpc" >/dev/null; then echo 'Port 18899 in use' >&2; exit 1; fi
startup_funds=(--airdrop-amount 0)
if [[ "$mode" == --policy-only ]]; then
  baseline="$bench/runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/results.json"
  node -e 'const s=require("./"+process.argv[1]).addresses.S; console.log(JSON.stringify({[s]:{lamports:100000000, owner:"11111111111111111111111111111111", executable:false, rentEpoch:0, data:"", parsedData:null}}))' "$baseline" >"$logdir/state.json"
  startup_funds=(--snapshot "$logdir/state.json" --strict-snapshot --airdrop-amount 0 --lock-cheatcodes)
fi
(cd "$logdir" && exec "$surfpool_bin" start --offline --no-deploy --no-studio --no-tui --host 127.0.0.1 --port 18899 --ws-port 18900 --studio-port 18901 --airdrop-keypair-path "$logdir/no-startup-key" --tpu-quic-port 0 "${startup_funds[@]}" --log-path "$logdir") >"$logdir/start.log" 2>&1 &
validator_pid=$!
trap 'kill "$validator_pid" 2>/dev/null || true; wait "$validator_pid" 2>/dev/null || true' EXIT
for ((i=0; i<100; i++)); do
  kill -0 "$validator_pid" || { cat "$logdir/start.log" >&2; exit 1; }
  if curl -fsS -m 1 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$rpc" 2>/dev/null | grep -q '"ok"'; then break; fi
  sleep .2
done
kill -0 "$validator_pid"
if [[ "$mode" == --policy-only ]]; then
  node --import tsx "$bench/policy-only.mjs" "$baseline"
  exit
fi
export COMPARISON_RESULT_POINTER="$logdir/result-path"
node --import tsx "$bench/run.ts"
bash "$bench/consumer.sh" "$root/$(cat "$COMPARISON_RESULT_POINTER")"
