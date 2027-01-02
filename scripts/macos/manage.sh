#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
operation=$1
cli=$2
resources=$(cd "$(dirname "$0")" && pwd -P)
root=${DSH_HOME:-"$HOME/.dsh"}
profile="$root/profiles/desktop"
[[ "$root" == /* && "$root" != / && -x "$cli" && -d "$profile" ]] || exit 10
[[ "$operation" == add || "$operation" == remove ]] || exit 11
for p in "$root" "$root/profiles" "$profile" "$root/fuel-packages" "$root/fuel-backups"; do
  [[ ! -L "$p" ]] || exit 12
done
cd "$resources"
if [[ "$operation" == add ]]; then
  case "$("$cli" --version)" in
    0.2.2-rc.5|0.3.0-rc.1|0.3.0-rc.4|0.4.0-rc.2) ;;
    *) exit 18 ;;
  esac
  /usr/bin/shasum -a 256 -c plugin.sha256 >/dev/null || exit 13
fi
export DSH_HOME="$root"
"$cli" plugin --profile desktop list >/dev/null || exit 14
mkdir -p "$root/fuel-backups"
backup=$(mktemp -d "$root/fuel-backups/mac.XXXXXXXX")
items=()
for name in plugins.json cordis.yml cordis.yaml cordis.json cordis.patch.yml package.json package-lock.json pnpm-lock.yaml pnpm-workspace.yaml npm-shrinkwrap.json dsh-fuel dsh-fuel-reuse dsh-fuel-personal; do
  [[ ! -L "$profile/$name" ]] || exit 12
  if [[ -e "$profile/$name" ]]; then items+=("$name"); fi
done
if (( ${#items[@]} )); then
  /usr/bin/tar -czf "$backup/desktop.tar.gz" -C "$profile" "${items[@]}" || exit 15
  /usr/bin/tar -tzf "$backup/desktop.tar.gz" >"$backup/files.txt" || exit 15
fi
touch "$backup/complete"
if [[ "$operation" == add ]]; then
  mkdir -p "$root/fuel-packages"
  folder=$(mktemp -d "$root/fuel-packages/mac.XXXXXXXX")
  cp plugin.tgz "$folder/dsh-fuel.tgz"
  test "$(shasum -a 256 "$folder/dsh-fuel.tgz" | cut -d' ' -f1)" = "$(cut -d' ' -f1 plugin.sha256)" || exit 13
  "$cli" plugin --profile desktop add "$folder/dsh-fuel.tgz" || exit 16
else
  "$cli" plugin --profile desktop remove dsh-fuel || exit 16
fi
"$cli" plugin --profile desktop list >"$backup/after.txt" || exit 17
installed="$profile/node_modules/dsh-fuel"
if grep -Eq '(^|[^[:alnum:]_-])dsh-fuel([^[:alnum:]_-]|$)' "$backup/after.txt"; then
  [[ "$operation" == add && -x "$installed/dist/fuel-keychain" ]] || exit 17
  actual=$(/usr/bin/plutil -extract version raw -o - "$installed/package.json") || exit 17
  [[ "$actual" == "$(cat version.txt)" ]] || exit 17
else
  [[ "$operation" == remove && ! -e "$installed/package.json" ]] || exit 17
fi
