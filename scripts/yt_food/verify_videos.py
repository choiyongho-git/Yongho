#!/usr/bin/env python3
"""후보 영상 ID를 YouTube oEmbed → (실패 시) YouTube 검색(ID 조회)으로 검증한다."""
import json, subprocess, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_search

CACHE = "/workspace/_scratch/video_verify_cache.json"
def load_cache():
    return json.load(open(CACHE)) if os.path.exists(CACHE) else {}
def save_cache(c):
    json.dump(c, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False)

def fetch(vid):
    url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"
    p = subprocess.run(["curl", "-s", "-m", "20", url], capture_output=True, text=True)
    try:
        d = json.loads(p.stdout)
        if d.get("title"):
            return {"ok": True, "method": "oembed", "title": d.get("title"), "author": d.get("author_name")}
    except Exception:
        pass
    # fallback: YouTube search by video id
    try:
        res = yt_search.search(vid, limit=5)
        for r in res:
            if r["id"] == vid:
                return {"ok": True, "method": "yt_search", "title": r["title"], "author": r["channel"],
                        "published": r.get("published")}
    except Exception as e:
        return {"ok": False, "error": "search_fail: %s" % e}
    return {"ok": False, "error": "not_found"}

def verify(path):
    cands = json.load(open(path, encoding="utf-8"))
    cache = load_cache()
    n_new = 0
    for c in cands:
        vid = c["videoId"]
        if vid not in cache or not cache[vid].get("ok"):
            # retry only failures once per run if not present
            if vid not in cache:
                cache[vid] = fetch(vid); n_new += 1; time.sleep(0.1)
        r = cache[vid]
        c["videoOk"] = bool(r.get("ok"))
        c["videoTitle"] = r.get("title")
        c["videoAuthor"] = r.get("author")
        c["videoVerifyMethod"] = r.get("method")
    save_cache(cache)
    json.dump(cands, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    ok = sum(1 for c in cands if c.get("videoOk"))
    print(f"{path}: {ok}/{len(cands)} ok (new: {n_new})")

if __name__ == "__main__":
    for p in sys.argv[1:]:
        verify(p)
