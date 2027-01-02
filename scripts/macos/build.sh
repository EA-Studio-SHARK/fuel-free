#!/bin/bash
set -euo pipefail
mkdir -p out/mac
npm pack --ignore-scripts --pack-destination out/mac --silent
tar -tvf out/mac/*.tgz | grep 'dist/fuel-keychain'
bash scripts/macos/test.sh
