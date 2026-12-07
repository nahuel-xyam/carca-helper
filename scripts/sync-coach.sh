#!/usr/bin/env bash
# Copies the coach's engine, encoder and current best network from ../carca-zero.
# Usage: npm run sync-coach [-- path/to/model.onnx]
set -euo pipefail
cd "$(dirname "$0")/.."
CZ=../carca-zero
cp "$CZ"/src/engine/*.ts src/coach/engine/
cp "$CZ"/src/ai/move.ts src/coach/ai/
cp "$CZ"/src/nn/encode.ts src/coach/nn/
MODEL=${1:-}
if [[ -z $MODEL ]]; then
  # best network of the self-play loop if there is one, else the supervised one
  if [[ -f $CZ/data/selfplay/state ]]; then read -r _ MODEL _ < "$CZ/data/selfplay/state"; MODEL=$CZ/$MODEL; else MODEL=$CZ/models/sl-203.onnx; fi
fi
mkdir -p public/coach
cp "$MODEL" public/coach/model.onnx
echo "coach: motor + red $(basename "$MODEL") copiados"
