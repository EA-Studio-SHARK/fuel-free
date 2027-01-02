#!/bin/bash
# Use only on the disposable CI machine. The npm CLI may not modify Desktop.
set -euo pipefail
tmp=$(mktemp -d)
export DSH_HOME="$tmp/home"
export TEST_PATH="$tmp/node_modules/.bin:$PATH"
export OFFICIAL="$tmp/node_modules/.bin/dsh"
version=${1:-0.3.0-rc.4}
npm install --no-audit --no-fund --prefix "$tmp" "@deepseek-ai/dsh@$version" pnpm@10.28.0
mkdir -p "$DSH_HOME/profiles/desktop" "$tmp/resources"
sed 's|profiles/desktop|profiles/fuelqa|g' scripts/macos/manage.sh > "$tmp/resources/manage.sh"
node -p 'require("./package.json").version' > "$tmp/resources/version.txt"
cp out/mac/*.tgz "$tmp/resources/plugin.tgz"
(cd "$tmp/resources" && shasum -a 256 plugin.tgz >plugin.sha256)
cat > "$tmp/test-cli" <<'EOF'
#!/bin/bash
set -eu
if [[ "$1" == --version ]]; then export PATH="$TEST_PATH"; exec "$OFFICIAL" --version; fi
test "$1 $2 $3" = "plugin --profile desktop"
shift 3
export PATH="$TEST_PATH"
exec "$OFFICIAL" plugin --profile fuelqa "$@"
EOF
chmod +x "$tmp/test-cli"
p="$DSH_HOME/profiles/fuelqa"
mkdir -p "$p/dsh-fuel"
echo preserved > "$p/dsh-fuel/fixture"
if [[ "$version" == 0.3.0-rc.4 ]]; then
curl -fsSL --retry 2 https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/dsh-fuel-1.1.6.tgz -o "$tmp/previous.tgz"
(cd "$tmp" && echo '2b422d9eaaf4f00bcf26dcf480401d81b6b26c7f852353965bb1676202c66320  previous.tgz' | shasum -a 256 -c -)
"$tmp/test-cli" plugin --profile desktop add "$tmp/previous.tgz"
test "$(plutil -extract version raw -o - "$p/node_modules/dsh-fuel/package.json")" = 1.1.6
fi
for op in add remove add remove; do
  bash -x "$tmp/resources/manage.sh" "$op" "$tmp/test-cli"
  test "$(cat "$p/dsh-fuel/fixture")" = preserved
  if [[ "$op" == add ]]; then
    test -x "$p/node_modules/dsh-fuel/dist/fuel-keychain"
    node --input-type=module -e 'import {pathToFileURL} from "node:url";const c=await import(pathToFileURL(process.argv[1]));if(c.openCredential(c.protectCredential("fixture"))!=="fixture") process.exit(1)' "$p/node_modules/dsh-fuel/dist/credentials.js"
  else
    test ! -e "$p/node_modules/dsh-fuel/package.json"
  fi
done
echo "Official npm CLI $version isolated install and removal passed."
