#!/bin/bash
# Use only on the disposable CI machine. The npm CLI may not modify Desktop.
set -euo pipefail
tmp=$(mktemp -d)
export DSH_HOME="$tmp/home"
export TEST_PATH="$tmp/node_modules/.bin:$PATH"
export OFFICIAL="$tmp/node_modules/.bin/dsh"
npm install --no-audit --no-fund --prefix "$tmp" @deepseek-ai/dsh@0.3.0-rc.4 pnpm@10.28.0
mkdir -p "$DSH_HOME/profiles/desktop" "$tmp/resources"
cp scripts/macos/manage.sh "$tmp/resources/"
cp out/mac/*.tgz "$tmp/resources/plugin.tgz"
(cd "$tmp/resources" && shasum -a 256 plugin.tgz >plugin.sha256)
cat > "$tmp/test-cli" <<'EOF'
#!/bin/bash
set -eu
test "$1 $2 $3" = "plugin --profile desktop"
shift 3
export PATH="$TEST_PATH"
exec "$OFFICIAL" plugin --profile fuelqa "$@"
EOF
chmod +x "$tmp/test-cli"
p="$DSH_HOME/profiles/fuelqa"
mkdir -p "$p/dsh-fuel"
echo preserved > "$p/dsh-fuel/fixture"
for op in add add remove; do
  bash -x "$tmp/resources/manage.sh" "$op" "$tmp/test-cli"
  test "$(cat "$p/dsh-fuel/fixture")" = preserved
  if [[ "$op" == add ]]; then
    test -x "$p/node_modules/dsh-fuel/dist/fuel-keychain"
    node --input-type=module -e 'import {pathToFileURL} from "node:url";const c=await import(pathToFileURL(process.argv[1]));if(c.openCredential(c.protectCredential("fixture"))!=="fixture") process.exit(1)' "$p/node_modules/dsh-fuel/dist/credentials.js"
  else
    test ! -e "$p/node_modules/dsh-fuel/package.json"
  fi
done
echo "Official npm CLI isolated installation, reinstallation and removal passed."
