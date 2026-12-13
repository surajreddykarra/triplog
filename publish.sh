#!/usr/bin/env bash
# Copy only the static site into ../roadtrip-map-public (what gets served/hosted).
set -e
cd "$(dirname "$0")"
OUT=../roadtrip-map-public
rm -rf "$OUT"; mkdir -p "$OUT"
cp -r index.html css js vendor examples SCHEMA.md README.md "$OUT"/
echo "published to $(cd $OUT && pwd)"
