#!/usr/bin/env python3
"""후보 영상 ID를 YouTube oEmbed로 검증해 실제 제목·채널명을 붙인다(캐시)."""
import json, subprocess, os, sys, time

CACHE = "/workspace/_scratch/oembed_cache.json"
def load_cache():
    return json.load(open(CACHE)) if os.path.exists(CACHE) else {}
def save_cache(c):
    json.dump(c, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)

def fetch(vid):
    url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"
    p = subprocess.run(["curl", "-s", "-m", "20", url], capture_output=True, text=True)
    try:
        d = json.loads(p.stdout)
        if d.get("title"): return {"ok": True, "title": d.get("title"), "author": d.get("author_name"), "author_url": d.get("author_url")}
        return {"ok": False, "error": str(d)[:200]}
    except Exception:
        return {"ok": False, "error": p.stdout[:200]}

def verify(path):
    cands = json.load(open(path, encoding="utf-8"))
    cache = load_cache()
    n_new = 0
    for c in cands:
        vid = c["videoId"]
        if vid not in cache:
            cache[vid] = fetch(vid); n_new += 1; time.sleep(0.05)
        r = cache[vid]
        c["videoOk"] = r.get("ok", False)
        c["videoTitle"] = r.get("title")
        c["videoAuthor"] = r.get("author")
    save_cache(cache)
    json.dump(cands, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    ok = sum(1 for c in cands if c.get("videoOk"))
    print(f"{path}: {ok}/{len(cands)} ok (new oembed calls: {n_new})")

if __name__ == "__main__":
    for p in sys.argv[1:]:
        verify(p)
