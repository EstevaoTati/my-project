#!/usr/bin/env bash
# Downloads the Higgsfield scene clips and encodes them as seamless loops.
#
#   bash scripts/prepare-media.sh            # download + encode
#   bash scripts/prepare-media.sh --local    # encode raw/scene-0N.mp4 you already have
#
# Why re-encode: the scenes play continuously on a loop (founder: "animated
# without stopping"). A forward camera move that loops would snap back to its
# first frame, so each clip becomes a boomerang — forward, then reversed —
# and the motion breathes back and forth with no visible cut. 14 s per scene,
# keyframe every 2 s, ~3-6 MB. Audio is stripped (never autoplay sound).
#
# Outputs, all read by index.html:
#   media/scene-0N.mp4    1280w desktop
#   media/scene-0N-m.mp4  960w small screens
#   media/scene-0N.jpg    poster = frame 0 (what shows before/without video)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p raw media

# Higgsfield job → scene. Contemporary direction ("série A", founder choice
# 2026-11-28): dark stone, glass and bronze headquarters. The warm classic
# set (série B) is kept in git history and docs/higgsfield-production.md.
# Re-generate a scene? Replace its URL here.
H=https://d8j0ntlcm91z4.cloudfront.net/user_3G9osobYr0aAENArzSDrqEFJFgW
URLS=(
  "$H/hf_20261031_164013_d8fda6dd-27a1-45a3-a2d0-50a0dbe5dafe.mp4"  # 01 headquarters, reflecting pool → glass doors
  "$H/hf_20261031_164014_2aee7991-6d50-4eb2-9719-dcbf6b87360f.mp4"  # 02 double-height hall, bronze open-book sculpture
  "$H/hf_20261031_164013_84666f8e-e0ab-4eb0-80d8-80b6d1ca924f.mp4"  # 03 library, exhibition gallery
  "$H/hf_20261031_164013_f189fc6f-a8ba-4f85-80a9-d94e0558f894.mp4"  # 04 manuscript → book
  "$H/hf_20261031_164013_05c6526f-f677-465e-9f1d-83572ea3e3eb.mp4"  # 05 observatory glass wall, sunrise
)
# Stills used by the pages (about figure, CTA bands): the scene keyframes.
STILLS=(
  "facade:$H/hf_20261031_163748_1517f9a7-2707-4eaa-a93c-f99bae1d7dbe.png"
  "hall:$H/hf_20261031_163846_58ccc968-2f5a-485b-b616-1f2df9e02521.png"
  "library:$H/hf_20261031_163847_c4117b65-94a9-470c-b01e-7fffc65cf9d6.png"
  "study:$H/hf_20261031_163847_ae12c876-9a7c-44f5-8f26-2049de453a8b.png"
  "observatory:$H/hf_20261031_163847_7faa1603-3381-46f9-927b-a04d26c218c1.png"
)
# Catalogue header (portrait): série A has no vertical clip, so it is a 9:16
# centre crop of scene 03 (the library) — no extra generation.

enc() { # src width crf gop out
  ffmpeg -loglevel error -y -i "$1" -an -vf "scale=$2:-2:flags=lanczos,format=yuv420p" \
    -c:v libx264 -preset slow -crf "$3" -g "$4" -keyint_min "$4" -sc_threshold 0 -bf 0 \
    -profile:v high -movflags +faststart "$5"; }
fetch() { [[ "${LOCAL:-}" == 1 || -s "$2" ]] || { echo "↓ $2"; curl -fsSL -o "$2" "$1"; }; }
[[ "${1:-}" == "--local" ]] && LOCAL=1

for i in 1 2 3 4 5; do
  n=$(printf '%02d' "$i"); src="raw/scene-$n.mp4"
  fetch "${URLS[$((i-1))]}" "$src" || true
  [[ -s "$src" ]] || { echo "missing $src — skipped (the site falls back to the poster/painted scene)"; continue; }
  # Boomerang: forward + reversed (minus the duplicated turn frames), so the
  # looping camera move eases back and forth instead of snapping to frame 0.
  ffmpeg -loglevel error -y -i "$src" -an -filter_complex \
    "[0:v]split[f][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[f][r]concat=n=2:v=1,trim=end_frame=$(( $(ffprobe -v error -count_frames -select_streams v -show_entries stream=nb_read_frames -of csv=p=0 "$src") * 2 - 2 )),setpts=PTS-STARTPTS[v]" \
    -map "[v]" -c:v libx264 -preset slow -crf 16 "raw/loop-$n.mp4"
  enc "raw/loop-$n.mp4" 1280 24 48 "media/scene-$n.mp4"
  enc "raw/loop-$n.mp4" 960  27 48 "media/scene-$n-m.mp4"
  ffmpeg -loglevel error -y -i "media/scene-$n.mp4" -frames:v 1 -q:v 3 "media/scene-$n.jpg"
  printf '✓ scene %s  %s  %s\n' "$n" "$(du -h "media/scene-$n.mp4" | cut -f1)" "$(du -h "media/scene-$n-m.mp4" | cut -f1)"
done

# Catalogue header: plays as a loop, never scrubbed → normal GOP, smaller file.
if [[ -s raw/scene-03.mp4 ]]; then
  ffmpeg -loglevel error -y -i raw/scene-03.mp4 -an -filter_complex \
    "[0:v]crop=ih*9/16:ih,split[f][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[f][r]concat=n=2:v=1[v]" \
    -map "[v]" -c:v libx264 -preset slow -crf 16 raw/catalogue-boomerang.mp4
  enc raw/catalogue-boomerang.mp4 720 27 48 media/catalogue-loop.mp4
  ffmpeg -loglevel error -y -i media/catalogue-loop.mp4 -frames:v 1 -q:v 3 media/catalogue-loop.jpg
  echo "✓ catalogue loop $(du -h media/catalogue-loop.mp4 | cut -f1)"
fi

# Page stills: 1600w JPEG from each keyframe.
for e in "${STILLS[@]}"; do
  name=${e%%:*}; url=${e#*:}
  fetch "$url" "raw/still-$name.png" || true
  [[ -s "raw/still-$name.png" ]] || continue
  ffmpeg -loglevel error -y -i "raw/still-$name.png" -vf "scale=1600:-2:flags=lanczos" -q:v 4 "assets/scenes/$name.jpg"
  echo "✓ still $name $(du -h "assets/scenes/$name.jpg" | cut -f1)"
done
echo "Done. Commit media/ and assets/scenes/ (raw/ is ignored)."
