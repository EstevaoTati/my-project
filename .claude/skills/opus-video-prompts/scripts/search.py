#!/usr/bin/env python3
"""Search the bundled video prompt library."""
import argparse
import json
from collections import Counter
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data" / "videos.json"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("words", nargs="*")
    ap.add_argument("--category")
    ap.add_argument("--tech")
    ap.add_argument("--limit", type=int, default=5)
    ap.add_argument("--full", metavar="SLUG")
    ap.add_argument("--stats", action="store_true")
    args = ap.parse_args()
    videos = json.loads(DATA.read_text(encoding="utf-8"))

    if args.stats:
        print("categories:", dict(Counter(v.get("category") for v in videos)))
        print("tech:", dict(Counter(t for v in videos for t in v.get("tech_tags") or [])))
        return
    if args.full:
        match = next((v for v in videos if v["slug"] == args.full), None)
        if not match:
            ap.error(f"no entry named {args.full}")
        print(json.dumps(match, indent=1, ensure_ascii=False))
        return

    hits = [
        v for v in videos
        if (not args.category or v.get("category") == args.category)
        and (not args.tech or args.tech in (v.get("tech_tags") or []))
        and all(w.lower() in (v.get("prompt") or "").lower() for w in args.words)
    ]
    print(f"{len(hits)} match(es), showing {min(len(hits), args.limit)}")
    for v in hits[: args.limit]:
        text = " ".join((v.get("prompt") or "").split())
        print(f"\n{v['slug']} | {v.get('category')} | {', '.join(v.get('tech_tags') or [])} | @{v['author']}")
        print(v["post_url"])
        print(text[:400] + ("..." if len(text) > 400 else ""))


if __name__ == "__main__":
    main()
