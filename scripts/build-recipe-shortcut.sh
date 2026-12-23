#!/bin/sh
# Sign the iPhone shortcut "Gem i PodView" and open it in Genveje (macOS only), so it can be shared once.
# The template holds no address and no code, so the shared shortcut is the same for every home.
# Afterwards, in Genveje: Del -> Kopiér iCloud-link, and paste it in PodVoice's Configuration (recipe_shortcut_link).
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
template="$root/podvoice/shortcuts/gem-i-podview.plist"

if [ "$(uname -s)" != "Darwin" ] || ! command -v shortcuts >/dev/null 2>&1; then
  echo "build-recipe-shortcut: kræver macOS med kommandoen 'shortcuts'" >&2
  exit 1
fi

# Kept after the script ends: Genveje reads the file when it opens.
work=$(mktemp -d)
signed="$work/Gem i PodView.shortcut"
plutil -lint "$template"
plutil -convert binary1 -o "$work/unsigned.shortcut" "$template"
shortcuts sign --mode anyone --input "$work/unsigned.shortcut" --output "$signed"

if [ "$(head -c 4 "$signed")" != "AEA1" ]; then
  echo "build-recipe-shortcut: signeringen gav ikke en AEA1-fil" >&2
  exit 1
fi
open "$signed"
echo "Signed shortcut: $signed"
