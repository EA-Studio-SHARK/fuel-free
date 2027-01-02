#!/bin/bash
set -euo pipefail
src=$1
out=$2
mkdir -p "$(dirname "$out")"
tmp=$(mktemp -d)
trap 'rm -f "$tmp/arm64" "$tmp/x86_64"; rmdir "$tmp"' EXIT
for arch in arm64 x86_64; do
  xcrun swiftc -swift-version 5 -O -target "$arch-apple-macosx13.0" "$src" -o "$tmp/$arch"
done
xcrun lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$out"
chmod 755 "$out"
codesign --force --sign - "$out"
codesign --verify --strict "$out"
xcrun lipo "$out" -verify_arch arm64 x86_64
