#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SQUARE_SVG="$ROOT_DIR/store-assets/icon-square.svg"
FG_SVG="$ROOT_DIR/store-assets/icon-foreground.svg"
FEATURE_SVG="$ROOT_DIR/store-assets/feature-graphic.svg"
RES_DIR="$ROOT_DIR/android/app/src/main/res"

# PWA & Play Store PNGs
rsvg-convert -w 192 -h 192 "$SQUARE_SVG" -o "$ROOT_DIR/public/icon-192.png"
rsvg-convert -w 512 -h 512 "$SQUARE_SVG" -o "$ROOT_DIR/public/icon-512.png"
cp "$ROOT_DIR/public/icon-512.png" "$ROOT_DIR/store-assets/play-store-icon-512.png"
rsvg-convert -w 1024 -h 500 "$FEATURE_SVG" -o "$ROOT_DIR/store-assets/play-store-feature-1024x500.png"

# Android mipmap launcher + adaptive foreground PNGs
if [ -d "$RES_DIR" ]; then
  declare -A LEGACY_SIZES=( [mdpi]=48 [hdpi]=72 [xhdpi]=96 [xxhdpi]=144 [xxxhdpi]=192 )
  declare -A FG_SIZES=( [mdpi]=108 [hdpi]=162 [xhdpi]=216 [xxhdpi]=324 [xxxhdpi]=432 )

  for dpi in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
    dir="$RES_DIR/mipmap-$dpi"
    mkdir -p "$dir"
    lsz="${LEGACY_SIZES[$dpi]}"
    fsz="${FG_SIZES[$dpi]}"

    rsvg-convert -w "$lsz" -h "$lsz" "$SQUARE_SVG" -o "$dir/ic_launcher.png"
    # Circular mask for ic_launcher_round.png
    magick "$dir/ic_launcher.png" \
      \( +clone -alpha extract -draw "fill black polygon 0,0 0,$lsz $lsz,$lsz $lsz,0 fill white circle $((lsz/2)),$((lsz/2)) $((lsz/2)),0" \) \
      -alpha off -compose CopyOpacity -composite "$dir/ic_launcher_round.png"
    rsvg-convert -w "$fsz" -h "$fsz" "$FG_SVG" -o "$dir/ic_launcher_foreground.png"
  done
  echo "Generated Android launcher icons across all 5 DPI buckets."
fi
