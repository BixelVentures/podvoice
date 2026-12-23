#!/bin/sh
# Sign the iPhone shortcut "Gem i PodView" (macOS only, signed in to iCloud) and leave it on the Desktop.
# The template holds no address and no code, so one signed file ships to every home. Put the signed file in
# podview/public/assets/gem-i-podview.shortcut: the build copies it, and PodView then offers »Opsæt iPhone«.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
template="$root/podvoice/shortcuts/gem-i-podview.plist"
target="$HOME/Desktop/Gem i PodView.shortcut"

if [ "$(uname -s)" != "Darwin" ] || ! command -v shortcuts >/dev/null 2>&1; then
  echo "build-recipe-shortcut: kræver macOS med kommandoen 'shortcuts'" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

plutil -lint "$template"
plutil -convert binary1 -o "$work/unsigned.shortcut" "$template"
shortcuts sign --mode anyone --input "$work/unsigned.shortcut" --output "$work/signed.shortcut"

if [ "$(head -c 4 "$work/signed.shortcut")" != "AEA1" ]; then
  echo "build-recipe-shortcut: signeringen gav ikke en AEA1-fil" >&2
  exit 1
fi
cp "$work/signed.shortcut" "$target"
open -R "$target"
echo "Signed shortcut: $target"
