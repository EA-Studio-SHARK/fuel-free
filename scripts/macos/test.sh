#!/bin/bash
set -euo pipefail
dir=$(mktemp -d)
export DSH_HOME="$dir/test profile"
profile="$DSH_HOME/profiles/desktop"
mkdir -p "$profile/dsh-fuel" "$dir/tools"
cp scripts/macos/manage.sh "$dir/tools/"
echo history > "$profile/dsh-fuel/keep"
echo '{}' > "$profile/package.json"
echo 1.1.7 > "$dir/tools/version.txt"
echo fixture > "$dir/tools/plugin.tgz"
(cd "$dir/tools" && shasum -a 256 plugin.tgz >plugin.sha256)
cat > "$dir/dsh" <<'EOF'
#!/bin/bash
set -eu
if [[ "$1" == --version ]]; then echo "${FIXTURE_VERSION:-0.3.0-rc.4}"; exit 0; fi
[[ "$1 $2 $3" == "plugin --profile desktop" ]] || exit 1
installed="$DSH_HOME/profiles/desktop/node_modules/dsh-fuel"
case "$4" in
add) test -f "$5"
  mkdir -p "$installed/dist"
  echo '{"version":"1.1.7"}' > "$installed/package.json"
  touch "$installed/dist/fuel-keychain"
  chmod +x "$installed/dist/fuel-keychain"
  echo "dsh-fuel@1.1.7" > "$DSH_HOME/state";;
remove) test "$5" = dsh-fuel; rm "$installed/package.json"; echo "other" > "$DSH_HOME/state";;
list) if [[ -f "$DSH_HOME/state" ]]; then cat "$DSH_HOME/state"; else echo 'other'; fi;;
*) exit 2;;
esac
EOF
chmod +x "$dir/dsh"
manage(){ bash "$dir/tools/manage.sh" "$1" "$dir/dsh"; }
if FIXTURE_VERSION=9.9.9 manage add; then exit 1; else test "$?" = 18; fi
manage add
manage add
manage remove
test "$(cat "$profile/dsh-fuel/keep")" = history
test "$(find "$DSH_HOME/fuel-backups" -name complete | wc -l | tr -d ' ')" = 3
echo 9.9.9 > "$dir/tools/version.txt"
if manage add; then exit 1; else test "$?" = 17; fi
manage remove
echo bad >> "$dir/tools/plugin.tgz"
if manage add; then exit 1; else test "$?" = 13; fi
ln -s "$dir" "$profile/dsh-fuel-personal"
if manage remove; then exit 1; else test "$?" = 12; fi
test "$(cat "$DSH_HOME/state")" = other
echo 'Fixture install, upgrade, remove, history, checksum and symlink checks passed.'
