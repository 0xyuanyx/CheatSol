#!/usr/bin/env bash
# Run while the same offline validator is still serving the settlement receipts.
set -euo pipefail
root=$PWD
bench=$root/comparison/agenttx
result_file=$1
consumer_dir=$(mktemp -d "${TMPDIR:-/tmp}/sol-guard-consumer.XXXXXX")
trap 'rm -rf "$consumer_dir"' EXIT
cp "$bench"/consumer/{package.json,package-lock.json,consumer.mjs} "$consumer_dir/"
node scripts/pack-guard.mjs >/dev/null
cp data/guard-dist/cheatsol-guard-0.1.0.tgz "$consumer_dir/"
(cd data/agenttx-comparison/packages/firewall && npm pack --ignore-scripts --silent --pack-destination "$consumer_dir" >/dev/null)
(cd "$consumer_dir" && npm ci --ignore-scripts --no-audit --no-fund)
node "$consumer_dir/consumer.mjs" "$result_file" > "$(dirname "$result_file")/consumer.json"
